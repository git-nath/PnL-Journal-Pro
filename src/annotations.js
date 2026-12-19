// All geometry is stored relative to the original image. Rendering never changes it.
export const COLORS = ['#b4ee2e', '#ff6b6b', '#34d9a0', '#ffd84d', '#ffffff', '#4da3ff'];
export const TYPES = ['rect', 'ellipse', 'line', 'arrow', 'pen', 'hl', 'text'];
const NS = 'http://www.w3.org/2000/svg';
const clamp = (n, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, n));
const round = n => Math.round(clamp(Number(n) || 0) * 100000) / 100000;
const copy = value => JSON.parse(JSON.stringify(value));
export const cloneAnnotations = copy;
// Firestore cannot store arrays directly inside arrays. Keep points as pairs in
// the editor and use maps for the same coordinates in the note document.
function wireItems(items) {
  return items.map(a => a.points ? { ...a, points: a.points.map(p => ({ x: p[0], y: p[1] })) } : { ...a });
}
export function serializeAnnotations(value) {
  const clean = cleanAnnotations(value);
  return clean ? { ...clean, items: wireItems(clean.items) } : null;
}
export const annotationBytes = items => new TextEncoder().encode(JSON.stringify({
  v: 1, updatedAt: 9999999999999, items: wireItems(items),
})).length;

function distanceToSegment(p, a, b, aspect = 1) {
  const dx = b[0] - a[0], dy = (b[1] - a[1]) * aspect;
  const px = p[0] - a[0], py = (p[1] - a[1]) * aspect;
  const t = dx || dy ? clamp((px * dx + py * dy) / (dx * dx + dy * dy)) : 0;
  return Math.hypot(px - t * dx, py - t * dy);
}

// Iterative Ramer–Douglas–Peucker keeps long strokes off the call stack.
export function simplify(points, epsilon = 0.001, aspect = 1) {
  if (points.length <= 2) return points.map(p => p.map(round));
  const keep = new Set([0, points.length - 1]), stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let max = epsilon, index = -1;
    for (let i = a + 1; i < b; i++) {
      const d = distanceToSegment(points[i], points[a], points[b], aspect);
      if (d > max) { max = d; index = i; }
    }
    if (index >= 0) { keep.add(index); stack.push([a, index], [index, b]); }
  }
  return [...keep].sort((a, b) => a - b).map(i => points[i].map(round));
}

export function cleanAnnotations(value) {
  if (!value || value.v !== 1 || !Array.isArray(value.items)) return null;
  const items = [];
  for (const a of value.items.slice(0, 200)) {
    if (!a || !TYPES.includes(a.type)) continue;
    const item = { id: String(a.id || '').slice(0, 80), type: a.type,
      color: COLORS.includes(a.color) ? a.color : COLORS[0],
      width: round(clamp(Number(a.width) || 0.004, 0.001, 0.04)),
      z: Math.max(0, Math.min(100000, Number(a.z) || 0)) };
    if (!item.id) continue;
    if (a.type === 'rect' || a.type === 'ellipse') {
      item.x = round(a.x); item.y = round(a.y);
      item.w = round(Math.min(1 - item.x, Math.max(0, Number(a.w) || 0)));
      item.h = round(Math.min(1 - item.y, Math.max(0, Number(a.h) || 0)));
      if (a.type === 'rect') item.fill = a.fill ? 1 : 0;
    } else if (a.type === 'line' || a.type === 'arrow') {
      for (const k of ['x1', 'y1', 'x2', 'y2']) item[k] = round(a[k]);
    } else if (a.type === 'pen' || a.type === 'hl') {
      item.points = (Array.isArray(a.points) ? a.points : []).slice(0, 1500)
        .filter(p => Array.isArray(p) && p.length >= 2 || p && typeof p === 'object' && 'x' in p && 'y' in p)
        .map(p => Array.isArray(p) ? [round(p[0]), round(p[1])] : [round(p.x), round(p.y)]);
      if (!item.points.length) continue;
    } else {
      item.x = round(a.x); item.y = round(a.y);
      item.text = String(a.text || '').slice(0, 200);
      item.size = round(clamp(Number(a.size) || 0.035, 0.008, 0.2));
      if (!item.text) continue;
    }
    items.push(item);
  }
  while (items.length && annotationBytes(items) > 40000) items.pop();
  return { v: 1, updatedAt: Math.max(0, Number(value.updatedAt) || 0), items };
}

