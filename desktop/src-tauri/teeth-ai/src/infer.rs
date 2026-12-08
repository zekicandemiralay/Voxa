//! Running the network over a whole region, the way it was trained to be run: values
//! normalised, overlapping blocks, each counting most in its middle. (This repeats
//! what nnU-Net does, so the answers are the same as the authors' own tool.)

use std::sync::atomic::{AtomicBool, Ordering};

use crate::Error;

/// Depth, height, width of one block.
pub const PATCH: [usize; 3] = [64, 160, 160];
pub const CLASSES: usize = 78;
/// The largest region taken: about 14 × 14 × 15 cm at 0.5 mm.
const MOST: usize = 24_000_000;

/// The network's classes: teeth 11..=42 and their pulp 46..=77, both in FDI order,
/// and the restorations: bridge 8, crown 9, implant 10.
const BRIDGE: usize = 8;
const TOOTH: usize = 11;
const PULP: usize = 46;
const TEETH: usize = 32;
/// What the answer can name: the teeth, then bridge, crown, implant.
const THINGS: usize = TEETH + 3;

/// The classes that make up one thing: a tooth with its pulp, or a restoration.
fn classes(thing: usize) -> (usize, usize) {
    if thing < TEETH {
        (TOOTH + thing, PULP + thing)
    } else {
        (BRIDGE + thing - TEETH, BRIDGE + thing - TEETH)
    }
}

pub trait Net {
    /// `patch` is one block; `take` gets `CLASSES` values per voxel, class by class.
    fn run(&mut self, patch: &[f32], take: &mut dyn FnMut(&[f32])) -> Result<(), Error>;
}

/// A buffer of zeros, or an error the app can show: running out of memory must not
/// close the app.
fn zeros<T: Clone + Default>(count: usize) -> Result<Vec<T>, Error> {
    let mut buffer = Vec::new();
    buffer.try_reserve_exact(count).map_err(|e| Error::new("memory", e))?;
    buffer.resize(count, T::default());
    Ok(buffer)
}

pub fn check_size(image: &[f32], dims: [usize; 3]) -> Result<(), Error> {
    let count = dims.iter().try_fold(1usize, |a, &n| a.checked_mul(n)).unwrap_or(usize::MAX);
    if count > MOST {
        return Err(Error::new("too-large", format!("{count} voxels")));
    }
    if count == 0 || image.len() != count || image.iter().any(|v| !v.is_finite()) {
        return Err(Error::new("failed", "the region sent to the network is not whole"));
    }
    Ok(())
}

pub fn infer(
    net: &mut dyn Net,
    image: &[f32],
    dims: [usize; 3],
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(usize, usize),
) -> Result<Vec<u8>, Error> {
    infer_with(PATCH, net, image, dims, cancel, progress)
}

/// Where blocks start along one axis: at most half a block apart, ends included.
fn steps(size: usize, patch: usize) -> Vec<usize> {
    let furthest = size - patch;
    let count = (furthest as f64 / (patch as f64 * 0.5)).ceil() as usize + 1;
    if count == 1 {
        return vec![0];
    }
    let step = furthest as f64 / (count - 1) as f64;
    (0..count).map(|i| (step * i as f64).round_ties_even() as usize).collect()
}

/// A bell over the block, 10 in the middle (sigma = an eighth of the side).
fn bell(patch: [usize; 3]) -> Vec<f32> {
    let side = |n: usize| -> Vec<f64> {
        let sigma = n as f64 / 8.0;
        (0..n).map(|i| (-0.5 * ((i as f64 - (n / 2) as f64) / sigma).powi(2)).exp()).collect()
    };
    let [z, y, x] = patch.map(side);
    let mut out = Vec::with_capacity(patch.iter().product());
    for a in &z {
        for b in &y {
            for c in &x {
                out.push((10.0 * a * b * c) as f32);
            }
        }
    }
    out
}

/// The part of the region that holds anything: (first, size) along each axis.
fn filled(image: &[f32], [d, h, w]: [usize; 3]) -> Option<([usize; 3], [usize; 3])> {
    let mut low = [usize::MAX; 3];
    let mut high = [0usize; 3];
    for z in 0..d {
        for y in 0..h {
            let row = &image[(z * h + y) * w..][..w];
            let Some(first) = row.iter().position(|&v| v != 0.0) else { continue };
            let last = row.iter().rposition(|&v| v != 0.0).unwrap_or(first);
            for (a, (from, to)) in [(z, z), (y, y), (first, last)].into_iter().enumerate() {
                low[a] = low[a].min(from);
                high[a] = high[a].max(to);
            }
        }
    }
    (low[0] != usize::MAX).then(|| (low, [0, 1, 2].map(|a| high[a] - low[a] + 1)))
}

