import test from 'node:test';
import assert from 'node:assert/strict';
import { bounds, measureMesh, parseStl, triangleCount, writeStl } from '../src/core/stl.js';
import { intersectPlane, isosurface, smoothNormals, transformPositions } from '../src/core/mesh.js';
import { fitRigid, refine, rmsError, surfacePoints, verticesNear } from '../src/core/registration.js';
import { applyMatrix, distance } from '../src/core/vec.js';
import { angleDeg, ellipseStats, lengthMm } from '../src/core/measure.js';
import { Volume } from '../src/core/volume.js';
import { analyse, defaultWindow, isCalibratedCt, presetsFor, renderGray } from '../src/core/window.js';
import { crossSection, panoramic, sampleCurve, suggestArch, teethLevel } from '../src/core/pano.js';

const near = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance, `${message || ''} ${a} is not within ${tolerance} of ${b}`);

// A closed cube of side `s` with outward-facing triangles.
function cube(s) {
  const p = (x, y, z) => [x * s, y * s, z * s];
  const quad = (a, b, c, d) => [a, b, c, a, c, d];
  return Float32Array.from(
    [
      ...quad(p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)),
      ...quad(p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)),
      ...quad(p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)),
      ...quad(p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)),
      ...quad(p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)),
      ...quad(p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)),
    ].flat()
  );
}

const signedVolume = (positions) => {
  let sum = 0;
  for (let i = 0; i < positions.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = positions.subarray(i, i + 9);
    sum += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  return sum;
};

function field(dims, spacing, value, origin = [0, 0, 0]) {
  const [nx, ny, nz] = dims;
  const data = new Int16Array(nx * ny * nz);
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) data[i + nx * (j + ny * k)] = value(origin[0] + i * spacing[0], origin[1] + j * spacing[1], origin[2] + k * spacing[2]);
    }
  }
  return new Volume({ dims, spacing, origin, axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], data, meta: { modality: 'CT' } });
}

test('STL round trip, binary and ASCII', () => {
  const positions = cube(10);
  const binary = writeStl(positions);
  assert.equal(binary.length, 84 + 12 * 50);
  assert.equal(triangleCount(binary), 12);
  assert.deepEqual([...parseStl(binary).positions], [...positions]);

  const ascii = `solid cube\n${Array.from({ length: 12 }, (_, t) => `facet normal 0 0 0\nouter loop\n${[0, 1, 2].map((v) => `vertex ${[...positions.subarray(t * 9 + v * 3, t * 9 + v * 3 + 3)].join(' ')}`).join('\n')}\nendloop\nendfacet`).join('\n')}\nendsolid`;
  assert.deepEqual([...parseStl(new TextEncoder().encode(ascii)).positions], [...positions]);
  assert.throws(() => parseStl(new TextEncoder().encode('solid x\nfacet\nendsolid')));

  const measured = measureMesh(positions);
  near(measured.area, 600, 1e-6);
  near(measured.volume, 1000, 1e-6);
  assert.deepEqual(bounds(positions).size, [10, 10, 10]);

  const moved = parseStl(writeStl(positions, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, -2, 3, 1])).positions;
  assert.deepEqual(bounds(moved).min, [5, -2, 3]);

  // A number per triangle in its spare bytes leaves the shape as it was.
  const marked = writeStl(positions, null, { marks: Uint16Array.from({ length: 12 }, (_, t) => 11 + t), title: 'Voxa teeth' });
  assert.equal(new TextDecoder().decode(marked.subarray(0, 10)), 'Voxa teeth');
  const view = new DataView(marked.buffer);
  assert.deepEqual(
    Array.from({ length: 12 }, (_, t) => view.getUint16(84 + t * 50 + 48, true)),
    Array.from({ length: 12 }, (_, t) => 11 + t)
  );
  assert.deepEqual([...parseStl(marked).positions], [...positions]);
});

test('a plane cuts a cube along a square', () => {
  const segments = intersectPlane(cube(10), [0, 0, 1], 4);
  let total = 0;
  for (let i = 0; i < segments.length; i += 6) {
    near(segments[i + 2], 4, 1e-6);
    total += distance(segments.slice(i, i + 3), segments.slice(i + 3, i + 6));
  }
  near(total, 40, 1e-4, 'perimeter');
  assert.equal(intersectPlane(cube(10), [0, 0, 1], 20).length, 0);
});

