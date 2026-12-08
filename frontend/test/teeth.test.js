// Finding teeth on a scan, and the Bolton analysis. All data is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { colorByTooth, findToothRegions, guessJaw, jawFiles, toothWidth, unusualWidth } from '../src/core/teeth.js';
import { ARCH_ORDER, CHART_ORDER, GROUPS, automaticEnds, bolton, boltonCsv, sameEnds, shiftNumbers, stepTooth } from '../src/core/bolton.js';
import { makeJaw } from './helpers/jaw.js';

const numbers = (object) => Object.keys(object).map(Number).sort((a, b) => a - b);

function compare(found, jaw) {
  assert.deepEqual(numbers(found.teeth), numbers(jaw.widths));
  const errors = numbers(jaw.widths).map((fdi) => toothWidth(found.teeth[fdi], found.up) - jaw.widths[fdi]);
  const worst = Math.max(...errors.map(Math.abs));
  const mean = errors.reduce((a, b) => a + Math.abs(b), 0) / errors.length;
  assert.ok(worst < 0.6 && mean < 0.3, `widths off by up to ${worst.toFixed(2)} mm (mean ${mean.toFixed(2)})`);
  // What the analysis is for: the ratio of one jaw's widths to the other's must not lean.
  const sum = (widths) => widths.reduce((a, b) => a + b, 0);
  const front = numbers(jaw.widths).filter((fdi) => fdi % 10 <= 3);
  const lean = sum(front.map((fdi) => toothWidth(found.teeth[fdi], found.up))) / sum(front.map((fdi) => jaw.widths[fdi]));
  assert.ok(Math.abs(lean - 1) < 0.025, `front teeth measure ${((lean - 1) * 100).toFixed(1)} % off together`);
}

for (const name of ['upper', 'lower']) {
  test(`${name} jaw: every tooth is found, numbered and measured`, () => {
    const jaw = makeJaw({ jaw: name });
    const found = findToothRegions(jaw.positions, { jaw: name });
    assert.ok(found.up[2] * (name === 'upper' ? -1 : 1) > 0.97, `biting side ${found.up}`);
    compare(found, jaw);
  });
}

test('the way the scan lies makes no difference', () => {
  const jaw = makeJaw({ jaw: 'lower' });
  // a quarter turn about x, then about z, and moved away
  const turned = new Float32Array(jaw.positions.length);
  for (let i = 0; i < turned.length; i += 3) {
    const [x, y, z] = jaw.positions.subarray(i, i + 3);
    turned.set([z + 40, x - 3, y + 12], i);
  }
  const found = findToothRegions(turned, { jaw: 'lower' });
  compare(found, jaw);
  // Not merely close to the truth both ways: the same numbers.
  const level = findToothRegions(jaw.positions, { jaw: 'lower' });
  for (const fdi of numbers(jaw.widths)) {
    const apart = toothWidth(found.teeth[fdi], found.up) - toothWidth(level.teeth[fdi], level.up);
    assert.ok(Math.abs(apart) < 0.05, `${fdi} changes by ${apart.toFixed(2)} mm when the scan is turned`);
  }
});

test('teeth joined by a thin bridge are still told apart', () => {
  const jaw = makeJaw({ jaw: 'lower', bridges: [[41, 31], [44, 45], [35, 36]] });
  const found = findToothRegions(jaw.positions, { jaw: 'lower' });
  assert.deepEqual(numbers(found.teeth), numbers(jaw.widths));
  for (const fdi of numbers(jaw.widths)) {
    const off = toothWidth(found.teeth[fdi], found.up) - jaw.widths[fdi];
    assert.ok(Math.abs(off) < 0.9, `${fdi} is off by ${off.toFixed(2)} mm`);
  }
});

/** How far each tooth's measured width is from the truth. */
function errors(options) {
  const jaw = makeJaw(options);
  const found = findToothRegions(jaw.positions, { jaw: options.jaw });
  assert.deepEqual(numbers(found.teeth), numbers(jaw.widths));
  return Object.fromEntries(numbers(jaw.widths).map((fdi) => [fdi, toothWidth(found.teeth[fdi], found.up) - jaw.widths[fdi]]));
}