/// From the network's values at one voxel to the two likeliest things there.
fn encode(logits: &[f32; CLASSES]) -> [u8; 4] {
    let top = logits.iter().copied().fold(f32::MIN, f32::max);
    let best_named = (0..THINGS).map(classes).map(|(a, b)| logits[a].max(logits[b])).fold(f32::MIN, f32::max);
    // Further behind than this, nothing named can reach the smallest share kept below.
    if best_named < top - 5.0 {
        return [0; 4];
    }
    let mut p = [0f32; CLASSES];
    // The three likeliest classes: one of them is always "something other than thing t".
    let mut first = [(0usize, f32::MIN); 3];
    for (c, (out, &l)) in p.iter_mut().zip(logits.iter()).enumerate() {
        *out = (l - top).exp();
        if *out > first[2].1 {
            first[2] = (c, *out);
            if first[2].1 > first[1].1 {
                first.swap(1, 2);
            }
            if first[1].1 > first[0].1 {
                first.swap(0, 1);
            }
        }
    }
    // A tooth is its own class together with its pulp.
    let mut best = [(0usize, 0f32); 2];
    for t in 0..THINGS {
        let (a, b) = classes(t);
        let share = if a == b { p[a] } else { p[a] + p[b] };
        if share > best[0].1 {
            best = [(t, share), best[0]];
        } else if share > best[1].1 {
            best[1] = (t, share);
        }
    }
    let mut out = [0u8; 4];
    for (slot, &(t, mine)) in best.iter().enumerate() {
        if mine <= 0.0 {
            continue;
        }
        let (a, b) = classes(t);
        let other = first.iter().find(|(c, _)| *c != a && *c != b).map_or(0.0, |f| f.1);
        let share = mine / (mine + other);
        if share >= 0.03 {
            out[slot * 2] = t as u8 + 1;
            out[slot * 2 + 1] = (share * 255.0).round() as u8;
        }
    }
    out
}

