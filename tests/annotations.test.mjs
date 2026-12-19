import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { doc, getFirestore, terminate, writeBatch } from 'firebase/firestore';
import {
  annotationBytes, bounds, cleanAnnotations, handles, hitItem, mergeSlotAnnotations,
  moveItem, newAnnotation, resizeItem, serializeAnnotations, simplify, updateDrawing,
} from '../src/annotations.js';

const rect = () => ({ id: 'r', type: 'rect', color: '#b4ee2e', width: 0.004,
  x: 0.2, y: 0.3, w: 0.2, h: 0.1, fill: 0, z: 1 });
const annotation = (updatedAt, items = [rect()]) => ({ v: 1, updatedAt, items });
const rounded = values => values.map(n => +n.toFixed(5));

test('draw, move, resize and hit-test use normalized coordinates', () => {
  const a = newAnnotation('rect', 0.6, 0.7, '#b4ee2e', 0.004, 1);
  updateDrawing(a, [0.6, 0.7], 0.4, 0.5);
  assert.deepEqual(rounded(bounds(a)), [0.4, 0.5, 0.6, 0.7]);
  assert.equal(handles(a).length, 8);
  assert.equal(hitItem(a, 0.4, 0.6, 0.01, 0.01), true);
  const moved = moveItem(a, 1, -1);
  assert.deepEqual(rounded(bounds(moved)), [0.8, 0, 1, 0.2]);
  const resized = resizeItem(rect(), 'se', 0.5, 0.6);
  assert.deepEqual(bounds(resized).map(n => +n.toFixed(4)), [0.2, 0.3, 0.5, 0.6]);
  const arrow = { id: 'a', type: 'arrow', x1: 0.1, y1: 0.2, x2: 0.4, y2: 0.5 };
  assert.equal(handles(arrow).length, 2);
  assert.equal(resizeItem(arrow, 'p2', 0.8, 0.9).x2, 0.8);
});

test('freehand simplification and Firestore round trip preserve coordinates', () => {
  const points = Array.from({ length: 1000 }, (_, i) => [i / 1000, i / 1000]);
  const simplified = simplify(points, 0.001, 0.5625);
  assert.equal(simplified.length, 2);
  const pen = { id: 'p', type: 'pen', color: '#4da3ff', width: 0.004, z: 2, points: simplified };
  const wire = serializeAnnotations(annotation(123, [pen]));
  assert.deepEqual(wire.items[0].points[0], { x: 0, y: 0 });
  assert.deepEqual(cleanAnnotations(wire).items[0].points, simplified);
  assert.ok(annotationBytes([pen]) < 40000);
});

test('annotation limits and invalid data are bounded', () => {
  const many = Array.from({ length: 250 }, (_, i) => ({ ...rect(), id: String(i) }));
  assert.equal(cleanAnnotations(annotation(1, many)).items.length, 200);
  assert.equal(cleanAnnotations({ v: 9, items: many }), null);
  const large = Array.from({ length: 100 }, (_, i) => ({
    id: String(i), type: 'pen', color: '#ffffff', width: 0.004, z: i,
    points: Array.from({ length: 100 }, (_, j) => [j / 100, j / 100]),
  }));
  const cleaned = cleanAnnotations(annotation(1, large));
  assert.ok(annotationBytes(cleaned.items) <= 40000);
  assert.ok(cleaned.items.length < large.length);
});

test('same-slot edits use the newest complete annotation set', () => {
  const local = { updatedAt: 10, driveFileId: 'same', annotations: annotation(30) };
  const remote = { updatedAt: 10, driveFileId: 'same', annotations: annotation(20, []) };
  assert.equal(mergeSlotAnnotations(local, remote, true).annotations.updatedAt, 30);
  const cleared = { ...remote, annotations: annotation(40, []) };
  assert.deepEqual(mergeSlotAnnotations(local, cleared, false).annotations.items, []);
  const replacement = { updatedAt: 50, driveFileId: 'new' };
  assert.equal(mergeSlotAnnotations(local, replacement, true).driveFileId, 'new');
  assert.equal(mergeSlotAnnotations(local, replacement, true).annotations, undefined);
});

test('Firestore accepts the serialized note without a network write', async () => {
  const app = initializeApp({ projectId: 'demo-pnl-annotations', apiKey: 'demo', appId: 'demo' }, 'annotation-test');
  const db = getFirestore(app);
  try {
    const pen = { id: 'p', type: 'pen', color: '#4da3ff', width: 0.004, z: 2, points: [[0.1, 0.2], [0.3, 0.4]] };
    const data = { images: { before: { updatedAt: 1, annotations: serializeAnnotations(annotation(2, [pen])) } } };
    assert.doesNotThrow(() => writeBatch(db).set(doc(db, 'notes', 'fixture'), data));
  } finally { await terminate(db); await deleteApp(app); }
});