export function mergeSlotAnnotations(local, remote, preferRemote) {
  const base = preferRemote ? remote : local;
  if (!local || !remote || Number(local.updatedAt) !== Number(remote.updatedAt) ||
      local.driveFileId && remote.driveFileId && local.driveFileId !== remote.driveFileId) return base || null;
  const a = cleanAnnotations(local.annotations), b = cleanAnnotations(remote.annotations);
  let winner;
  if ((a?.updatedAt || 0) === (b?.updatedAt || 0)) {
    winner = JSON.stringify(a) > JSON.stringify(b) ? a : b;
  } else winner = (a?.updatedAt || 0) > (b?.updatedAt || 0) ? a : b;
  return winner ? { ...base, annotations: winner } : base;
}

export function bounds(a) {
  if (a.type === 'rect' || a.type === 'ellipse') return [a.x, a.y, a.x + a.w, a.y + a.h];
  if (a.type === 'line' || a.type === 'arrow') return [Math.min(a.x1, a.x2), Math.min(a.y1, a.y2), Math.max(a.x1, a.x2), Math.max(a.y1, a.y2)];
  if (a.type === 'text') return [a.x, Math.max(0, a.y - a.size), Math.min(1, a.x + a.size * 0.6 * a.text.length), a.y];
  const xs = a.points.map(p => p[0]), ys = a.points.map(p => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

export function handles(a) {
  if (a.type === 'line' || a.type === 'arrow') return [['p1', a.x1, a.y1], ['p2', a.x2, a.y2]];
  const [l, t, r, b] = bounds(a), x = (l + r) / 2, y = (t + b) / 2;
  if (a.type === 'text' || a.type === 'pen' || a.type === 'hl') return [['se', r, b]];
  return [['nw', l, t], ['n', x, t], ['ne', r, t], ['e', r, y],
    ['se', r, b], ['s', x, b], ['sw', l, b], ['w', l, y]];
}

export function moveItem(a, dx, dy) {
  const [l, t, r, b] = bounds(a);
  dx = clamp(dx, -l, 1 - r); dy = clamp(dy, -t, 1 - b);
  const v = copy(a);
  if (v.type === 'line' || v.type === 'arrow') {
    v.x1 = round(v.x1 + dx); v.x2 = round(v.x2 + dx);
    v.y1 = round(v.y1 + dy); v.y2 = round(v.y2 + dy);
  } else if (v.points) v.points = v.points.map(p => [round(p[0] + dx), round(p[1] + dy)]);
  else { v.x = round(v.x + dx); v.y = round(v.y + dy); }
  return v;
}

export function resizeItem(a, handle, x, y) {
  const v = copy(a); x = round(x); y = round(y);
  if (handle === 'p1' || handle === 'p2') {
    const n = handle === 'p1' ? '1' : '2'; v['x' + n] = x; v['y' + n] = y; return v;
  }
  const [l, t, r, b] = bounds(a);
  let nl = l, nt = t, nr = r, nb = b;
  if (handle.includes('w')) nl = Math.min(x, r - 0.001);
  if (handle.includes('e')) nr = Math.max(x, l + 0.001);
  if (handle.includes('n')) nt = Math.min(y, b - 0.001);
  if (handle.includes('s')) nb = Math.max(y, t + 0.001);
  nl = clamp(nl); nt = clamp(nt); nr = clamp(nr); nb = clamp(nb);
  if (v.type === 'rect' || v.type === 'ellipse') {
    v.x = round(nl); v.y = round(nt); v.w = round(nr - nl); v.h = round(nb - nt);
  } else if (v.type === 'text') {
    const factor = Math.max((nr - nl) / Math.max(r - l, 0.001), (nb - nt) / Math.max(b - t, 0.001));
    v.size = round(clamp(v.size * factor, 0.008, 0.2));
  } else if (v.points) {
    v.points = v.points.map(p => [round(nl + (p[0] - l) / Math.max(r - l, 0.00001) * (nr - nl)),
      round(nt + (p[1] - t) / Math.max(b - t, 0.00001) * (nb - nt))]);
  }
  return v;
}

export function hitItem(a, x, y, toleranceX, toleranceY) {
  const [l, t, r, b] = bounds(a);
  if (x < l - toleranceX || x > r + toleranceX || y < t - toleranceY || y > b + toleranceY) return false;
  const scale = p => [p[0] / toleranceX, p[1] / toleranceY], p = scale([x, y]);
  if (a.points) {
    if (a.points.length === 1) return distanceToSegment(p, scale(a.points[0]), scale(a.points[0])) <= 1;
    return a.points.some((q, i) => i && distanceToSegment(p, scale(a.points[i - 1]), scale(q)) <= 1);
  }
  if (a.type === 'line' || a.type === 'arrow') return distanceToSegment(p, scale([a.x1, a.y1]), scale([a.x2, a.y2])) <= 1;
  if (a.type === 'rect' || a.type === 'ellipse') {
    if (a.fill && x >= l && x <= r && y >= t && y <= b) return true;
    if (a.type === 'ellipse') {
      const d = Math.hypot((x - (l + r) / 2) / Math.max((r - l) / 2, 0.00001), (y - (t + b) / 2) / Math.max((b - t) / 2, 0.00001));
      return Math.abs(d - 1) <= Math.max(toleranceX / Math.max(r - l, 0.00001), toleranceY / Math.max(b - t, 0.00001)) * 2;
    }
    return Math.min(Math.abs(x - l) / toleranceX, Math.abs(x - r) / toleranceX,
      Math.abs(y - t) / toleranceY, Math.abs(y - b) / toleranceY) <= 1;
  }
  return true;
}

function arrowPoints(x1, y1, x2, y2, width) {
  const angle = Math.atan2(y2 - y1, x2 - x1), length = Math.max(width * 4, 13);
  return [[x2 - length * Math.cos(angle - 0.45), y2 - length * Math.sin(angle - 0.45)],
    [x2, y2], [x2 - length * Math.cos(angle + 0.45), y2 - length * Math.sin(angle + 0.45)]];
}

function drawing(a, height) {
  const X = n => n * 1000, Y = n => n * height, width = a.width * 1000;
  if (a.type === 'rect') return { tag: 'rect', attrs: { x: X(a.x), y: Y(a.y), width: X(a.w), height: Y(a.h) }, fill: a.fill };
  if (a.type === 'ellipse') return { tag: 'ellipse', attrs: { cx: X(a.x + a.w / 2), cy: Y(a.y + a.h / 2), rx: X(a.w / 2), ry: Y(a.h / 2) } };
  if (a.type === 'text') return { tag: 'text', attrs: { x: X(a.x), y: Y(a.y), 'font-size': X(a.size), 'font-family': 'Manrope, system-ui, sans-serif', 'font-weight': 700 }, text: a.text };
  let points;
  if (a.points) points = a.points.map(p => [X(p[0]), Y(p[1])]);
  else {
    points = [[X(a.x1), Y(a.y1)], [X(a.x2), Y(a.y2)]];
    if (a.type === 'arrow') return { tag: 'path', paths: [points, arrowPoints(...points[0], ...points[1], width)] };
  }
  return { tag: 'path', paths: [points] };
}

export function makeSvgItem(a, height) {
  const d = drawing(a, height), el = document.createElementNS(NS, d.tag);
  if (d.paths) el.setAttribute('d', d.paths.map(p => p.length === 1
    ? 'M' + p[0].join(' ') + ' l0.01 0'
    : p.map((q, i) => (i ? 'L' : 'M') + q.join(' ')).join(' ')).join(' '));
  for (const [k, v] of Object.entries(d.attrs || {})) el.setAttribute(k, v);
  el.setAttribute('data-annotation-id', a.id);
  el.setAttribute('stroke', a.type === 'text' ? '#18221f' : a.color);
  el.setAttribute('stroke-width', a.type === 'text' ? Math.max(1, a.size * 55) : a.width * 1000);
  el.setAttribute('stroke-linecap', 'round'); el.setAttribute('stroke-linejoin', 'round');
  el.setAttribute('fill', a.type === 'text' ? a.color : d.fill ? a.color : 'none');
  if (d.fill) el.setAttribute('fill-opacity', '0.22');
  if (a.type === 'text') { el.textContent = d.text; el.setAttribute('paint-order', 'stroke'); }
  if (a.type === 'hl') { el.setAttribute('opacity', '0.35'); el.style.mixBlendMode = 'multiply'; }
  return el;
}

export function drawAnnotations(ctx, items, width, height) {
  const h = 1000 * height / width;
  ctx.save(); ctx.scale(width / 1000, width / 1000);
  for (const a of [...items].sort((x, y) => x.z - y.z)) {
    const d = drawing(a, h); ctx.save();
    ctx.strokeStyle = a.color; ctx.fillStyle = a.color; ctx.lineWidth = a.width * 1000;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    if (a.type === 'hl') { ctx.globalAlpha = 0.35; ctx.globalCompositeOperation = 'multiply'; }
    if (d.tag === 'text') {
      ctx.font = '700 ' + d.attrs['font-size'] + 'px Manrope, system-ui, sans-serif';
      ctx.strokeStyle = '#18221f'; ctx.lineWidth = Math.max(1, a.size * 55);
      ctx.strokeText(a.text, d.attrs.x, d.attrs.y); ctx.fillText(a.text, d.attrs.x, d.attrs.y);
    } else {
      ctx.beginPath();
      if (d.tag === 'rect') { const q = d.attrs; ctx.rect(q.x, q.y, q.width, q.height); }
      else if (d.tag === 'ellipse') { const q = d.attrs; ctx.ellipse(q.cx, q.cy, Math.max(0.001, q.rx), Math.max(0.001, q.ry), 0, 0, Math.PI * 2); }
      else for (const path of d.paths) {
        if (!path.length) continue;
        ctx.moveTo(path[0][0], path[0][1]);
        if (path.length === 1) ctx.lineTo(path[0][0] + 0.01, path[0][1]);
        for (const p of path.slice(1)) ctx.lineTo(p[0], p[1]);
      }
      if (d.fill) { ctx.globalAlpha = 0.22; ctx.fill(); ctx.globalAlpha = 1; }
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
}

export function newAnnotation(type, x, y, color, width, z) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
  const a = { id, type, color, width: type === 'hl' ? Math.min(0.04, Math.max(width * 5, 0.018)) : width, z };
  if (type === 'rect' || type === 'ellipse') Object.assign(a, { x, y, w: 0, h: 0 }, type === 'rect' ? { fill: 0 } : {});
  else if (type === 'line' || type === 'arrow') Object.assign(a, { x1: x, y1: y, x2: x, y2: y });
  else if (type === 'pen' || type === 'hl') a.points = [[x, y]];
  else Object.assign(a, { x, y, text: '', size: 0.035 });
  return a;
}

export function updateDrawing(a, start, x, y) {
  x = round(x); y = round(y);
  if (a.type === 'rect' || a.type === 'ellipse') {
    a.x = Math.min(start[0], x); a.y = Math.min(start[1], y);
    a.w = round(Math.abs(x - start[0])); a.h = round(Math.abs(y - start[1]));
  } else if (a.type === 'line' || a.type === 'arrow') { a.x2 = x; a.y2 = y; }
  else if (a.points) a.points.push([x, y]);
}

// Used only for local previews and explicit exports. The source blob is unchanged.
export async function flattenImage(blob, items) {
  let bitmap, objectUrl;
  try {
    if (typeof createImageBitmap === 'function') {
      try { bitmap = await createImageBitmap(blob); } catch (_) {}
    }
    if (!bitmap) {
      objectUrl = URL.createObjectURL(blob);
      bitmap = new Image(); bitmap.src = objectUrl;
      await new Promise((resolve, reject) => { bitmap.onload = resolve; bitmap.onerror = reject; });
    }
    const width = bitmap.width || bitmap.naturalWidth, height = bitmap.height || bitmap.naturalHeight;
    if (!width || !height) throw new Error('Could not read screenshot dimensions.');
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext('2d'); ctx.drawImage(bitmap, 0, 0, width, height);
    drawAnnotations(ctx, items, width, height);
    const result = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.92));
    if (!result) throw new Error('Could not prepare the screenshot.');
    return result;
  } finally { bitmap?.close?.(); if (objectUrl) URL.revokeObjectURL(objectUrl); }
}
