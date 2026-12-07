import test from 'node:test';
import assert from 'node:assert/strict';
import './helpers/codecs.js';
import { ctSlice, dicomFile, imageElements } from './helpers/dicom.js';
import { readDicomInfo } from '../src/core/dicom/parse.js';
import { groupSeries, loadVolume } from '../src/core/dicom/series.js';
import { Volume, planeLabels } from '../src/core/volume.js';

const close = (actual, expected, tolerance = 1e-6, message) =>
  expected.forEach((e, i) => assert.ok(Math.abs(actual[i] - e) <= tolerance, `${message || ''} [${actual}] != [${expected}]`));

function files(list) {
  const bytes = new Map(list.map((data, i) => [`s${i}.dcm`, data]));
  const series = groupSeries([...bytes].map(([key, data]) => ({ key, info: readDicomInfo(data) })));
  return { series, load: (s) => loadVolume(s, async (key) => bytes.get(key)) };
}

test('shuffled slices become one volume in patient order', async () => {
  const order = [3, 0, 4, 1, 2];
  const { series, load } = files(order.map((index) => ctSlice({ index, slope: 1, intercept: -1000 })));
  assert.equal(series.length, 1);
  assert.equal(series[0].kind, 'volume');
  assert.deepEqual(series[0].warnings, []);

  const volume = await load(series[0]);
  assert.deepEqual(volume.dims, [10, 8, 5]);
  close(volume.spacing, [0.5, 0.5, 2]);
  assert.ok(volume.data instanceof Int16Array);
  // value = slice*100 + row*10 + column - 1000
  assert.equal(volume.valueAt(0, 0, 0), -1000);
  assert.equal(volume.valueAt(3, 2, 4), 400 + 20 + 3 - 1000);
  close(volume.voxelToWorld([2, 4, 3]), [1, 2, 6]);
  close(volume.worldToVoxel([1, 2, 6]), [2, 4, 3]);
});

test('the common CT encodings stay 16 bit', async () => {
  // Unsigned storage with an offset, as most CT scanners write it.
  const unsigned = (index) =>
    dicomFile(
      imageElements({
        rows: 4,
        columns: 4,
        pixels: new Uint16Array(16).fill(index === 0 ? 65535 : 1064),
        extra: [
          ['0020000E', 'UI', '1.2.3.200'],
          ['00200032', 'DS', [0, 0, index]],
          ['00200037', 'DS', [1, 0, 0, 0, 1, 0]],
          ['00280030', 'DS', [1, 1]],
          ['00281052', 'DS', -1024],
          ['00281053', 'DS', 1],
        ],
      })
    );
  const { series, load } = files([0, 1, 2].map(unsigned));
  const volume = await load(series[0]);
  assert.ok(volume.data instanceof Int16Array);
  assert.equal(volume.valueAt(0, 0, 1), 40);
  assert.equal(volume.valueAt(0, 0, 0), 32767, 'a stray extreme value is clipped, not wrapped around');
});

test('fractional rescaling keeps exact values', async () => {
  const { series, load } = files([0, 1, 2].map((index) => ctSlice({ index, slope: 0.5, value: () => 3 })));
  const volume = await load(series[0]);
  assert.ok(volume.data instanceof Float32Array);
  assert.equal(volume.valueAt(0, 0, 0), 1.5);
});

test('feet-first and mirrored scans are turned the same way as the rest', async () => {
  // Rows run towards the patient's right, slices towards the feet.
  const list = [0, 1, 2, 3].map((index) => ctSlice({ index, orientation: [-1, 0, 0, 0, 1, 0], position: [10, 0, -index * 2] }));
  const { series, load } = files(list);
  const volume = await load(series[0]);
  close(volume.axes[0], [1, 0, 0]);
  close(volume.axes[1], [0, 1, 0]);
  close(volume.axes[2], [0, 0, 1]);
  // File slice 0 was the top one, its column 0 the leftmost (+x = 10 mm).
  const top = volume.worldToVoxel([10, 0, 0]);
  close(top, [9, 0, 3]);
  assert.equal(volume.valueAt(...top), 0);
  const bottom = volume.worldToVoxel([10, 0, -6]);
  assert.equal(volume.valueAt(...bottom), 300);
});

