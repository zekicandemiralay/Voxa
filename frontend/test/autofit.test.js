// Placing a jaw scan on a CT by itself, and comparing a placed scan with teeth drawn
// from the CT. All data is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { autoFit, cropVolume } from '../src/core/autofit.js';
import { BAND, FULL, compareCsv, compareScan, distanceColor } from '../src/core/compare.js';
import { findToothRegions } from '../src/core/teeth.js';
import { applyMatrix } from '../src/core/vec.js';
import { makeJaw } from './helpers/jaw.js';
import { ctOfJaw } from './helpers/ct-of-jaw.js';

const LEVELS = { teeth: 1500, soft: 0, enamel: 2000 };
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** The scan as a scanner might save it: turned over and moved far away. */
function elsewhere(positions) {
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y, z] = positions.subarray(i, i + 3);
    // a third of a turn about the diagonal, a further 30° about x, and away
    const [a, b, c] = [y, z, x];
    out.set([a + 55, b * 0.866 - c * 0.5 - 20, b * 0.5 + c * 0.866 + 80], i);
  }
  return out;
}

function furthest(matrix, from, to) {
  let worst = 0;
  for (let i = 0; i < from.length; i += 9 * 41) {
    const p = applyMatrix(matrix, [from[i], from[i + 1], from[i + 2]]);
    worst = Math.max(worst, Math.hypot(p[0] - to[i], p[1] - to[i + 1], p[2] - to[i + 2]));
  }
  return worst;
}

function teethOf(positions, found) {
  return found.regions.map(({ fdi }, n) => {
    const own = [];
    for (let c = 0; c < found.region.length; c += 3) {
      if (found.region[c] === n + 1) own.push(...positions.subarray(c * 3, c * 3 + 9));
    }
    return { fdi, positions: Float32Array.from(own) };
  });
}

for (const jaw of ['upper', 'lower']) {
  test(`${jaw} jaw: a scan turned any way is put back on the CT, with or without drawn teeth`, () => {
    const model = makeJaw({ jaw });
    const volume = ctOfJaw(model.positions, jaw);
    const moved = elsewhere(model.positions);
    const found = findToothRegions(moved, { jaw });
    for (const teeth of [null, teethOf(model.positions, findToothRegions(model.positions, { jaw }))]) {
      const fit = autoFit({ volume, positions: moved, scans: [{ jaw, found }], levels: LEVELS, teeth });
      assert.equal(fit.jaw, jaw);
      assert.equal(fit.weak, false);
      const off = furthest(fit.matrix, moved, model.positions);
      assert.ok(off < 0.4, `${teeth ? 'with' : 'without'} drawn teeth: ${off.toFixed(2)} mm off`);
      assert.ok(fit.typical <= 0.2, `edges ${fit.typical} mm away`);
    }
  });
}

// As after an arch was widened between the CT and the scan.
test('a scan whose teeth stand elsewhere than in the CT is refused', () => {
  const volume = ctOfJaw(makeJaw({ jaw: 'upper' }).positions, 'upper');
  const wider = makeJaw({ jaw: 'upper' }).positions.map((v, i) => (i % 3 ? v : v * 1.3));
  const found = findToothRegions(wider, { jaw: 'upper' });
  assert.throws(
    () => autoFit({ volume, positions: wider, scans: [{ jaw: 'upper', found }], levels: LEVELS }),
    (err) => err.code === 'no-fit'
  );
});

/** Part of a ball as loose triangles, facing outwards. */
function ball(radius, { from = 0, to = Math.PI, around = 48, down = 32 } = {}) {
  const at = (i, j) => {
    const theta = from + ((to - from) * i) / down;
    const phi = (2 * Math.PI * (j % around)) / around;
    return [radius * Math.sin(theta) * Math.cos(phi), radius * Math.sin(theta) * Math.sin(phi), radius * Math.cos(theta)].map((v) => Math.round(v * 1e4) / 1e4);
  };
  const out = [];
  for (let i = 0; i < down; i++) {
    for (let j = 0; j < around; j++) {
      out.push(...at(i, j), ...at(i + 1, j), ...at(i + 1, j + 1));
      out.push(...at(i, j), ...at(i + 1, j + 1), ...at(i, j + 1));
    }
  }
  return Float32Array.from(out);
}

test('the comparison says how far, which way, and leaves the gum alone', () => {
  const teeth = [{ fdi: 11, positions: ball(4) }];
  for (const [radius, expected] of [
    [4.4, 0.4],
    [3.8, -0.2],
  ]) {
    const scan = ball(radius, { to: Math.PI / 2 });
    const region = new Uint8Array(scan.length / 3).fill(1);
    const result = compareScan({ positions: scan, region, matrix: IDENTITY, teeth });
    assert.equal(result.teeth.length, 1);
    assert.ok(Math.abs(result.teeth[0].middle - expected) < 0.03, `${result.teeth[0].middle} for ${expected}`);
    assert.ok(Math.abs(result.all.typical - Math.abs(expected)) < 0.03);
    assert.equal(result.all.within, Math.abs(expected) <= BAND ? 1 : 0);
    // The rim of the cap borders no gum, so every corner is coloured by its distance.
    distanceColor(result.teeth[0].middle).forEach((channel, n) => assert.ok(Math.abs(result.colors[n] - channel) < 12, `channel ${n}`));
  }
  const scan = ball(4.4, { to: Math.PI / 2 });
  const gum = compareScan({ positions: scan, region: new Uint8Array(scan.length / 3), matrix: IDENTITY, teeth });
  assert.equal(gum.all, null);
  assert.deepEqual([...gum.colors.subarray(0, 3)], [128, 128, 132]);
  // A scan placed far from every tooth has nothing to say either.
  const away = compareScan({ positions: scan, region: new Uint8Array(scan.length / 3).fill(1), matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 60, 0, 0, 1], teeth });
  assert.equal(away.all, null);
});

