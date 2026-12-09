// Pulling the tooth finder's surfaces onto the CT's edges. The teeth are invented
// shapes whose true surface is known exactly.
import test from 'node:test';
import assert from 'node:assert/strict';
import { REACH, fitBox, fitToEdges, otherParts, worthFitting } from '../src/core/toothEdges.js';
import { smoothSurface, toothSurface } from '../src/core/toothAi.js';
import { Volume } from '../src/core/volume.js';

const AXES = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
const MM = 0.2; // the scan's voxels
const STEP = 0.5 / MM; // scan voxels per network voxel
const DENSE = 2000;
const SOFT = 0;

// A root-like shape along z with ridges finer than the network can draw, and the
// distance from its surface (negative inside).
function shape(x, y, radius = 3) {
  const [z0, z1] = [5, 17];
  return ([px, py, pz]) => {
    const z = Math.min(z1, Math.max(z0, pz));
    const r = radius + 0.25 * Math.sin((2 * Math.PI * z) / 3.5);
    const slope = pz === z ? (0.25 * 2 * Math.PI * Math.cos((2 * Math.PI * z) / 3.5)) / 3.5 : 0;
    return (Math.hypot(px - x, py - y, pz - z) - r) / Math.hypot(1, slope);
  };
}

const clamp = (v) => Math.min(1, Math.max(0, v));

/** A scan of `dense` shapes (blurred and a little noisy, as a real one is). */
function scan(dims, dense, noise = 40) {
  const data = new Int16Array(dims[0] * dims[1] * dims[2]);
  let seed = 7;
  for (let k = 0, p = 0; k < dims[2]; k++) {
    for (let j = 0; j < dims[1]; j++) {
      for (let i = 0; i < dims[0]; i++, p++) {
        const d = Math.min(...dense.map((f) => f([i * MM, j * MM, k * MM])));
        seed = (seed * 48271) % 2147483647;
        data[p] = SOFT + (DENSE - SOFT) / (1 + Math.exp(d / 0.09)) + (seed % (2 * noise + 1)) - noise;
      }
    }
  }
  return new Volume({ dims, spacing: [MM, MM, MM], origin: [0, 0, 0], axes: AXES, data });
}

/** What the network would say of a shape: shares on its coarse grid, `fat` mm too wide. */
function network(volume, truth, fat) {
  const grid = { start: [volume.dims[0] - 1, volume.dims[1] - 1, 0], step: [-STEP, -STEP, STEP] };
  const size = volume.dims.map((n) => Math.floor((n - 1) / STEP) + 1);
  const field = new Uint8Array(size[0] * size[1] * size[2]);
  for (let s = 0, p = 0; s < size[2]; s++) {
    for (let a = 0; a < size[1]; a++) {
      for (let r = 0; r < size[0]; r++, p++) {
        const world = volume.voxelToWorld([r, a, s].map((v, n) => grid.start[n] + v * grid.step[n]));
        field[p] = Math.round(255 * clamp(0.5 - (truth(world) - fat) / 0.8));
      }
    }
  }
  const part = { kind: 'tooth', fdi: 11, low: [0, 0, 0], size, field };
  return { grid, part, surface: smoothSurface(toothSurface(part, grid, volume)) };
}

const corners = (positions) => Array.from({ length: positions.length / 3 }, (_, i) => [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]]);
const at = (values, share) => values.slice().sort((a, b) => a - b)[Math.floor((values.length - 1) * share)];
const errors = (positions, truth) => corners(positions).map((p) => Math.abs(truth(p)));

test('a surface the network drew too wide is pulled onto the edge, with its fine ridges', () => {
  const truth = shape(6, 6);
  const volume = scan([60, 60, 110], [truth]);
  const { surface } = network(volume, truth, 0.25);
  const fitted = fitToEdges(surface, volume, { least: 400 });
  const before = errors(surface, truth);
  const after = errors(fitted.positions, truth);
  assert.ok(at(before, 0.5) > 0.18, `the network's surface is off: ${at(before, 0.5)}`);
  assert.ok(at(after, 0.5) < 0.05, `half within ${at(after, 0.5)}`);
  assert.ok(at(after, 0.95) < 0.12, `95 % within ${at(after, 0.95)}`);
  assert.ok(fitted.seen > 0.85, `edges seen at ${fitted.seen}`);
  assert.ok(fitted.positions.length === surface.length * 4, 'four triangles for each');
  // Still one closed surface: every edge belongs to two triangles.
  const edges = new Map();
  const key = (p) => p.join(',');
  const list = corners(fitted.positions).map(key);
  for (let t = 0; t < list.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const name = [list[t + e], list[t + ((e + 1) % 3)]].sort().join('|');
      edges.set(name, (edges.get(name) || 0) + 1);
    }
  }
  assert.ok([...edges.values()].every((n) => n === 2), 'closed');
});

