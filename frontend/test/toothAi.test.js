// Preparing a CT for the tooth finder and reading its answer. All data is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FDI, VOXEL, decodeTeeth, regionImage, smoothSurface, toothRegion, toothSurface } from '../src/core/toothAi.js';
import { separateJaws } from '../src/core/jaws.js';
import { weld } from '../src/core/teeth.js';
import { Volume } from '../src/core/volume.js';
import { AT, LEVELS, makeHead } from './helpers/head.js';

const AXES = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

const inRegion = (volume, region, world) => volume.worldToVoxel(world).every((v, a) => v >= region.from[a] && v < region.to[a]);

test('the region holds the teeth and their roots, with or without separated jaws', () => {
  const head = makeHead();
  const separated = toothRegion(head, { separation: separateJaws(head, LEVELS), enamel: LEVELS.enamel });
  const dense = toothRegion(head, { separation: null, enamel: LEVELS.enamel });
  for (const region of [separated, dense]) {
    for (const name of ['upperTooth', 'upperMolar', 'lowerTooth', 'lowerMolar']) assert.ok(inRegion(head, region, AT[name]), name);
    for (const z of [-12, 12]) assert.ok(inRegion(head, region, [AT.lowerMolar[0], AT.lowerMolar[1], z]), `root end at ${z}`);
    assert.ok(!inRegion(head, region, AT.neck), 'the neck is left out');
    assert.ok(!inRegion(head, region, AT.branch), 'so is the back of the lower jaw');
  }
});

test('a scan with nothing as dense as teeth says so', () => {
  const head = makeHead();
  const soft = new Volume({ ...head, data: head.data.map((v) => Math.min(v, 40)) });
  assert.throws(
    () => toothRegion(soft, { separation: null, enamel: LEVELS.enamel }),
    (err) => err.code === 'no-teeth',
  );
});

// Values that tell where they came from.
function ramp(dims, spacing) {
  const data = new Int16Array(dims[0] * dims[1] * dims[2]);
  for (let k = 0, p = 0; k < dims[2]; k++) for (let j = 0; j < dims[1]; j++) for (let i = 0; i < dims[0]; i++, p++) data[p] = i * 7 - j * 11 + k * 13;
  return new Volume({ dims, spacing, origin: [3, -4, 5], axes: AXES, data });
}

test('the network gets right-front-head axes at half a millimetre, by straight-line interpolation', () => {
  const volume = ramp([41, 33, 27], [0.3, 0.4, 1]);
  const region = { from: [4, 3, 2], to: [37, 30, 25] };
  const { image, dims, start, step } = regionImage(volume, region);
  const [D, H, W] = dims;
  assert.deepEqual([W, H, D], [20, 22, 46]);
  assert.ok(step[0] < 0 && step[1] < 0 && step[2] > 0, 'right and front run against the scan axes');
  // The first and last voxel of every axis fall on the ends of the region.
  assert.deepEqual(start, [36, 29, 2]);
  [W, H, D].forEach((n, a) => assert.ok(Math.abs(Math.abs(step[a]) * (n - 1) - (region.to[a] - region.from[a] - 1)) < 1e-9));
  for (const [r, a, s] of [
    [0, 0, 0],
    [W - 1, H - 1, D - 1],
    [7, 12, 30],
    [13, 1, 44],
  ]) {
    const v = [r, a, s].map((n, axis) => start[axis] + n * step[axis]);
    const expected = Math.trunc(volume.sample(...v) + Math.sign(volume.sample(...v)) * 1e-9);
    assert.equal(image[(s * H + a) * W + r], expected);
  }
});

test('sizes are rounded as the original tool rounds them', () => {
  // 5 and 7 voxels of 0.25 mm are 2.5 and 3.5 voxels of 0.5 mm: halves go to the even size.
  const volume = ramp([5, 7, 9], [0.25, 0.25, 0.25]);
  const { dims } = regionImage(volume, { from: [0, 0, 0], to: [5, 7, 9] });
  assert.deepEqual(dims, [4, 4, 2]);
});

test('a region too big for the network is refused', () => {
  const volume = new Volume({ dims: [600, 600, 600], spacing: [0.5, 0.5, 0.5], origin: [0, 0, 0], axes: AXES, data: new Int16Array(1) });
  assert.throws(
    () => regionImage(volume, { from: [0, 0, 0], to: [600, 600, 600] }),
    (err) => err.code === 'too-large',
  );
});

// An answer as the network gives it: `shapes` = [tooth number 1..32, inside(r, a, s) -> share 0..255]
function answerFor(dims, shapes) {
  const [D, H, W] = dims;
  const answer = new Uint8Array(D * H * W * 4);
  for (let s = 0, p = 0; s < D; s++) {
    for (let a = 0; a < H; a++) {
      for (let r = 0; r < W; r++, p += 4) {
        const here = shapes.map(([tooth, share]) => [tooth, share(r, a, s)]).filter(([, v]) => v > 0);
        here.sort((x, y) => y[1] - x[1]);
        here.slice(0, 2).forEach(([tooth, share], n) => {
          answer[p + n * 2] = tooth;
          answer[p + n * 2 + 1] = share;
        });
      }
    }
  }
  return answer;
}

