// Bolton's tooth size analysis: do the lower teeth fit the size of the upper ones?
//
//   anterior ratio = widths of lower canine..canine / upper canine..canine × 100
//   overall ratio  = widths of lower first molar..first molar / upper ones × 100
//
// Reference values: Bolton WA, Angle Orthodontist 1958.

const row = (from, to, quadrants) => quadrants.flatMap((q) => Array.from({ length: to - from + 1 }, (_, i) => q * 10 + from + i));

export const GROUPS = {
  anterior: { upper: row(1, 3, [1, 2]), lower: row(1, 3, [3, 4]), mean: 77.2, sd: 1.65 },
  overall: { upper: row(1, 6, [1, 2]), lower: row(1, 6, [3, 4]), mean: 91.3, sd: 1.91 },
};

/** The teeth of a jaw in the order they are listed: patient's right to left. */
export const ARCH_ORDER = {
  upper: [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28],
  lower: [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38],
};

/**
 * @param widths { [fdi]: mm } of both jaws together
 * @returns {{anterior, overall}} each { missing: fdi[], upper, lower, ratio, excess: {jaw, mm} | null }
 *          (the sums and ratio are null while teeth are missing)
 */
export function bolton(widths) {
  const out = {};
  for (const [name, group] of Object.entries(GROUPS)) {
    const missing = [...group.upper, ...group.lower].filter((fdi) => !(widths[fdi] > 0));
    if (missing.length) {
      out[name] = { missing, upper: null, lower: null, ratio: null, excess: null, mean: group.mean, sd: group.sd };
      continue;
    }
    const upper = group.upper.reduce((sum, fdi) => sum + widths[fdi], 0);
    const lower = group.lower.reduce((sum, fdi) => sum + widths[fdi], 0);
    const ratio = (lower / upper) * 100;
    // How much wider one jaw's teeth are than would match the other's.
    const excess = ratio > group.mean ? { jaw: 'lower', mm: lower - (upper * group.mean) / 100 } : { jaw: 'upper', mm: upper - (lower * 100) / group.mean };
    out[name] = { missing, upper, lower, ratio, excess, mean: group.mean, sd: group.sd };
  }
  return out;
}

/**
 * Renumbers a tooth and everything behind it on the same side by `delta`, for when
 * the automatic count slipped over a gap. Returns the new set, or null if the
 * numbers would leave 1–8 or run into a tooth that stays where it is.
 */
export function shiftNumbers(teeth, fdi, delta) {
  const quadrant = Math.floor(fdi / 10);
  const moving = Object.keys(teeth)
    .map(Number)
    .filter((n) => Math.floor(n / 10) === quadrant && n >= fdi);
  if (!moving.length) return null;
  const out = { ...teeth };
  for (const n of moving) delete out[n];
  for (const n of moving) {
    const next = n + delta;
    if (Math.floor(next / 10) !== quadrant || next % 10 < 1 || next % 10 > 8 || out[next]) return null;
    out[next] = teeth[n];
  }
  return out;
}