test('where the CT shows no edge the surface stays about where the network put it', () => {
  const truth = shape(6, 6);
  // Bone as dense as the tooth against one side of its lower half.
  const bone = ([x, , z]) => Math.max(6 + 1.5 - x, z - 11);
  const volume = scan([60, 60, 110], [truth, bone]);
  const { surface } = network(volume, truth, 0.25);
  const { positions } = fitToEdges(surface, volume, { least: 400 });
  const moved = corners(positions).map((p) => ({ p, from: Math.abs(truth(p) - 0.25) }));
  assert.ok(moved.every((m) => m.from <= REACH + 0.15), `furthest ${Math.max(...moved.map((m) => m.from))}`);
  const buried = moved.filter(({ p }) => p[0] > 8.4 && p[2] > 6 && p[2] < 9.5).map((m) => m.from);
  assert.ok(buried.length > 100);
  assert.ok(at(buried, 0.9) < 0.2, `buried side moved ${at(buried, 0.9)}`);
  // and the free side is still fitted
  const free = corners(positions).filter((p) => p[0] < 4);
  assert.ok(at(errors(new Float32Array(free.flat()), truth), 0.5) < 0.06);
});

test('a noisy scan still comes out better than the network alone', () => {
  const truth = shape(6, 6);
  const volume = scan([60, 60, 110], [truth], 400); // a fifth of the tooth's contrast
  const { surface } = network(volume, truth, 0.25);
  const after = errors(fitToEdges(surface, volume, { least: 400 }).positions, truth);
  assert.ok(at(after, 0.5) < 0.07, `half within ${at(after, 0.5)}`);
  assert.ok(at(after, 0.95) < 0.2, `95 % within ${at(after, 0.95)}`);
});

test('two teeth that touch do not grow into each other', () => {
  const left = shape(5, 6);
  const right = shape(11.65, 6); // 0.15 mm between their widest rings
  const volume = scan([90, 60, 110], [left, right]);
  const one = network(volume, left, 0);
  const two = network(volume, right, 0);
  const others = otherParts([one.part, { ...two.part, fdi: 21 }], one.grid, volume);
  const fitted = fitToEdges(one.surface, volume, { least: 400, blocked: others(0) });
  const into = corners(fitted.positions).map((p) => -right(p));
  assert.ok(Math.max(...into) < 0.1, `reaches ${Math.max(...into)} mm into its neighbour`);
  assert.ok(at(errors(fitted.positions, left), 0.5) < 0.06);
});

test('nothing is looked for beyond what the network gives to something else', () => {
  const truth = shape(6, 6);
  const volume = scan([60, 60, 110], [truth]);
  const { surface } = network(volume, truth, -0.4); // too narrow: the edge is 0.4 mm further out
  const free = fitToEdges(surface, volume, { least: 400 }).positions;
  assert.ok(at(errors(free, truth), 0.5) < 0.1, 'on its own it finds the edge');
  const taken = (p) => truth(p) > -0.2; // something else begins 0.2 mm outside the surface
  const kept = fitToEdges(surface, volume, { least: 400, blocked: taken }).positions;
  const reach = corners(kept).map((p) => truth(p) + 0.4);
  assert.ok(at(reach, 0.95) < 0.22, `moved ${at(reach, 0.95)} mm towards it`);
});

test('only a scan finer than the network is worth fitting to', () => {
  const like = (spacing) => ({ spacing });
  assert.ok(worthFitting(like([0.2, 0.2, 0.2])));
  assert.ok(worthFitting(like([0.4, 0.4, 0.4])));
  assert.ok(!worthFitting(like([0.5, 0.5, 0.5])));
  assert.ok(!worthFitting(like([0.3, 0.3, 1])));
});

test('the part of the scan handed over holds everything that is fitted', () => {
  const volume = { dims: [200, 180, 160], spacing: [0.2, 0.2, 0.2] };
  const grid = { start: [150, 140, 20], step: [-2.5, -2.5, 2.5] };
  const spare = Math.ceil((REACH + 1) / 0.2);
  // everything the network was given
  const all = fitBox(volume, grid, [40, 30, 50], null);
  assert.deepEqual(all.from, [Math.floor(150 - 49 * 2.5) - spare, Math.floor(140 - 29 * 2.5) - spare, 20 - spare]);
  assert.deepEqual(all.to, [150 + spare + 1, 140 + spare + 1, Math.ceil(20 + 39 * 2.5) + spare + 1]);
  // or just around what was found, and never outside the scan
  const some = fitBox(volume, grid, null, [{ low: [0, 0, 0], size: [10, 10, 10] }, { low: [60, 20, 50], size: [10, 10, 20] }]);
  assert.ok(some.from.every((v) => v >= 0));
  assert.ok(some.to.every((v, a) => v <= volume.dims[a]));
  assert.equal(some.to[0], 150 + spare + 1);
  assert.equal(some.to[2], 160);
});