function within(off, teeth, limit) {
  for (const fdi of teeth) assert.ok(Math.abs(off[fdi]) < limit, `${fdi} is off by ${off[fdi].toFixed(2)} mm`);
}

test('a turned tooth is measured along itself, not along the arch', () => {
  // Measured along the arch these read up to 1.3 mm too wide.
  within(errors({ jaw: 'upper', rotated: { 11: 25, 22: -20, 14: 30, 26: 15 } }), [11, 22, 14, 26], 0.8);
  within(errors({ jaw: 'upper', rotated: { 17: 25, 27: -25 } }), [17, 27], 0.5);
  within(errors({ jaw: 'lower', rotated: { 37: -25, 47: 25 } }), [37, 47], 0.5);
});

test('ragged material sticking out of a tooth is not measured', () => {
  // Each of these tongues reaches 1.2 mm beyond its tooth, into the gap behind it.
  within(errors({ jaw: 'upper', flaps: { 13: 1.2, 15: 1.2 }, missing: [14, 16] }), [13, 15], 0.35);
  within(errors({ jaw: 'lower', flaps: { 33: 1.2, 45: 1.2 }, missing: [34, 46] }), [33, 45], 0.35);
});

test('loose scraps floating above the teeth change nothing', () => {
  const plain = makeJaw({ jaw: 'upper' });
  const littered = makeJaw({ jaw: 'upper', debris: [14, 16] });
  assert.ok(littered.positions.length > plain.positions.length);
  const [a, b] = [plain, littered].map((jaw) => findToothRegions(jaw.positions, { jaw: 'upper' }));
  assert.deepEqual(b.teeth, a.teeth);
  assert.equal(b.region.length, littered.positions.length / 3, 'every corner still has its colour');
  assert.ok(b.region.subarray(plain.positions.length / 3).every((n) => n === 0), 'and the scraps none');
});

test('a strip of gum under the side of a crown is not taken for a tooth', () => {
  for (const [name, molar] of [
    ['upper', 26],
    ['lower', 36],
  ]) {
    const jaw = makeJaw({ jaw: name, bands: [molar] });
    const found = findToothRegions(jaw.positions, { jaw: name });
    assert.deepEqual(Object.keys(found.teeth).map(Number).sort((a, b) => a - b), Object.keys(jaw.widths).map(Number).sort((a, b) => a - b));
    const [from, to] = jaw.strips[0];
    assert.ok(found.region.subarray(from, to).every((piece) => piece === 0), 'the strip is coloured as a tooth');
    // The teeth keep their numbers and widths.
    for (const fdi of Object.keys(jaw.widths)) {
      assert.ok(Math.abs(toothWidth(found.teeth[fdi], found.up) - jaw.widths[fdi]) < 0.5, `${fdi}`);
    }
  }
});

test('a missing tooth leaves its number free', () => {
  const jaw = makeJaw({ jaw: 'upper', missing: [14, 26] });
  const found = findToothRegions(jaw.positions, { jaw: 'upper' });
  assert.deepEqual(numbers(found.teeth), numbers(jaw.widths));
});

test('colours follow the tooth numbers, and follow corrected points', () => {
  const jaw = makeJaw({ jaw: 'upper' });
  const found = findToothRegions(jaw.positions, { jaw: 'upper' });
  const colored = colorByTooth(jaw.positions, found, found.teeth);
  // the corner nearest to each tooth's tip has that tooth's number
  for (const fdi of numbers(jaw.widths)) {
    const tip = jaw.centers[fdi];
    let best = 0;
    let nearest = Infinity;
    for (let c = 0; c < colored.length; c++) {
      const d = Math.hypot(jaw.positions[c * 3] - tip[0], jaw.positions[c * 3 + 1] - tip[1], jaw.positions[c * 3 + 2] - tip[2]);
      if (d < nearest) {
        nearest = d;
        best = c;
      }
    }
    assert.equal(colored[best], fdi);
  }
  assert.ok(colored.filter((n) => n === 0).length > colored.length * 0.2, 'the gum has no tooth number');

  // Renumbering by hand: the same place, another name.
  const moved = { ...found.teeth, 18: found.teeth[17] };
  delete moved[17];
  const again = colorByTooth(jaw.positions, found, moved);
  assert.ok(again.includes(18));
  assert.ok(!again.includes(17));
});

