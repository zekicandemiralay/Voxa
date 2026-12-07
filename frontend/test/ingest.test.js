import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { zipSync, strToU8 } from 'fflate';
import './helpers/codecs.js';
import { ctSlice } from './helpers/dicom.js';
import { ingest, isViewable, summarize } from '../src/core/ingest.js';
import { archiveType, classify } from '../src/core/classify.js';
import { emptyState, liveAnnotations, mergeState } from '../src/lib/merge.js';

const fixture = (name) => new Blob([readFileSync(new URL(`./fixtures/${name}`, import.meta.url))]);
const kinds = (entries) => entries.reduce((acc, e) => ({ ...acc, [e.kind]: (acc[e.kind] || 0) + 1 }), {});

test('recognises files by content, not only by name', () => {
  const dicom = ctSlice({ index: 0 }).subarray(0, 512);
  assert.equal(classify('CT/IM000001', dicom), 'dicom');
  assert.equal(classify('x.bin', dicom), 'dicom');
  assert.equal(classify('a.stl', new Uint8Array(84)), 'stl');
  assert.equal(classify('a.PDF', strToU8('%PDF-1.4')), 'pdf');
  assert.equal(classify('photo.jpg', new Uint8Array([0xff, 0xd8, 0xff])), 'image');
  assert.equal(classify('notes.txt', strToU8('hello')), 'other');
  assert.equal(archiveType(strToU8('Rar!\x1a\x07\x01\x00'), 'x'), 'rar');
  assert.equal(archiveType(new Uint8Array([0x50, 0x4b, 3, 4]), 'x'), 'zip');
});

async function checkCase(result) {
  assert.deepEqual(result.problems, []);
  assert.deepEqual(kinds(result.entries), { dicom: 6, stl: 1, pdf: 1, info: 1 });
  assert.ok(isViewable(result.entries));
  assert.ok(result.entries.some((e) => e.path === 'Örnek Vaka/CT/IMG0001.dcm'), result.entries.map((e) => e.path).join());
  const summary = await summarize(result.entries, 'case.rar');
  assert.equal(summary.series.length, 1);
  assert.equal(summary.series[0].kind, 'volume');
  assert.equal(summary.series[0].count, 6);
  assert.equal(summary.meshes[0].triangles, 4);
  assert.equal(summary.documents.length, 1);
  // The DICOM header names the patient.
  assert.equal(summary.title, 'HASTA ORNEK');
}

test('opens a RAR with folders, Turkish names and junk files', async () => {
  await checkCase(await ingest([{ path: 'case.rar', blob: fixture('case.rar') }]));
});

test('asks for the password of a protected RAR', async () => {
  await assert.rejects(ingest([{ path: 'locked.rar', blob: fixture('locked.rar') }]), (err) => err.code === 'password');
  await assert.rejects(ingest([{ path: 'locked.rar', blob: fixture('locked.rar') }], { password: 'nope' }), (err) => err.code === 'wrong-password');
  await checkCase(await ingest([{ path: 'locked.rar', blob: fixture('locked.rar') }], { password: 'voxa' }));
});

test('reports a damaged archive', async () => {
  const whole = new Uint8Array(await fixture('case.rar').arrayBuffer());
  await assert.rejects(ingest([{ path: 'broken.rar', blob: new Blob([whole.subarray(0, 200)]) }]), (err) => err.code === 'damaged');
});

test('opens a ZIP, including an archive inside it', async () => {
  const inner = zipSync({ 'slice.dcm': ctSlice({ index: 1 }) });
  const zip = zipSync({ 'a/slice.dcm': ctSlice({ index: 0 }), 'a/more.zip': inner, '__MACOSX/a/._slice.dcm': new Uint8Array([0, 5, 22, 7]), 'a/readme.txt': strToU8('x') });
  const result = await ingest([{ path: 'x.zip', blob: new Blob([zip]) }]);
  assert.deepEqual(result.entries.map((e) => e.path).sort(), ['a/more/slice.dcm', 'a/readme.txt', 'a/slice.dcm']);
});

test('loose files: duplicates keep both, a broken DICOM is reported', async () => {
  const good = new Blob([ctSlice({ index: 0 })]);
  const bad = new Uint8Array(200);
  bad.set(strToU8('DICM'), 128);
  const result = await ingest([
    { path: 'IM1.dcm', blob: good },
    { path: 'IM1.dcm', blob: good },
    { path: 'bad.dcm', blob: new Blob([bad]) },
    { path: 'empty.dcm', blob: new Blob([]) },
  ]);
  assert.deepEqual(result.entries.map((e) => [e.path, e.kind]), [['IM1.dcm', 'dicom'], ['IM1 (2).dcm', 'dicom'], ['bad.dcm', 'other']]);
  assert.deepEqual(result.problems, [{ path: 'bad.dcm', code: 'bad-dicom' }]);
});

test('without a name in the scan, the patient comes from the scanner software file', async () => {
  const json = new Blob([`﻿${JSON.stringify({ patientInfo: { Name: 'ÖRNEK^AYŞE' } })}`]);
  const result = await ingest([{ path: 'folder/info.json', blob: json }]);
  assert.equal((await summarize(result.entries, '')).title, 'AYŞE ÖRNEK');
  assert.equal(isViewable(result.entries), false);
});

test('merging keeps the newest edit of each thing', () => {
  const a = { annotations: [{ id: '1', u: 10, kind: 'distance' }, { id: '2', u: 50, kind: 'angle' }], transforms: { 'a.stl': { matrix: [1], u: 5 } }, arch: { points: [1], u: 7 } };
  const b = { annotations: [{ id: '1', u: 20, del: true }, { id: '2', u: 40, kind: 'old' }, { id: '3', u: 1, kind: 'roi' }], transforms: { 'a.stl': { matrix: [2], u: 9 } }, arch: { points: [2], u: 3 } };
  const merged = mergeState(a, b);
  assert.deepEqual(liveAnnotations(merged).map((x) => [x.id, x.kind]), [['2', 'angle'], ['3', 'roi']]);
  assert.deepEqual(merged.transforms['a.stl'].matrix, [2]);
  assert.deepEqual(merged.arch.points, [1]);
  assert.deepEqual(mergeState(merged, b), merged);
  assert.deepEqual(mergeState(b, a), merged);
  assert.deepEqual(mergeState(null, emptyState()), emptyState());
});