test('each jaw is held against its own teeth, even where the other jaw touches it', () => {
  // The same place taken by an upper and, a little further in, by a lower tooth.
  const teeth = [
    { fdi: 11, positions: ball(4) },
    { fdi: 41, positions: ball(4.35) },
  ];
  const scan = ball(4.4, { to: Math.PI / 2 });
  const region = new Uint8Array(scan.length / 3).fill(1);
  const compare = (up) => compareScan({ positions: scan, region, matrix: IDENTITY, teeth, up });
  const upper = compare([0, 0, -1]); // upper teeth point down
  assert.equal(upper.jaw, 'upper');
  assert.deepEqual(upper.teeth.map((t) => t.fdi), [11]);
  assert.ok(Math.abs(upper.all.middle - 0.4) < 0.03);
  const lower = compare([0, 0, 1]);
  assert.equal(lower.jaw, 'lower');
  assert.deepEqual(lower.teeth.map((t) => t.fdi), [41]);
});

test('a scan that shows no crowns is told apart from one that does not fit', () => {
  const volume = ctOfJaw(makeJaw({ jaw: 'upper' }).positions, 'upper');
  const positions = ball(20);
  const found = findToothRegions(positions, { jaw: 'upper' });
  assert.throws(
    () => autoFit({ volume, positions, scans: [{ jaw: 'upper', found }], levels: LEVELS }),
    (err) => err.code === 'not-teeth'
  );
});

test('a part cut out of a volume keeps its place and its values', () => {
  const volume = ctOfJaw(makeJaw({ jaw: 'upper' }).positions, 'upper');
  const part = cropVolume(volume, { from: [40, 30, 10], to: [90, 70, 40] });
  assert.deepEqual(part.dims, [50, 40, 30]);
  for (const [i, j, k] of [
    [0, 0, 0],
    [49, 39, 29],
    [13, 27, 8],
  ]) {
    assert.equal(part.valueAt(i, j, k), volume.valueAt(i + 40, j + 30, k + 10));
    const there = volume.voxelToWorld([i + 40, j + 30, k + 10]);
    part.voxelToWorld([i, j, k]).forEach((v, a) => assert.ok(Math.abs(v - there[a]) < 1e-9));
  }
});

test('the comparison saves as a table a spreadsheet reads, in either number style', () => {
  const text = { jaw: 'Jaw', tooth: 'Tooth', middle: 'Diff. (mm)', typical: 'Typical (mm)', within: '≤ 0.25 mm (%)', all: 'All crowns', meaning: 'What it is, said "plainly"', note: 'Not certified; check it' };
  const figures = (middle, typical, within) => ({ middle, typical, within });
  const scans = [
    { name: 'Upper jaw', teeth: [{ fdi: 11, ...figures(0.114, 0.126, 0.834) }, { fdi: 21, ...figures(-0.002, 0.1, 1) }], all: figures(0.06, 0.12, 0.9) },
    { name: 'Lower jaw · alt, son.stl', teeth: [{ fdi: 31, ...figures(-0.31, 0.31, 0.2) }], all: figures(-0.31, 0.31, 0.2) },
  ];
  const dotted = compareCsv({ scans, text });
  assert.equal(dotted.charCodeAt(0), 0xfeff);
  assert.deepEqual(dotted.slice(1).split('\r\n'), [
    'Jaw,Tooth,Diff. (mm),Typical (mm),≤ 0.25 mm (%)',
    'Upper jaw,11,0.11,0.13,83',
    'Upper jaw,21,0.00,0.10,100', // never "-0.00"
    'Upper jaw,All crowns,0.06,0.12,90',
    '"Lower jaw · alt, son.stl",31,-0.31,0.31,20',
    '"Lower jaw · alt, son.stl",All crowns,-0.31,0.31,20',
    '',
    '"What it is, said ""plainly"""',
    'Not certified; check it',
    '',
  ]);
  const commas = compareCsv({ scans, text, decimal: ',' }).split('\r\n');
  assert.equal(commas[1], 'Upper jaw;11;0,11;0,13;83');
  assert.equal(commas[4], 'Lower jaw · alt, son.stl;31;-0,31;0,31;20');
  assert.equal(commas[8], '"Not certified; check it"');
});

test('colours run from blue inside through green to red outside', () => {
  assert.deepEqual(distanceColor(-2), [37, 99, 235]);
  assert.deepEqual(distanceColor(0), [74, 222, 128]);
  assert.deepEqual(distanceColor(FULL + 1), [220, 38, 38]);
});