// A share that crosses one half exactly at the surface of a ball.
const ball = (centre, radius) => (r, a, s) => Math.max(0, Math.min(255, Math.round(127.5 + 200 * (radius - Math.hypot(r - centre[0], a - centre[1], s - centre[2])))));
const either = (...shares) => (r, a, s) => Math.max(...shares.map((share) => share(r, a, s)));

const DIMS = [40, 50, 60]; // depth, height, width
const FIRST = FDI.indexOf(11) + 1;
const SECOND = FDI.indexOf(36) + 1;
const SPECK = FDI.indexOf(48) + 1;

test('one grid per tooth: stray pieces go, holes are filled, specks are not teeth', () => {
  const hollow = ball([18, 20, 20], 8);
  const core = ball([18, 20, 20], 2.5);
  const answer = answerFor(DIMS, [
    [FIRST, either((r, a, s) => (core(r, a, s) > 127 ? 0 : hollow(r, a, s)), ball([50, 40, 8], 2))],
    [SECOND, ball([36, 20, 20], 7)],
    [SPECK, ball([8, 42, 32], 1.6)],
  ]);
  const teeth = decodeTeeth(answer, DIMS);
  assert.deepEqual(
    teeth.map((t) => t.fdi),
    [11, 36],
  );
  const [first] = teeth;
  const value = (r, a, s) => first.field[r - first.low[0] + first.size[0] * (a - first.low[1] + first.size[1] * (s - first.low[2]))];
  assert.ok(value(18, 20, 20) >= 128, 'the hole is filled');
  assert.ok(first.low[0] + first.size[0] < 40, 'the stray piece is gone');
  const full = (4 / 3) * Math.PI * (8 * VOXEL) ** 3;
  assert.ok(Math.abs(first.mm3 / full - 1) < 0.08, `${first.mm3} of ${full.toFixed(0)} mm³`);
});

test('restorations are kept apart from the teeth, however many pieces there are', () => {
  const implant = FDI.length + 3;
  const answer = answerFor(DIMS, [
    [FIRST, ball([18, 20, 20], 8)],
    [implant, either(ball([34, 12, 12], 5), ball([48, 30, 24], 5), ball([8, 42, 32], 1.6))],
  ]);
  const found = decodeTeeth(answer, DIMS);
  assert.deepEqual(
    found.map((t) => [t.kind, t.fdi]),
    [
      ['tooth', 11],
      ['implant', 0],
    ],
  );
  const one = (4 / 3) * Math.PI * (5 * VOXEL) ** 3;
  assert.ok(Math.abs(found[1].mm3 / (2 * one) - 1) < 0.1, `${found[1].mm3} mm³ for two of ${one.toFixed(0)}`);
});

test('an answer of the wrong length is not read', () => {
  assert.throws(() => decodeTeeth(new Uint8Array(12), DIMS));
});

/** Edges not shared by exactly two triangles, and the volume the surface encloses. */
function measure(positions) {
  const { index, vertices } = weld(positions);
  const edges = new Map();
  let volume = 0;
  for (let t = 0; t < index.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const key = [index[t + e], index[t + ((e + 1) % 3)]].sort((x, y) => x - y).join('-');
      edges.set(key, (edges.get(key) || 0) + 1);
    }
    const [a, b, c] = [0, 1, 2].map((n) => vertices.subarray(index[t + n] * 3, index[t + n] * 3 + 3));
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  return { open: [...edges.values()].filter((n) => n !== 2).length, volume };
}

test('a tooth becomes a closed surface in the right place of the scan', () => {
  const volume = new Volume({ dims: [120, 100, 80], spacing: [0.25, 0.25, 0.5], origin: [-10, -20, 30], axes: AXES, data: new Int16Array(120 * 100 * 80) });
  const region = regionImage(volume, { from: [10, 8, 6], to: [110, 92, 70] });
  const centre = [14, 18, 30]; // network voxel (r, a, s)
  const teeth = decodeTeeth(answerFor(region.dims, [[FIRST, ball(centre, 6)]]), region.dims);
  const surface = toothSurface(teeth[0], region, volume);

  const expected = volume.voxelToWorld(centre.map((v, a) => region.start[a] + v * region.step[a]));
  const radius = [0, 1, 2].map((a) => 6 * Math.abs(region.step[a]) * volume.spacing[a]);
  for (let a = 0; a < 3; a++) {
    let low = Infinity;
    let high = -Infinity;
    for (let n = a; n < surface.length; n += 3) {
      low = Math.min(low, surface[n]);
      high = Math.max(high, surface[n]);
    }
    assert.ok(Math.abs((low + high) / 2 - expected[a]) < 0.05, `centre along ${a}`);
    assert.ok(Math.abs((high - low) / 2 - radius[a]) < 0.1, `size along ${a}: ${(high - low) / 2} for ${radius[a]}`);
  }

  const rough = measure(surface);
  assert.equal(rough.open, 0, 'no gaps');
  const full = (4 / 3) * Math.PI * radius[0] * radius[1] * radius[2];
  assert.ok(Math.abs(rough.volume / full - 1) < 0.05, `faces outwards and encloses ${rough.volume.toFixed(1)} of ${full.toFixed(1)} mm³`);

  const smooth = measure(smoothSurface(surface));
  assert.equal(smooth.open, 0);
  assert.ok(Math.abs(smooth.volume / rough.volume - 1) < 0.02, 'smoothing does not shrink the tooth');
});
