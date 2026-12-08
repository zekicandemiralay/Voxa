// An invented jaw scan with teeth of known widths, touching each other, standing
// on a gum ridge. Patient coordinates: +x = left, +y = back, +z = up, so upper
// teeth point down and lower teeth point up.

// Central incisor to second molar: width along the arch, and across it.
export const WIDTHS = {
  upper: [8.6, 6.6, 7.6, 7.1, 6.9, 10.2, 9.2],
  lower: [5.4, 6.0, 7.0, 7.1, 7.2, 10.8, 10.2],
};
const DEPTHS = [6.5, 6, 7.5, 8.5, 8.5, 10, 10];
const HEIGHT = 7;
const ARCH = (x) => -20 + 0.058 * x * x;

/**
 * `bridges`: pairs of neighbouring teeth joined by a thin strip with no groove in it, as
 * tartar or a scanner's smoothing leaves on real scans.
 * `rotated`: { [fdi]: degrees } teeth turned about their own upright axis.
 * `flaps`: { [fdi]: mm } a thin ragged tongue sticking out of the tooth along the arch, away
 * from the middle line: what a scanner invents where it cannot see between teeth.
 * `debris`: numbers of teeth with a small loose scrap floating above them.
 * `bands`: numbers of teeth with a strip of gum running along their cheek side, well below
 * the biting surface and under the bulge of the crown, as a scanned cheek fold can lie.
 * @returns {{ positions: Float32Array, widths: {[fdi]: number}, centers: {[fdi]: number[]} }}
 */
