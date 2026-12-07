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

/** Every tooth in the order a mouth is charted: 18 to 28 above, then 38 to 48 below. */
export const CHART_ORDER = [...ARCH_ORDER.upper, ...[...ARCH_ORDER.lower].reverse()];

/**
 * The next tooth for which `marked(fdi)` holds, going round the mouth from `fdi`
 * (without one: the first, or the last when going backwards). Null if none is marked.
 */
export function stepTooth(marked, fdi, delta) {
  let at = fdi ? CHART_ORDER.indexOf(Number(fdi)) : delta > 0 ? -1 : 0;
  for (let n = 0; n < CHART_ORDER.length; n++) {
    at = (at + delta + CHART_ORDER.length) % CHART_ORDER.length;
    if (marked(CHART_ORDER[at])) return CHART_ORDER[at];
  }
  return null;
}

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

/** Whether two pairs of ends are the same, as far as anyone can tell. */
export const sameEnds = (a, b) => !!a && !!b && a.every((p, i) => p.every((c, k) => Math.abs(c - b[i][k]) < 0.002));

const SAME_PLACE = 2.6; // mm between middles: nearer than any two teeth are

/**
 * The ends the program itself proposed for the tooth whose ends are now `ends`, whatever
 * number it gave it: the proposal lying where this one lies. Null for a tooth it did not find.
 */
export function automaticEnds(ends, proposals) {
  const middle = ([a, b]) => a.map((c, k) => (c + b[k]) / 2);
  const here = middle(ends);
  let best = null;
  let nearest = SAME_PLACE;
  for (const proposal of Object.values(proposals)) {
    const apart = Math.hypot(...middle(proposal).map((c, k) => c - here[k]));
    if (apart < nearest) {
      nearest = apart;
      best = proposal;
    }
  }
  return best;
}

/**
 * The analysis as a table for a spreadsheet: a row per marked tooth, with the program's own
 * measurement beside it, then the ratios. `widths` and `automatic` are { [fdi]: mm }.
 * `text` holds the names; `decimal` is ',' where spreadsheets expect a comma, and then
 * the columns are separated by semicolons.
 */
export function boltonCsv({ widths, automatic, text, decimal = '.' }) {
  const separator = decimal === ',' ? ';' : ',';
  const number = (value, places = 2) => (Number.isFinite(value) ? value.toFixed(places).replace('.', decimal) : '');
  const cell = (value) => {
    const s = String(value);
    return s.includes(separator) || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [[text.tooth, text.width, text.automatic, text.changed]];
  for (const fdi of CHART_ORDER) {
    if (!(widths[fdi] > 0)) continue;
    const own = automatic[fdi];
    rows.push([fdi, number(widths[fdi]), number(own), own === undefined || Math.abs(own - widths[fdi]) >= 0.005 ? text.yes : '']);
  }
  rows.push([], [text.ratio, text.value, text.reference, text.excess, text.excessJaw]);
  const result = bolton(widths);
  for (const id of Object.keys(GROUPS)) {
    const { ratio, mean, sd, excess } = result[id];
    rows.push([text[id], number(ratio, 1), `${number(mean, 1)} ± ${number(sd)}`, excess ? number(excess.mm, 1) : '', excess ? text[excess.jaw] : '']);
  }
  rows.push([], [text.note]);
  // The mark at the start tells spreadsheets the letters are UTF-8.
  return `\uFEFF${rows.map((row) => row.map(cell).join(separator)).join('\r\n')}\r\n`;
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