test('jaw names are read from file names', () => {
  for (const name of ['ust-cene.stl', 'Case/upper.stl', 'x_maxillary.STL', 'MaxillaScan.stl', 'üst çene.stl']) assert.equal(guessJaw(name), 'upper', name);
  for (const name of ['alt-cene.stl', 'LowerJaw.stl', 'patient mandible.stl', 'alt çene.stl']) assert.equal(guessJaw(name), 'lower', name);
  for (const name of ['scan.stl', 'model-1.stl', 'upper-and-lower.stl', 'salt.stl']) assert.equal(guessJaw(name), null, name);
});

test('Bolton ratios and the excess in millimetres', () => {
  assert.equal(GROUPS.anterior.upper.length, 6);
  assert.equal(GROUPS.overall.lower.length, 12);
  assert.deepEqual(ARCH_ORDER.upper.slice(7, 9), [11, 21]);
  const widths = {};
  for (const fdi of [...GROUPS.overall.upper, ...GROUPS.overall.lower]) widths[fdi] = fdi < 30 ? 8 : 7.6;
  const result = bolton(widths);
  assert.ok(Math.abs(result.overall.ratio - 95) < 1e-9);
  assert.equal(result.overall.excess.jaw, 'lower');
  assert.ok(Math.abs(result.overall.excess.mm - (91.2 - 96 * 0.913)) < 1e-9);
  assert.ok(Math.abs(result.anterior.ratio - 95) < 1e-9);

  delete widths[36];
  const partial = bolton(widths);
  assert.deepEqual(partial.overall.missing, [36]);
  assert.equal(partial.overall.ratio, null);
  assert.ok(partial.anterior.ratio, 'the front teeth are still complete');

  // Upper teeth too wide for the lower ones.
  for (const fdi of GROUPS.anterior.lower) widths[fdi] = 5;
  const narrow = bolton(widths).anterior;
  assert.equal(narrow.excess.jaw, 'upper');
  assert.ok(Math.abs(narrow.excess.mm - (48 - 30 / 0.772)) < 1e-9);
});

test('which file is which jaw', () => {
  assert.deepEqual(jawFiles(['a/alt-cene.stl', 'a/ust-cene.stl']), { upper: 'a/ust-cene.stl', lower: 'a/alt-cene.stl' });
  assert.deepEqual(jawFiles(['one.stl', 'two.stl', 'three.stl']), { upper: 'one.stl', lower: 'two.stl' });
  assert.deepEqual(jawFiles(['bite.stl', 'scan.stl']), { upper: 'scan.stl', lower: null });
  assert.deepEqual(jawFiles(['scan.stl', 'lower.stl']), { upper: 'scan.stl', lower: 'lower.stl' });
  // what was chosen by hand beats the names
  assert.deepEqual(jawFiles(['upper.stl', 'x.stl'], { 'upper.stl': { jaw: 'none' }, 'x.stl': { jaw: 'upper' } }), { upper: 'x.stl', lower: null });
});

test('renumbering a tooth and everything behind it', () => {
  const teeth = { 11: 'a', 12: 'b', 13: 'c', 14: 'd', 21: 'e' };
  assert.deepEqual(shiftNumbers(teeth, 13, 1), { 11: 'a', 12: 'b', 14: 'c', 15: 'd', 21: 'e' });
  assert.deepEqual(shiftNumbers({ 11: 'a', 13: 'b' }, 13, -1), { 11: 'a', 12: 'b' });
  assert.equal(shiftNumbers(teeth, 13, -1), null, 'would run into the tooth before');
  assert.equal(shiftNumbers({ 18: 'a' }, 18, 1), null, 'there is no ninth tooth');
  assert.equal(shiftNumbers({ 11: 'a' }, 11, -1), null);
  assert.equal(shiftNumbers(teeth, 31, 1), null);
});