export function makeJaw({ jaw = 'upper', spacing = 0.25, missing = [], scale = 1, bridges = [], rotated = {}, flaps = {}, debris = [], bands = [] } = {}) {
  // The arch as points evenly measured along it, middle line first.
  const curve = [{ x: 0, y: ARCH(0), s: 0 }];
  for (let x = 0.05; curve[curve.length - 1].s < 66; x += 0.05) {
    const last = curve[curve.length - 1];
    curve.push({ x, y: ARCH(x), s: last.s + Math.hypot(x - last.x, ARCH(x) - last.y) });
  }
  const at = (s) => curve.find((p) => p.s >= s) || curve[curve.length - 1];

  const teeth = [];
  const order = []; // the number of each of `teeth`
  const widths = {};
  const centers = {};
  for (const side of [-1, 1]) {
    // -1 is the patient's right
    const quadrant = jaw === 'upper' ? (side < 0 ? 1 : 2) : side < 0 ? 4 : 3;
    let s = 0;
    WIDTHS[jaw].forEach((nominal, n) => {
      const width = nominal * scale;
      const middle = at(s + width / 2);
      s += width;
      const fdi = quadrant * 10 + n + 1;
      if (missing.includes(fdi)) return;
      const slope = 0.116 * middle.x;
      const length = Math.hypot(1, slope);
      const turn = ((rotated[fdi] || 0) * Math.PI) / 180;
      const [ax, ay] = [side / length, slope / length];
      const tooth = {
        x: side * middle.x,
        y: middle.y,
        tx: ax * Math.cos(turn) - ay * Math.sin(turn),
        ty: ax * Math.sin(turn) + ay * Math.cos(turn),
        a: width / 2 + 0.03,
        b: DEPTHS[n] / 2,
        height: HEIGHT - (n % 3) * 0.4,
      };
      teeth.push(tooth);
      order.push(fdi);
      widths[fdi] = width;
      centers[fdi] = [tooth.x, tooth.y, (jaw === 'upper' ? -1 : 1) * tooth.height];
    });
  }

  const coarse = curve.filter((_, i) => i % 10 === 0);
  const fromArch = (x, y) => {
    let best = Infinity;
    for (const p of coarse) best = Math.min(best, (Math.abs(x) - p.x) ** 2 + (y - p.y) ** 2);
    return Math.sqrt(best);
  };

  const [x0, y0] = [-40, -30];
  const nx = Math.round(80 / spacing) + 1;
  const ny = Math.round(72 / spacing) + 1;
  const height = new Float32Array(nx * ny).fill(NaN);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const x = x0 + i * spacing;
      const y = y0 + j * spacing;
      const away = fromArch(x, y);
      if (away > 9) continue;
      let h = -0.6 * Math.max(0, away - 4); // the gum falls away from the ridge
      for (const t of teeth) {
        const u = (x - t.x) * t.tx + (y - t.y) * t.ty;
        const v = (x - t.x) * -t.ty + (y - t.y) * t.tx;
        const inside = 1 - (u / t.a) ** 4 - (v / t.b) ** 4;
        if (inside > 0) h = Math.max(h, t.height * inside ** 0.35);
      }
      height[j * nx + i] = h;
    }
  }

  for (const pair of bridges) {
    const [a, b] = pair.map((fdi) => centers[fdi]);
    const top = Math.min(Math.abs(a[2]), Math.abs(b[2])) * 0.75;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const [tx, ty] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const dx = x0 + i * spacing - a[0];
        const dy = y0 + j * spacing - a[1];
        const along = dx * tx + dy * ty;
        if (along > 0 && along < length && Math.abs(dx * -ty + dy * tx) <= 0.26) height[j * nx + i] = Math.max(height[j * nx + i], top);
      }
    }
  }

  for (const [fdi, reach] of Object.entries(flaps)) {
    const t = teeth[order.indexOf(Number(fdi))];
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const dx = x0 + i * spacing - t.x;
        const dy = y0 + j * spacing - t.y;
        const along = dx * t.tx + dy * t.ty;
        const aside = dx * -t.ty + dy * t.tx;
        if (along > t.a - 1 && along < t.a + reach && Math.abs(aside - 0.8) <= 0.2) height[j * nx + i] = Math.max(height[j * nx + i], t.height * 0.7);
      }
    }
  }

  // A scanner rounds off the bottom of a narrow gap.
  for (let pass = 0; pass < 2; pass++) {
    const before = height.slice();
    for (let j = 1; j + 1 < ny; j++) {
      for (let i = 1; i + 1 < nx; i++) {
        const p = j * nx + i;
        const around = (before[p - 1] + before[p + 1] + before[p - nx] + before[p + nx]) / 4;
        if (!Number.isNaN(around)) height[p] = (before[p] + around) / 2;
      }
    }
  }

  const out = [];
  const up = jaw === 'upper' ? -1 : 1;
  const corner = (i, j) => [x0 + i * spacing, y0 + j * spacing, up * height[j * nx + i]];
  const triangle = (a, b, c) => (up > 0 ? out.push(...a, ...b, ...c) : out.push(...a, ...c, ...b));
  for (let j = 0; j + 1 < ny; j++) {
    for (let i = 0; i + 1 < nx; i++) {
      if ([height[j * nx + i], height[j * nx + i + 1], height[(j + 1) * nx + i], height[(j + 1) * nx + i + 1]].some(Number.isNaN)) continue;
      triangle(corner(i, j), corner(i + 1, j), corner(i + 1, j + 1));
      triangle(corner(i, j), corner(i + 1, j + 1), corner(i, j + 1));
    }
  }
  for (const fdi of debris) {
    // a small pyramid hanging in the air above the tooth's edge
    const [x, y, z] = centers[fdi];
    const base = [x + 2.5, y, z + up * 2.5];
    const points = [base, [base[0] + 1.8, base[1], base[2]], [base[0], base[1] + 1.8, base[2]], [base[0] + 0.4, base[1] + 0.4, base[2] + up * 1.5]];
    for (const [i, j, k] of [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]]) out.push(...points[i], ...points[j], ...points[k]);
  }
  const strips = []; // where each band's corners start and end among all corners
  for (const fdi of bands) {
    const t = teeth[order.indexOf(fdi)];
    const outward = (t.x * -t.ty + (t.y - 0) * t.tx > 0 ? 1 : -1) * (t.b - 1.2);
    // along the tooth (u) and up its side (w), leaning a little outwards towards the bottom
    const point = (u, w) => {
      const v = outward + Math.sign(outward) * (1 - w / 3.5);
      return [t.x + u * t.tx - v * t.ty, t.y + u * t.ty + v * t.tx, up * (w - 2.5)];
    };
    const from = out.length / 3;
    const [columns, rows] = [48, 14];
    for (let i = 0; i < columns; i++) {
      for (let j = 0; j < rows; j++) {
        const [u0, u1] = [-6 + (12 * i) / columns, -6 + (12 * (i + 1)) / columns];
        const [w0, w1] = [(3.5 * j) / rows, (3.5 * (j + 1)) / rows];
        out.push(...point(u0, w0), ...point(u1, w0), ...point(u1, w1));
        out.push(...point(u0, w0), ...point(u1, w1), ...point(u0, w1));
      }
    }
    strips.push([from, out.length / 3]);
  }
  return { positions: Float32Array.from(out), widths, centers, strips };
}