test('normals are smooth on curves and crisp on hard edges', () => {
  const flat = smoothNormals(cube(10));
  for (let i = 0; i < flat.length; i += 3) assert.equal(Math.max(Math.abs(flat[i]), Math.abs(flat[i + 1]), Math.abs(flat[i + 2])), 1);

  const sphere = isosurface(field([24, 24, 24], [1, 1, 1], (x, y, z) => Math.round((9 - Math.hypot(x - 11.5, y - 11.5, z - 11.5)) * 100)), 0);
  const normals = smoothNormals(sphere);
  for (let i = 0; i < sphere.length; i += 3 * 37) {
    const out = [sphere[i] - 11.5, sphere[i + 1] - 11.5, sphere[i + 2] - 11.5];
    const length = Math.hypot(...out);
    const cos = (normals[i] * out[0] + normals[i + 1] * out[1] + normals[i + 2] * out[2]) / length;
    assert.ok(cos > 0.9, `normal points outwards (${cos})`);
  }
});

test('the extracted surface of a ball has its size, faces outwards and is closed', () => {
  const radius = 9;
  const volume = field([30, 26, 24], [0.8, 1, 1.1], (x, y, z) => Math.round((radius - Math.hypot(x - 11.5, y - 12.5, z - 12)) * 200));
  const positions = isosurface(volume, 0);
  near(signedVolume(positions), (4 / 3) * Math.PI * radius ** 3, 90, 'volume (positive = outward winding)');
  near(measureMesh(positions).area, 4 * Math.PI * radius ** 2, 30, 'area');

  // A block reaching the border of the volume is still closed there, so it can be printed.
  const full = isosurface(field([5, 5, 5], [1, 1, 1], () => 100), 50);
  near(signedVolume(full), 125, 15);
});

test('three point pairs give the rigid transform back', () => {
  const angle = 0.7;
  const truth = [Math.cos(angle), Math.sin(angle), 0, 0, -Math.sin(angle), Math.cos(angle), 0, 0, 0, 0, 1, 0, 12, -7, 30, 1];
  const from = [[0, 0, 0], [20, 0, 0], [0, 15, 0], [3, 4, 9]];
  const to = from.map((p) => applyMatrix(truth, p));
  const found = fitRigid(from, to);
  near(rmsError(found, from, to), 0, 1e-6);
  found.forEach((v, i) => near(v, truth[i], 1e-6));
  assert.throws(() => fitRigid(from.slice(0, 2), to.slice(0, 2)), /need-three-pairs/);
  assert.throws(() => fitRigid([[1, 1, 1], [1, 1, 1], [1, 1, 1]], to.slice(0, 3)), /points-too-close/);
});

test('fine-tuning pulls a roughly placed surface onto the scan', () => {
  // Three bumps of different size: a surface with only one way to fit.
  const balls = [[15, 15, 15, 6], [27, 18, 15, 4], [18, 28, 17, 5]];
  const value = (x, y, z) => Math.round(Math.max(...balls.map(([a, b, c, r]) => r - Math.hypot(x - a, y - b, z - c))) * 200);
  const volume = field([90, 90, 66], [0.5, 0.5, 0.5], value);
  const surface = isosurface(field([180, 180, 132], [0.25, 0.25, 0.25], value), 0);

  const vertices = [];
  for (let i = 0; i < surface.length; i += 9 * 40) vertices.push([surface[i], surface[i + 1], surface[i + 2]]);
  const rough = [1, 0.02, 0, 0, -0.02, 1, 0, 0, 0, 0, 1, 0, 0.9, -0.5, 0.6, 1];
  const target = surfacePoints(volume, 0, { near: balls.map((b) => b.slice(0, 3)), radius: 9 });
  assert.ok(target.length > 1000);
  const result = refine(vertices, target, rough);
  assert.ok(result.error < 0.2, `error ${result.error}`);
  const worst = Math.max(...vertices.map((p) => distance(applyMatrix(result.matrix, p), p)));
  assert.ok(worst < 0.25, `still ${worst} mm off`);
  assert.ok(verticesNear(surface, [[15, 15, 21]], 3).length > 10);
});

test('moving a mesh', () => {
  const moved = transformPositions(Float32Array.from([1, 2, 3]), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, -1, 1]);
  assert.deepEqual([...moved], [11, 2, 2]);
});