test('stepping through the teeth in the order a mouth is charted', () => {
  assert.equal(CHART_ORDER.length, 32);
  assert.deepEqual([CHART_ORDER[0], CHART_ORDER[15], CHART_ORDER[16], CHART_ORDER[31]], [18, 28, 38, 48]);
  const marked = (fdi) => [17, 11, 21, 37, 47].includes(fdi);
  assert.equal(stepTooth(marked, null, 1), 17, 'the first');
  assert.equal(stepTooth(marked, null, -1), 47, 'the last');
  assert.equal(stepTooth(marked, 11, 1), 21);
  assert.equal(stepTooth(marked, 21, 1), 37, 'on to the lower jaw');
  assert.equal(stepTooth(marked, 47, 1), 17, 'and round');
  assert.equal(stepTooth(marked, 17, -1), 47);
  assert.equal(stepTooth(marked, 22, 1), 37, 'from a tooth that is not marked');
  assert.equal(stepTooth(() => false, 11, 1), null);
});

test("the program's own ends are found again, whatever the tooth is numbered now", () => {
  const proposals = { 11: [[0, 0, 0], [8, 0, 0]], 12: [[9, 0, 0], [15, 0, 0]] };
  assert.equal(automaticEnds([[0.5, 0, 0], [9.5, 0, 0]], proposals), proposals[11], 'dragged a little');
  assert.equal(automaticEnds(proposals[12], proposals), proposals[12]);
  assert.equal(automaticEnds([[30, 0, 0], [36, 0, 0]], proposals), null, 'placed where nothing was found');
  assert.ok(sameEnds(proposals[11], [[0, 0, 0.001], [8, 0, 0]]));
  assert.ok(!sameEnds(proposals[11], [[0, 0, 0], [8.1, 0, 0]]));
  assert.ok(!sameEnds(proposals[11], undefined));
});

test('the table for a spreadsheet', () => {
  const widths = {};
  for (const fdi of [...GROUPS.overall.upper, ...GROUPS.overall.lower]) widths[fdi] = fdi < 30 ? 8 : 7.6;
  const automatic = { ...widths, 11: 8.4 };
  delete automatic[12];
  const keys = ['tooth', 'width', 'automatic', 'changed', 'yes', 'ratio', 'value', 'reference', 'excess', 'excessJaw', 'anterior', 'overall', 'upper', 'lower', 'note'];
  const text = Object.fromEntries(keys.map((key) => [key, key]));
  const turkish = boltonCsv({ widths, automatic, text: { ...text, note: 'a; "b"' }, decimal: ',' });
  assert.ok(turkish.startsWith('\uFEFFtooth;width;automatic;changed\r\n'));
  const lines = turkish.split('\r\n');
  assert.equal(lines[1], '16;8,00;8,00;', 'in charting order, from the right');
  assert.ok(lines.includes('11;8,00;8,40;yes'), 'a changed tooth');
  assert.ok(lines.includes('12;8,00;;yes'), 'a tooth placed by hand');
  assert.ok(lines.includes('anterior;95,0;77,2 ± 1,65;8,5;lower'));
  assert.ok(lines.includes('"a; ""b"""'));
  const english = boltonCsv({ widths: { 11: 8.5 }, automatic: { 11: 8.5 }, text });
  assert.ok(english.includes('\r\n11,8.50,8.50,\r\n'));
  assert.ok(english.includes('\r\noverall,,91.3 ± 1.91,,\r\n'), 'no ratio while teeth are missing');
});

test('a width far from usual is flagged', () => {
  assert.equal(unusualWidth(11, 8.6), false);
  assert.equal(unusualWidth(16, 11.9), false);
  assert.equal(unusualWidth(41, 5.4), false);
  assert.equal(unusualWidth(11, 25.9), true, 'two or three teeth taken for one');
  assert.equal(unusualWidth(16, 6), true);
});
