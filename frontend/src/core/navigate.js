// How the views follow the hand: drag, wheel and two fingers. Pure arithmetic, so that
// the rules are tested without a screen. The 3D view (an orthographic camera) and the
// flat views both use `wheelFactor` and `pinchOf`.

/** How far the 3D view may be zoomed (1 = the whole model fits). */
export const ZOOM_RANGE = [0.25, 100];

const clamp = (value, [low, high]) => Math.min(high, Math.max(low, value));

/**
 * How much one wheel event zooms by (> 1 closes in). A notch of a mouse wheel is about
 * 100 pixels and gives roughly 17 %; a trackpad sends many small events that add up the
 * same way. A trackpad pinch arrives as a wheel with Ctrl held and tiny steps: those
 * count more, and so does nothing else. A real wheel with Ctrl held (big steps) does not.
 */
export function wheelFactor({ deltaY, deltaMode = 0, ctrlKey = false }) {
  const pixels = deltaMode === 1 ? deltaY * 40 : deltaMode === 2 ? deltaY * 800 : deltaY;
  const step = Math.max(-240, Math.min(240, pixels));
  const pinch = ctrlKey && Math.abs(pixels) < 50;
  return Math.exp(-step * (pinch ? 0.01 : 0.0016));
}

/**
 * Dragging the picture by (dx, dy) screen pixels: how far the camera moves along its own
 * right and up directions, in the units of the scene, so that what was under the
 * pointer stays under it. `view` is the size of the picture at zoom 1 (camera right -
 * left, top - bottom) and `size` the pixels of the screen.
 */
export function dragBy({ dx, dy, zoom, view, size }) {
  return { right: (-dx * view[0]) / zoom / size[0], up: (dy * view[1]) / zoom / size[1] };
}

/**
 * Zooming by `factor` about a point of the screen, given in -1..1 with y up (the middle is
 * [0, 0]): the new zoom, and how far the camera must move (as in `dragBy`) so that the
 * point under the pointer stays where it is.
 */
export function zoomAbout({ zoom, factor, view, at, range = ZOOM_RANGE }) {
  const next = clamp(zoom * factor, range);
  const [width, height] = [view[0] / zoom, view[1] / zoom];
  const [widthAfter, heightAfter] = [view[0] / next, view[1] / next];
  return { zoom: next, right: (at[0] * (width - widthAfter)) / 2, up: (at[1] * (height - heightAfter)) / 2 };
}

/**
 * Two fingers from `before` to `after` (two [x, y] each, in the same order): the picture
 * follows the middle between them and grows with the distance. Apply the move first and
 * then the zoom about `middle` (where the fingers are now).
 */
export function pinchOf(before, after) {
  const gap = ([a, b]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const middle = ([a, b]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const [from, to] = [middle(before), middle(after)];
  const was = gap(before);
  return { factor: was > 0 ? gap(after) / was : 1, dx: to[0] - from[0], dy: to[1] - from[1], middle: to };
}

/** The keys that zoom: + and = (the same key without Shift) in, - out. */
export function zoomKey(key) {
  if (key === '+' || key === '=') return 1.25;
  if (key === '-' || key === '_') return 1 / 1.25;
  return 1;
}
