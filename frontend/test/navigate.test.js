// Moving about in the 3D view: the picture follows the pointer exactly, zooming keeps
// what is under the pointer in place. Checked against a real orthographic camera.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { ZOOM_RANGE, dragBy, pinchOf, wheelFactor, zoomAbout, zoomKey } from '../src/core/navigate.js';

/** An orthographic camera as the 3D view sets one up, looking at the origin from above-left. */
function camera({ width = 300, height = 200, zoom = 1 } = {}) {
  const cam = new THREE.OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, 0.1, 10000);
  cam.zoom = zoom;
  cam.position.set(-300, -400, 500);
  cam.up.set(0, 0, 1);
  cam.lookAt(0, 0, 0);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld();
  return cam;
}

const SCREEN = [800, 600];
const view = (cam) => [cam.right - cam.left, cam.top - cam.bottom];
/** Where a point shows on a screen of SCREEN pixels. */
function onScreen(cam, point) {
  const p = new THREE.Vector3(...point).project(cam);
  return [((p.x + 1) / 2) * SCREEN[0], ((1 - p.y) / 2) * SCREEN[1]];
}
/** The point of the plane through the origin that a screen position shows. */
function under(cam, [x, y]) {
  const ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2((x / SCREEN[0]) * 2 - 1, 1 - (y / SCREEN[1]) * 2), cam);
  return ray.ray.origin.clone();
}
function move(cam, right, up) {
  cam.updateMatrixWorld();
  const along = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0).multiplyScalar(right);
  along.addScaledVector(new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1), up);
  cam.position.add(along);
  cam.updateMatrixWorld();
}

test('dragging moves a point on the screen by exactly the pixels dragged', () => {
  for (const zoom of [0.5, 1, 7]) {
    const cam = camera({ zoom });
    const point = [20, -15, 30];
    const before = onScreen(cam, point);
    const { right, up } = dragBy({ dx: 120, dy: -45, zoom, view: view(cam), size: SCREEN });
    move(cam, right, up);
    const after = onScreen(cam, point);
    assert.ok(Math.abs(after[0] - before[0] - 120) < 1e-6, `x moved ${after[0] - before[0]} at zoom ${zoom}`);
    assert.ok(Math.abs(after[1] - before[1] + 45) < 1e-6, `y moved ${after[1] - before[1]} at zoom ${zoom}`);
  }
});

test('dragging goes as far on a wide screen as on a tall one', () => {
  // The old controls scaled both directions by the width of the screen.
  const cam = camera({ width: 100, height: 100 });
  const tall = dragBy({ dx: 10, dy: 10, zoom: 1, view: view(cam), size: [400, 800] });
  assert.ok(Math.abs(tall.right) * 400 - Math.abs(tall.up) * 800 < 1e-9);
  assert.ok(Math.abs(Math.abs(tall.right) - 10 * (100 / 400)) < 1e-9);
  assert.ok(Math.abs(Math.abs(tall.up) - 10 * (100 / 800)) < 1e-9);
});

test('zooming keeps the point under the pointer where it is', () => {
  for (const [factor, at] of [[1.17, [600, 150]], [1 / 1.17, [100, 500]], [3, [799, 1]], [0.4, [400, 300]]]) {
    const cam = camera({ zoom: 2 });
    const shownAt = under(cam, at);
    const next = zoomAbout({ zoom: cam.zoom, factor, view: view(cam), at: [(at[0] / SCREEN[0]) * 2 - 1, 1 - (at[1] / SCREEN[1]) * 2] });
    cam.zoom = next.zoom;
    cam.updateProjectionMatrix();
    move(cam, next.right, next.up);
    const [x, y] = onScreen(cam, shownAt.toArray());
    // `under` finds a point on the camera's own plane, which is the same plane after the move.
    const now = under(cam, at);
    const shift = now.distanceTo(shownAt);
    assert.ok(shift < 1e-6, `zoom ${factor} about ${at}: the point moved ${shift} (now at ${x.toFixed(2)}, ${y.toFixed(2)})`);
    assert.ok(Math.abs(next.zoom - 2 * factor) < 1e-9);
  }
});

test('zooming about the middle only changes the zoom', () => {
  const cam = camera();
  const next = zoomAbout({ zoom: 1, factor: 2, view: view(cam), at: [0, 0] });
  assert.ok(Math.abs(next.right) < 1e-12 && Math.abs(next.up) < 1e-12);
  assert.equal(next.zoom, 2);
});