fn infer_with(
    patch: [usize; 3],
    net: &mut dyn Net,
    image: &[f32],
    dims: [usize; 3],
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(usize, usize),
) -> Result<Vec<u8>, Error> {
    let (low, size) = filled(image, dims).ok_or_else(|| Error::new("failed", "the region is empty"))?;

    // Mean 0, spread 1 over the filled part.
    let values = || {
        (0..size[0]).flat_map(move |z| {
            (0..size[1]).flat_map(move |y| {
                let row = ((low[0] + z) * dims[1] + low[1] + y) * dims[2] + low[2];
                image[row..row + size[2]].iter().copied()
            })
        })
    };
    let count = size.iter().product::<usize>() as f64;
    let mean = values().map(f64::from).sum::<f64>() / count;
    let spread = (values().map(|v| (f64::from(v) - mean).powi(2)).sum::<f64>() / count).sqrt().max(1e-8);

    // Padded with zeros up to at least one block, the same on both sides.
    let full = [0, 1, 2].map(|a| size[a].max(patch[a]));
    let before = [0, 1, 2].map(|a| (full[a] - size[a]) / 2);
    let [d, h, w] = full;
    let mut data = zeros::<f32>(d * h * w)?;
    for (n, v) in values().enumerate() {
        let (z, y, x) = (n / (size[1] * size[2]), (n / size[2]) % size[1], n % size[2]);
        data[((before[0] + z) * h + before[1] + y) * w + before[2] + x] = ((f64::from(v) - mean) / spread) as f32;
    }

    let weights = bell(patch);
    let starts = [0, 1, 2].map(|a| steps(full[a], patch[a]));
    let blocks = starts.iter().map(Vec::len).product();
    // Sums are kept only for the slices a later block can still reach.
    let plane = h * w;
    let ring = patch[0] * plane;
    let mut sums = zeros::<f32>(CLASSES * ring)?;
    let mut totals = zeros::<f32>(ring)?;
    let mut block = zeros::<f32>(patch.iter().product())?;
    let mut out = zeros::<u8>(dims.iter().product::<usize>() * 4)?;
    let mut done = 0;
    progress(0, blocks);

    for (zi, &z0) in starts[0].iter().enumerate() {
        for &y0 in &starts[1] {
            for &x0 in &starts[2] {
                if cancel.load(Ordering::Relaxed) {
                    return Err(Error::cancelled());
                }
                let rows = |z: usize, y: usize| ((z0 + z) * h + y0 + y) * w + x0;
                for z in 0..patch[0] {
                    for y in 0..patch[1] {
                        let to = (z * patch[1] + y) * patch[2];
                        block[to..to + patch[2]].copy_from_slice(&data[rows(z, y)..][..patch[2]]);
                    }
                }
                let mut whole = false;
                net.run(&block, &mut |logits| {
                    whole = logits.len() == CLASSES * block_len(patch);
                    if !whole {
                        return;
                    }
                    for (class, values) in logits.chunks_exact(block_len(patch)).enumerate() {
                        let sums = &mut sums[class * ring..][..ring];
                        for z in 0..patch[0] {
                            let slot = (z0 + z) % patch[0] * plane;
                            for y in 0..patch[1] {
                                let from = (z * patch[1] + y) * patch[2];
                                let to = slot + (y0 + y) * w + x0;
                                for x in 0..patch[2] {
                                    sums[to + x] += values[from + x] * weights[from + x];
                                }
                            }
                        }
                    }
                })?;
                if !whole {
                    return Err(Error::new("engine", "the network answered with the wrong shape"));
                }
                for z in 0..patch[0] {
                    let slot = (z0 + z) % patch[0] * plane;
                    for y in 0..patch[1] {
                        let from = (z * patch[1] + y) * patch[2];
                        let to = slot + (y0 + y) * w + x0;
                        for x in 0..patch[2] {
                            totals[to + x] += weights[from + x];
                        }
                    }
                }
                done += 1;
                progress(done, blocks);
            }
        }

        // Slices no later block reaches are finished.
        let until = starts[0].get(zi + 1).copied().unwrap_or(z0 + patch[0]);
        for z in z0..until {
            let slot = z % patch[0] * plane;
            if z >= before[0] && z < before[0] + size[0] {
                let iz = low[0] + z - before[0];
                for y in 0..size[1] {
                    for x in 0..size[2] {
                        let at = slot + (before[1] + y) * w + before[2] + x;
                        let total = totals[at];
                        if total <= 0.0 {
                            continue;
                        }
                        let mut logits = [0f32; CLASSES];
                        for (class, l) in logits.iter_mut().enumerate() {
                            *l = sums[class * ring + at] / total;
                        }
                        let voxel = (iz * dims[1] + low[1] + y) * dims[2] + low[2] + x;
                        out[voxel * 4..voxel * 4 + 4].copy_from_slice(&encode(&logits));
                    }
                }
            }
            for class in 0..CLASSES {
                sums[class * ring + slot..][..plane].fill(0.0);
            }
            totals[slot..slot + plane].fill(0.0);
        }
    }
    Ok(out)
}