test('a sagittal acquisition is rearranged into patient axes', async () => {
  // Rows run to posterior (+y), columns run to the feet (-z), slices go to patient left (+x).
  const list = [0, 1, 2, 3].map((index) => ctSlice({ index, orientation: [0, 1, 0, 0, 0, -1], position: [index * 2, 0, 0], spacing: [1, 0.5] }));
  const { series, load } = files(list);
  const volume = await load(series[0]);
  assert.deepEqual(volume.dims, [4, 10, 8]);
  close(volume.spacing, [2, 0.5, 1]);
  // File (column u, row v, slice s) sits at x = 2s, y = 0.5u, z = -v.
  const at = volume.worldToVoxel([4, 1.5, -5]).map(Math.round);
  assert.equal(volume.valueAt(...at), 200 + 50 + 3);
});

test('uneven slice gaps are resampled and reported', async () => {
  const zs = [0, 2, 4, 8, 10];
  const { series, load } = files(zs.map((z, index) => ctSlice({ index, position: [0, 0, z], value: () => z * 10 })));
  assert.deepEqual(series[0].warnings, ['nonUniform']);
  const volume = await load(series[0]);
  assert.equal(volume.dims[2], 6);
  assert.equal(volume.valueAt(0, 0, 3), 60); // halfway across the gap
});

test('two echoes at the same positions become two volumes', () => {
  const list = [];
  for (const echo of [1, 2]) for (let index = 0; index < 4; index++) list.push(ctSlice({ index, extra: [['00180086', 'IS', echo]] }));
  const { series } = files(list);
  assert.equal(series.filter((s) => s.kind === 'volume').length, 2);
  assert.deepEqual(series.map((s) => s.phase), [1, 2]);
});

test('fewer than three images, and colour, stay a 2D stack', () => {
  assert.equal(files([ctSlice({ index: 0 }), ctSlice({ index: 1 })]).series[0].kind, 'stack');
  const colour = [0, 1, 2].map(() => dicomFile(imageElements({ rows: 2, columns: 2, bits: 8, samples: 3, modality: 'US', pixels: new Uint8Array(12) })));
  assert.equal(files(colour).series[0].kind, 'stack');
});

function ramp(dims = [4, 5, 6], spacing = [1, 2, 3]) {
  const [nx, ny, nz] = dims;
  const data = new Int16Array(nx * ny * nz);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) data[i + nx * (j + ny * k)] = i + 10 * j + 100 * k;
  return new Volume({ dims, spacing, origin: [0, 0, 0], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], data, meta: {} });
}

test('slices in the three planes follow radiological display', () => {
  const v = ramp();
  const axial = v.extractSlice('axial', 2);
  assert.deepEqual([axial.width, axial.height], [4, 5]);
  assert.equal(axial.data[1 * 4 + 3], 3 + 10 + 200);
  const coronal = v.extractSlice('coronal', 3);
  assert.deepEqual([coronal.width, coronal.height], [4, 6]);
  assert.equal(coronal.data[0], 0 + 30 + 500); // top row is the most superior slice
  const sagittal = v.extractSlice('sagittal', 1);
  assert.deepEqual([sagittal.width, sagittal.height], [5, 6]);
  assert.equal(sagittal.data[5 * 5 + 4], 1 + 40 + 0);

  for (const plane of ['axial', 'coronal', 'sagittal']) {
    const [u, w, index] = v.voxelToSlice(plane, [1, 2, 3]);
    assert.deepEqual(v.sliceToVoxel(plane, u, w, index), [1, 2, 3]);
    assert.equal(v.extractSlice(plane, index).data[w * v.planeInfo(plane).width + u], 321);
  }
  assert.deepEqual(planeLabels(v, 'axial'), { right: 'L', left: 'R', bottom: 'P', top: 'A' });
  assert.deepEqual(planeLabels(v, 'coronal'), { right: 'L', left: 'R', bottom: 'I', top: 'S' });
  assert.deepEqual(planeLabels(v, 'sagittal'), { right: 'P', left: 'A', bottom: 'I', top: 'S' });
});

test('slabs, sampling and downsampling', () => {
  const v = ramp();
  assert.equal(v.extractSlice('axial', 2, { slab: 3, mode: 'max' }).data[0], 300);
  assert.equal(v.extractSlice('axial', 2, { slab: 3, mode: 'min' }).data[0], 100);
  assert.equal(v.extractSlice('axial', 2, { slab: 3, mode: 'mean' }).data[0], 200);
  assert.equal(v.sample(1.5, 0, 0.5), 51.5);
  assert.equal(v.sample(-2, 0, 0), null);

  const small = v.downsample(2);
  assert.deepEqual(small.dims, [2, 2, 3]);
  close(small.spacing, [2, 4, 6]);
  close(small.origin, [0.5, 1, 1.5]);
  assert.equal(small.valueAt(0, 0, 0), Math.trunc((0 + 1 + 10 + 11 + 100 + 101 + 110 + 111) / 8));
});