test('lengths, angles and area statistics', () => {
  near(lengthMm([0, 0, 0], [3, 4, 0]), 5, 1e-9);
  near(angleDeg([1, 0, 0], [0, 0, 0], [0, 1, 0]), 90, 1e-9);
  const values = Float32Array.from({ length: 100 }, (_, i) => (i % 10 < 5 ? 10 : 30));
  const stats = ellipseStats(values, 10, 10, [0, 0], [4, 9]);
  assert.equal(stats.mean, 10);
  assert.equal(stats.sd, 0);
  assert.ok(stats.count > 20);
});

test('window defaults come from the file when sensible, else from the image', () => {
  // air, soft tissue, bone in roughly head-like shares
  const volume = field([40, 40, 40], [1, 1, 1], (x, y, z) => (x < 20 ? -1000 : x < 36 ? 40 + ((y * z) % 20) : 1200 + ((y + z) % 100)));
  const stats = analyse(volume);
  assert.ok(stats.soft > -1000 && stats.soft < 40, `soft ${stats.soft}`);
  assert.ok(stats.hard > 60 && stats.hard < 1200, `hard ${stats.hard}`);
  assert.deepEqual(defaultWindow({ window: { center: 40, width: 400 } }, stats), { center: 40, width: 400 });
  const auto = defaultWindow({ window: { center: 90000, width: 10 } }, stats);
  assert.ok(auto.width > 1000);

  assert.ok(isCalibratedCt({ modality: 'CT', manufacturer: 'SIEMENS' }, stats));
  assert.ok(!isCalibratedCt({ modality: 'CT', manufacturer: 'Vatech Company' }, stats), 'dental cone beam values are not Hounsfield units');
  assert.ok(presetsFor({ modality: 'CT' }, stats).some((p) => p.id === 'lung'));
  const dental = presetsFor({ modality: 'CT', manufacturer: 'Vatech' }, stats).map((p) => p.id);
  assert.ok(dental.includes('teeth') && !dental.includes('lung'));

  const out = new Uint32Array(3);
  renderGray([-10, 50, 500], 3, { center: 50, width: 100 }, false, out);
  assert.deepEqual([...out].map((v) => v & 0xff), [0, 127, 255]);
  renderGray([-10, 50, 500], 3, { center: 50, width: 100 }, true, out);
  assert.deepEqual([...out].map((v) => v & 0xff), [255, 128, 0]);
});

// A jaw: teeth along a parabola on the middle slices, a bright "spine" far behind.
function jaw() {
  return field([120, 120, 40], [0.6, 0.6, 0.6], (x, y, z) => {
    const toothY = 15 + 0.045 * (x - 36) ** 2;
    if (z > 9 && z < 15 && Math.abs(y - toothY) < 1.5 && Math.abs(x - 36) < 25) return 2000;
    if (Math.hypot(x - 36, y - 62) < 5) return 2000;
    return 0;
  });
}

test('the teeth level and a starting arch are found, and unrolled', () => {
  const volume = jaw();
  const slice = teethLevel(volume, 1000);
  assert.ok(slice * 0.6 > 9 && slice * 0.6 < 15, `slice ${slice}`);

  const arch = suggestArch(volume, slice, 1000);
  assert.equal(arch.length, 7);
  for (const [i, j] of arch) near(j * 0.6, 15 + 0.045 * (i * 0.6 - 36) ** 2, 2, 'arch follows the teeth');

  const curve = sampleCurve(arch, volume.spacing);
  const steps = curve.points.slice(1).map((p, n) => Math.hypot((p.i - curve.points[n].i) * 0.6, (p.j - curve.points[n].j) * 0.6));
  for (const step of steps.slice(0, -1)) near(step, curve.step, 0.02, 'even spacing');

  const pano = panoramic(volume, arch, { thickness: 4, mode: 'max' });
  assert.equal(pano.height, 40);
  assert.equal(pano.width, curve.points.length);
  const row = 40 - 1 - slice;
  const lit = [...pano.data.subarray(row * pano.width, (row + 1) * pano.width)].filter((v) => v > 1000).length;
  assert.ok(lit > pano.width * 0.9, `teeth visible along the whole panoramic (${lit}/${pano.width})`);
  assert.equal(pano.data[Math.floor(pano.width / 2)], 0, 'nothing above the teeth');

  const section = crossSection(volume, curve.points[Math.floor(curve.points.length / 2)], { halfWidth: 6 });
  const middle = Math.floor(section.width / 2);
  assert.ok(section.data[row * section.width + middle] > 1000);
  assert.equal(section.data[row * section.width], 0);

  // With nothing bright there is still a usable curve to drag.
  assert.equal(suggestArch(field([60, 60, 10], [1, 1, 1], () => 0), 5, 1000).length, 7);
});