fn block_len(patch: [usize; 3]) -> usize {
    patch[0] * patch[1] * patch[2]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_overlap_by_at_least_half_and_reach_both_ends() {
        assert_eq!(steps(64, 64), [0]);
        assert_eq!(steps(110, 64), [0, 23, 46]);
        assert_eq!(steps(132, 64), [0, 23, 45, 68]);
        assert_eq!(steps(175, 160), [0, 15]);
    }

    #[test]
    fn the_bell_is_ten_in_the_middle() {
        let patch = [8, 16, 16];
        let b = bell(patch);
        let middle = (4 * 16 + 8) * 16 + 8;
        assert!((b[middle] - 10.0).abs() < 1e-5);
        assert!(b.iter().all(|&v| v > 0.0 && v <= 10.0));
    }

    fn logits_with(values: &[(usize, f32)]) -> [f32; CLASSES] {
        let mut l = [-10.0; CLASSES];
        for &(c, v) in values {
            l[c] = v;
        }
        l
    }

    #[test]
    fn says_which_tooth_and_how_surely() {
        assert_eq!(encode(&logits_with(&[(0, 10.0)])), [0; 4]);
        // class 11 is tooth number 1 (FDI 11)
        let [t, share, other, _] = encode(&logits_with(&[(11, 10.0), (0, 0.0)]));
        assert_eq!((t, other), (1, 0));
        assert!(share > 250);
        // pulp counts as its tooth: two halves beat the background together
        let [t, share, ..] = encode(&logits_with(&[(12, 1.0), (47, 1.0), (0, 1.0)]));
        assert_eq!(t, 2);
        assert!((165..=175).contains(&share), "{share}"); // 2 : 1
        // two neighbouring teeth, equally likely: each half, both kept
        let out = encode(&logits_with(&[(16, 5.0), (17, 5.0)]));
        assert_eq!((out[0], out[2]), (6, 7));
        assert_eq!((out[1], out[3]), (128, 128));
        // the last tooth is FDI 48
        assert_eq!(encode(&logits_with(&[(42, 9.0)]))[0], 32);
        // bridge, crown and implant follow the teeth
        for (class, number) in [(8, 33), (9, 34), (10, 35)] {
            let [t, share, ..] = encode(&logits_with(&[(class, 9.0), (0, 0.0)]));
            assert_eq!(t, number);
            assert!(share > 250);
        }
        // jaw bone is not named
        assert_eq!(encode(&logits_with(&[(1, 9.0)])), [0; 4]);
    }

    /// Calls a voxel tooth 11 where the normalised value is clearly high.
    struct Bright(usize);

    impl Net for Bright {
        fn run(&mut self, patch: &[f32], take: &mut dyn FnMut(&[f32])) -> Result<(), Error> {
            self.0 += 1;
            let n = patch.len();
            let mut out = vec![-10.0; CLASSES * n];
            for (i, &v) in patch.iter().enumerate() {
                out[i] = 0.0;
                out[TOOTH * n + i] = if v > 1.0 { 8.0 } else { -8.0 };
            }
            take(&out);
            Ok(())
        }
    }

    #[test]
    fn every_voxel_of_a_region_of_any_size_gets_its_own_answer() {
        let patch = [8, 16, 16];
        // deeper than several blocks, narrower than one, with an empty margin
        for dims in [[30, 12, 40], [8, 16, 16], [5, 7, 9], [21, 33, 17]] {
            let [d, h, w] = dims;
            let inside = |z: usize, y: usize, x: usize| z >= d / 2 && z < d / 2 + 2 && y >= 2 && y < 4 && x >= w - 4 && x < w - 2;
            let mut image = vec![0f32; d * h * w];
            for z in 0..d {
                for y in 1..h {
                    for x in 1..w {
                        image[(z * h + y) * w + x] = if inside(z, y, x) { 3000.0 } else { 100.0 };
                    }
                }
            }
            let mut net = Bright(0);
            let mut seen = (0, 0);
            let out = infer_with(patch, &mut net, &image, dims, &AtomicBool::new(false), &mut |a, b| seen = (a, b)).unwrap();
            assert_eq!(seen, (net.0, net.0), "{dims:?}");
            for z in 0..d {
                for y in 0..h {
                    for x in 0..w {
                        let tooth = out[((z * h + y) * w + x) * 4];
                        assert_eq!(tooth, u8::from(inside(z, y, x)), "{dims:?} at {z} {y} {x}");
                    }
                }
            }
        }
    }

    #[test]
    fn too_little_memory_is_an_answer_not_a_crash() {
        assert_eq!(zeros::<f32>(usize::MAX / 8).unwrap_err().code, "memory");
        assert_eq!(zeros::<u8>(3).unwrap(), [0, 0, 0]);
    }

    #[test]
    fn stops_when_asked_and_refuses_nonsense() {
        let image = vec![1.0; 512];
        let cancel = AtomicBool::new(true);
        let err = infer_with([8, 8, 8], &mut Bright(0), &image, [8, 8, 8], &cancel, &mut |_, _| {}).unwrap_err();
        assert_eq!(err.code, "cancelled");
        assert!(check_size(&image, [8, 8, 8]).is_ok());
        assert_eq!(check_size(&image, [8, 8, 9]).unwrap_err().code, "failed");
        assert_eq!(check_size(&image, [1000, 1000, 1000]).unwrap_err().code, "too-large");
        assert_eq!(check_size(&[f32::NAN], [1, 1, 1]).unwrap_err().code, "failed");
    }
}
