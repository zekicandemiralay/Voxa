// Separating the jaws of a CT. All data is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LABEL, LOOSE, PART, onlyParts, separateJaws } from '../src/core/jaws.js';
import { analyse } from '../src/core/window.js';
import { jawLevels } from '../src/viewer/presets3d.js';
import { isosurface } from '../src/core/mesh.js';
import { Volume } from '../src/core/volume.js';
import { AT, LEVELS, makeHead } from './helpers/head.js';

const head = makeHead();
const result = separateJaws(head, LEVELS);
const grid = new Volume({ dims: result.dims, spacing: result.spacing, origin: result.origin, axes: result.axes, data: result.labels });
const at = (name) => grid.valueAt(...grid.worldToVoxel(AT[name]));

test('the bite is found between the two rows of teeth', () => {
  assert.ok(Math.abs(result.biteZ) < 2, `bite at ${result.biteZ.toFixed(1)} mm`);
});

test('each part goes to its own jaw, and the neck to neither', () => {
  for (const name of ['upperTooth', 'upperMolar']) assert.equal(at(name), LABEL.upperTooth, name);
  for (const name of ['lowerTooth', 'lowerMolar']) assert.equal(at(name), LABEL.lowerTooth, name);
  for (const name of ['upperBone', 'upperBack', 'palate', 'skullBase']) assert.equal(at(name), LABEL.upper, name);
  for (const name of ['lowerBone', 'branch']) assert.equal(at(name), LABEL.lower, name);
  assert.equal(at('neck'), LABEL.other);
});

test('a speck beside a jaw goes with it when hidden, but is not saved with it', () => {
  // Two small bright blobs: 2 mm in front of the lower bone, and far from everything.
  const noisy = new Volume({ ...head, data: head.data.slice() });
  const blob = (centre) => {
    const [ci, cj, ck] = noisy.worldToVoxel(centre).map(Math.round);
    for (let k = ck; k < ck + 2; k++) for (let j = cj; j < cj + 2; j++) for (let i = ci; i < ci + 2; i++) noisy.data[i + noisy.dims[0] * (j + noisy.dims[1] * k)] = 1600;
    return [ci, cj, ck];
  };
  const beside = blob([AT.lowerBone[0], AT.lowerBone[1] - 6.5, AT.lowerBone[2]]);
  const alone = blob([0, 15, -28]);
  const parts = separateJaws(noisy, LEVELS);
  const index = ([i, j, k]) => i + noisy.dims[0] * (j + noisy.dims[1] * k);
  assert.equal(parts.labels[index(beside)], LABEL.lower | LOOSE);
  assert.equal(parts.labels[index(beside)] & PART, LABEL.lower);
  assert.equal(parts.labels[index(alone)], LABEL.other);
  const saved = onlyParts(noisy, parts, [LABEL.lower, LABEL.lowerTooth]);
  assert.ok(saved.data[index(beside)] < 0, 'the speck was saved with the jaw');
});

test('saving one jaw leaves the other out', () => {
  const lower = onlyParts(head, result, [LABEL.lower, LABEL.lowerTooth]);
  const surface = isosurface(lower, LEVELS.bone);
  assert.ok(surface.length > 9000);
  let highestInFront = -Infinity;
  let highest = -Infinity;
  for (let i = 0; i < surface.length; i += 3) {
    if (surface[i + 1] < -15) highestInFront = Math.max(highestInFront, surface[i + 2]);
    highest = Math.max(highest, surface[i + 2]);
  }
  assert.ok(highestInFront < 1.5, `upper teeth came along: ${highestInFront.toFixed(1)} mm`);
  assert.ok(highest > 18, 'the rising branches are there');
});

test('the levels the app derives from the scan work as well', () => {
  const own = separateJaws(head, jawLevels(head.meta, analyse(head)));
  const labels = new Volume({ dims: own.dims, spacing: own.spacing, origin: own.origin, axes: own.axes, data: own.labels });
  const part = (name) => labels.valueAt(...labels.worldToVoxel(AT[name]));
  assert.equal(part('upperMolar'), LABEL.upperTooth);
  assert.equal(part('lowerMolar'), LABEL.lowerTooth);
  assert.equal(part('branch'), LABEL.lower);
  assert.equal(part('skullBase'), LABEL.upper);
  assert.equal(part('upperBack'), LABEL.upper);
});

test('one jaw can be saved from a shrunk copy too', () => {
  for (const factor of [2, 3]) {
    const small = head.downsample(factor);
    const upper = onlyParts(small, result, [LABEL.upper, LABEL.upperTooth]);
    const value = (name) => upper.valueAt(...upper.worldToVoxel(AT[name]));
    assert.ok(value('upperBone') > LEVELS.bone, `upper bone at 1/${factor}`);
    assert.ok(value('lowerBone') < 0, `lower bone left out at 1/${factor}`);
  }
});

test('a scan without two rows of teeth says so', () => {
  const soft = new Volume({ ...head, data: head.data.map((v) => Math.min(v, 40)) });
  assert.throws(() => separateJaws(soft, LEVELS), (err) => err.code === 'no-teeth');
  const lowerOnly = new Volume({ ...head, data: head.data.map((v, p) => (p >= (head.data.length / 74) * 36 ? Math.min(v, 40) : v)) });
  assert.throws(() => separateJaws(lowerOnly, LEVELS), (err) => err.code === 'no-teeth' || err.code === 'one-jaw');
});
