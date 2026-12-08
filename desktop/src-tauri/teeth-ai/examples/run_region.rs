//! For checking the tooth finder against another tool:
//!   cargo run -p voxa-teeth --release --example run_region -- <installed folder> <region.f32> <depth> <height> <width> <out.bin>
//! `region.f32` holds little-endian floats as described at `voxa_teeth::run`.

use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [dir, input, d, h, w, output] = args.as_slice() else {
        panic!("usage: <installed folder> <region.f32> <depth> <height> <width> <out.bin>");
    };
    let dims = [d, h, w].map(|n| n.parse::<usize>().expect("a number"));
    let bytes = std::fs::read(input).expect("read the region");
    let image: Vec<f32> = bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    let started = Instant::now();
    let mut seen = 0;
    let out = voxa_teeth::run(Path::new(dir), &image, dims, &AtomicBool::new(false), &mut |done, total| {
        if done > seen {
            seen = done;
            eprintln!("block {done}/{total} at {:.1}s", started.elapsed().as_secs_f32());
        }
    })
    .expect("run");
    std::fs::write(output, out).expect("write");
    println!("done in {:.1}s", started.elapsed().as_secs_f32());
}