test('zooming stops at the ends of the range and does not move the picture there', () => {
  const cam = camera();
  const [low, high] = ZOOM_RANGE;
  const closest = zoomAbout({ zoom: high, factor: 2, view: view(cam), at: [0.7, -0.3] });
  assert.equal(closest.zoom, high);
  assert.ok(Math.abs(closest.right) < 1e-12 && Math.abs(closest.up) < 1e-12);
  assert.equal(zoomAbout({ zoom: low, factor: 0.5, view: view(cam), at: [1, 1] }).zoom, low);
  // A last step that goes over the end is cut short, and the point still stays.
  const cut = zoomAbout({ zoom: high / 1.1, factor: 2, view: view(cam), at: [0.5, 0.5] });
  assert.ok(Math.abs(cut.zoom - high) < 1e-9);
});

test('a wheel notch zooms by a good step, and the other way back undoes it', () => {
  const notch = wheelFactor({ deltaY: -100 });
  assert.ok(notch > 1.12 && notch < 1.25, `one notch gives ${notch}`);
  assert.ok(Math.abs(wheelFactor({ deltaY: 100 }) * notch - 1) < 1e-12);
  // In lines (Firefox) a notch is about the same as in pixels.
  const lines = wheelFactor({ deltaY: -3, deltaMode: 1 });
  assert.ok(lines > 1.1 && lines < 1.3, `three lines give ${lines}`);
  // A burst of small trackpad steps adds up like one notch of the same total.
  let total = 1;
  for (let n = 0; n < 10; n++) total *= wheelFactor({ deltaY: -10 });
  assert.ok(Math.abs(total - wheelFactor({ deltaY: -100 })) < 1e-9);
});

test('a trackpad pinch (small steps with Ctrl) counts for more than a wheel with Ctrl held', () => {
  const pinch = wheelFactor({ deltaY: -5, ctrlKey: true });
  assert.ok(pinch > 1.04, `a pinch step gives ${pinch}`);
  assert.equal(wheelFactor({ deltaY: -100, ctrlKey: true }), wheelFactor({ deltaY: -100 }));
});

test('one wild wheel event cannot throw the view away', () => {
  assert.ok(wheelFactor({ deltaY: -100000 }) < 1.5);
  assert.ok(wheelFactor({ deltaY: 100000 }) > 0.65);
});

test('two fingers: the picture follows their middle and grows with the distance', () => {
  const still = pinchOf([[100, 100], [200, 100]], [[100, 100], [200, 100]]);
  assert.deepEqual([still.factor, still.dx, still.dy], [1, 0, 0]);
  const apart = pinchOf([[100, 100], [200, 100]], [[50, 100], [250, 100]]);
  assert.equal(apart.factor, 2);
  assert.deepEqual([apart.dx, apart.dy], [0, 0]);
  assert.deepEqual(apart.middle, [150, 100]);
  const slide = pinchOf([[100, 100], [200, 100]], [[130, 80], [230, 80]]);
  assert.equal(slide.factor, 1);
  assert.deepEqual([slide.dx, slide.dy], [30, -20]);
  assert.deepEqual(slide.middle, [180, 80]);
  // Two fingers on the same spot do not divide by zero.
  assert.equal(pinchOf([[5, 5], [5, 5]], [[0, 0], [40, 0]]).factor, 1);
});

test('two fingers keep the point between them under them', () => {
  const cam = camera({ zoom: 1.5 });
  const before = [[300, 250], [500, 330]];
  const after = [[260, 280], [560, 340]];
  const held = under(cam, [(before[0][0] + before[1][0]) / 2, (before[0][1] + before[1][1]) / 2]);
  const { factor, dx, dy, middle } = pinchOf(before, after);
  let step = dragBy({ dx, dy, zoom: cam.zoom, view: view(cam), size: SCREEN });
  move(cam, step.right, step.up);
  const next = zoomAbout({ zoom: cam.zoom, factor, view: view(cam), at: [(middle[0] / SCREEN[0]) * 2 - 1, 1 - (middle[1] / SCREEN[1]) * 2] });
  cam.zoom = next.zoom;
  cam.updateProjectionMatrix();
  move(cam, next.right, next.up);
  const now = under(cam, middle);
  assert.ok(now.distanceTo(held) < 1e-6, `the point between the fingers moved ${now.distanceTo(held)}`);
});

test('the zoom keys', () => {
  assert.ok(zoomKey('+') > 1 && zoomKey('=') > 1);
  assert.ok(zoomKey('-') < 1 && zoomKey('_') < 1);
  assert.ok(Math.abs(zoomKey('+') * zoomKey('-') - 1) < 1e-12);
  assert.equal(zoomKey('a'), 1);
  assert.equal(zoomKey('ArrowUp'), 1);
});
