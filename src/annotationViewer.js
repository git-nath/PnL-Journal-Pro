import {
  COLORS, annotationBytes, cloneAnnotations, cleanAnnotations, handles, hitItem,
  makeSvgItem, moveItem, newAnnotation, resizeItem, simplify, updateDrawing,
} from './annotations.js';

const NS = 'http://www.w3.org/2000/svg';
const TOOLS = [['select', 'Select'], ['pen', 'Pen'], ['hl', 'Highlighter'], ['rect', 'Rectangle'],
  ['ellipse', 'Ellipse'], ['line', 'Line'], ['arrow', 'Arrow'], ['text', 'Text']];
const ICONS = {
  select: 'M5 3l13 11-7 1-3 7z', pen: 'M4 20l4-1L20 7l-3-3L5 16z',
  hl: 'M5 15l9-11 6 5-9 11H5zM3 22h18', rect: 'M3 5h18v14H3z',
  ellipse: 'M21 12a9 7 0 1 1-18 0 9 7 0 0 1 18 0z',
  line: 'M4 20L20 4', arrow: 'M3 20L20 4M11 4h9v9',
  text: 'M4 5h16M12 5v15M8 20h8',
};
const icon = name => '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' + ICONS[name] + '"/></svg>';
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const prefsKey = 'pnl_annotation_tools_v1';
const defaults = { tool: 'pen', color: COLORS[0], width: 0.004 };
function getPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(prefsKey) || '{}');
    return { tool: TOOLS.some(t => t[0] === p.tool) ? p.tool : defaults.tool,
      color: COLORS.includes(p.color) ? p.color : defaults.color,
      width: [0.002, 0.004, 0.008, 0.014].includes(p.width) ? p.width : defaults.width };
  } catch (_) { return { ...defaults }; }
}
function savePrefs(p) { try { localStorage.setItem(prefsKey, JSON.stringify(p)); } catch (_) {} }

export function createAnnotationViewer(options) {
  let slot = options.slot, editing = false, prefs = getPrefs(), selected = null;
  let items = [], history = [], future = [], saveTimer = 0, saveRevision = 0, dirty = false;
  let zoom = 1, panX = 0, panY = 0, fitW = 0, fitH = 0, naturalW = 0, naturalH = 0;
  let gesture = null, frame = 0, preview = null, lastTap = null, space = false, closed = false;
  let loadGeneration = 0;
  const pointers = new Map(), previousOverflow = document.body.style.overflow;
  const root = document.createElement('div');
  root.id = 'imageViewer'; root.className = 'image-viewer annotation-viewer';
  root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', 'Screenshot viewer');
  root.innerHTML =
    '<div class="av-head"><button class="ib" data-action="close" aria-label="Close">✕</button>' +
    '<div class="av-slots"></div><button class="ib" data-action="menu" aria-label="Screenshot menu">•••</button></div>' +
    '<div class="av-stage"><div class="av-message">Loading screenshot…</div>' +
    '<div class="av-layer" hidden><img class="av-image" alt="Trade screenshot" draggable="false">' +
    '<svg class="av-svg" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="none" aria-hidden="true">' +
    '<g class="av-items"></g><g class="av-preview"></g><g class="av-handles"></g></svg></div>' +
    '<button class="av-fit btn" data-action="fit">Fit</button></div>' +
    '<div class="av-foot"></div><div class="av-popover" hidden></div><div class="av-dialog" hidden></div>';
  document.body.append(root); document.body.style.overflow = 'hidden';
  const $ = s => root.querySelector(s);
  const stage = $('.av-stage'), layer = $('.av-layer'), img = $('.av-image'), svg = $('.av-svg');
  const itemGroup = $('.av-items'), previewGroup = $('.av-preview'), handleGroup = $('.av-handles');
  const foot = $('.av-foot'), pop = $('.av-popover'), dialog = $('.av-dialog');
  const message = $('.av-message'), fitButton = $('.av-fit');
  const current = () => items.find(a => a.id === selected);
  const copy = () => cloneAnnotations(items);
  function readSlot() {
    const data = cleanAnnotations(options.getImage(slot)?.annotations);
    items = data ? data.items : []; selected = null; history = []; future = [];
    dirty = false; gesture = null; preview = null; pointers.clear();
  }
  function status(text) {
    message.textContent = text; message.hidden = false;
  }
  function notify(text) {
    const el = $('.av-notice') || document.createElement('div');
    el.className = 'av-notice'; el.textContent = text;
    if (!el.isConnected) root.append(el);
    clearTimeout(notify.timer); notify.timer = setTimeout(() => el.remove(), 2200);
  }
  function flush() {
    clearTimeout(saveTimer);
    if (!dirty) return;
    dirty = false;
    const revision = saveRevision;
    try {
      Promise.resolve(options.onChange(slot, copy())).then(() => {
        const saved = $('.av-saved'); if (saved && !dirty && revision === saveRevision) saved.textContent = 'Saved';
      }).catch(() => { dirty = true; notify('Could not save annotations'); });
    } catch (_) { dirty = true; notify('Could not save annotations'); }
  }
  function queueSave() {
    dirty = true; saveRevision++;
    const saved = $('.av-saved'); if (saved) saved.textContent = 'Saving…';
    clearTimeout(saveTimer); saveTimer = setTimeout(flush, 500);
  }
  function controls() {
    $('.av-slots').innerHTML = ['before', 'after'].filter(s => options.getImage(s))
      .map(s => '<button class="chip ' + (s === slot ? 'on' : '') + '" data-action="slot" data-slot="' + s + '">' +
        (s === 'before' ? 'Before' : 'After') + '</button>').join('');
    if (!editing) {
      foot.innerHTML = '<button class="btn fill" data-action="edit">✎ Annotate</button>' +
        '<button class="btn" data-action="replace">Replace</button><button class="btn" data-action="remove">Remove</button>';
      return;
    }
    const swatches = COLORS.map(c => '<button class="av-swatch ' + (c === prefs.color ? 'on' : '') +
      '" data-action="color" data-color="' + c + '" style="--swatch:' + c + '" aria-label="Color ' + c + '"></button>').join('');
    const widths = [[0.002, 'Thin'], [0.004, 'Medium'], [0.008, 'Thick'], [0.014, 'Extra thick']];
    foot.innerHTML = '<div class="av-tools">' + TOOLS.map(([id, label]) =>
      '<button class="av-tool ' + (prefs.tool === id ? 'on' : '') + '" data-action="tool" data-tool="' + id +
      '" aria-pressed="' + (prefs.tool === id) + '">' + icon(id) + '<span>' + label + '</span></button>').join('') + '</div>' +
      '<div class="av-options"><div class="av-colors">' + swatches + '</div>' +
      '<label class="av-width">Thickness <select data-width>' + widths.map(([w, name]) =>
        '<option value="' + w + '" ' + (prefs.width === w ? 'selected' : '') + '>' + name + '</option>').join('') +
      '</select></label></div><div class="av-actions"><button class="btn" data-action="undo" ' + (!history.length ? 'disabled' : '') + '>Undo</button>' +
      '<button class="btn" data-action="redo" ' + (!future.length ? 'disabled' : '') + '>Redo</button>' +
      '<button class="btn" data-action="delete" ' + (!current() ? 'disabled' : '') + '>Delete</button>' +
      '<button class="btn fill" data-action="done">Done</button><span class="av-saved">' + (dirty ? 'Saving…' : 'Saved') + '</span></div>';
  }
  function renderItems() {
    itemGroup.replaceChildren();
    for (const a of [...items].sort((x, y) => x.z - y.z)) itemGroup.append(makeSvgItem(a, 1000 * naturalH / naturalW));
    renderHandles();
  }
  function renderHandles() {
    handleGroup.replaceChildren();
    const a = current(); if (!editing || !a || !fitW) return;
    const H = 1000 * naturalH / naturalW, scale = 1000 / (fitW * zoom);
    for (const [, x, y] of handles(a)) {
      const circle = document.createElementNS(NS, 'circle');
      circle.setAttribute('cx', x * 1000); circle.setAttribute('cy', y * H);
      circle.setAttribute('r', 6 * scale); circle.setAttribute('fill', '#fff');
      circle.setAttribute('stroke', '#18221f'); circle.setAttribute('stroke-width', 2 * scale);
      handleGroup.append(circle);
    }
    const bar = $('.av-selection') || document.createElement('div');
    bar.className = 'av-selection';
    bar.innerHTML = '<button data-action="delete">Delete</button><button data-action="duplicate">Duplicate</button>' +
      (a.type === 'text' ? '<button data-action="text-edit">Edit text</button>' : '') +
      (a.type === 'rect' ? '<button data-action="fill">' + (a.fill ? 'Outline' : 'Fill') + '</button>' : '');
    if (!bar.isConnected) stage.append(bar);
  }
  function clearSelectionBar() { $('.av-selection')?.remove(); }
  function updateSelection() { clearSelectionBar(); renderHandles(); controls(); }
  function applyTransform() {
    const sw = stage.clientWidth, sh = stage.clientHeight;
    const maxX = Math.max(0, (fitW * zoom - sw) / 2), maxY = Math.max(0, (fitH * zoom - sh) / 2);
    panX = clamp(panX, -maxX, maxX); panY = clamp(panY, -maxY, maxY);
    layer.style.transform = 'translate(calc(-50% + ' + panX + 'px),calc(-50% + ' + panY + 'px)) scale(' + zoom + ')';
    fitButton.hidden = zoom <= 1; fitButton.textContent = Math.round(zoom * 100) + '% · Fit';
    renderHandles();
  }
  function fit() {
    if (!naturalW || !naturalH) return;
    const ratio = Math.min(stage.clientWidth / naturalW, stage.clientHeight / naturalH);
    fitW = naturalW * ratio; fitH = naturalH * ratio;
    layer.style.width = fitW + 'px'; layer.style.height = fitH + 'px';
    svg.setAttribute('viewBox', '0 0 1000 ' + (1000 * naturalH / naturalW));
    applyTransform();
  }
  function reset() { zoom = 1; panX = 0; panY = 0; applyTransform(); }
  function zoomAt(z, cx, cy) {
    const r = stage.getBoundingClientRect(), ax = cx - r.left - r.width / 2, ay = cy - r.top - r.height / 2;
    const next = clamp(z, 1, 8), ratio = next / zoom;
    panX = ax - (ax - panX) * ratio; panY = ay - (ay - panY) * ratio; zoom = next; applyTransform();
  }
  async function refreshImage() {
    const generation = ++loadGeneration, s = slot;
    try {
      const url = await options.getUrl(s);
      if (closed || generation !== loadGeneration || s !== slot) return;
      if (!url) { layer.hidden = true; status('Uploading from your phone…'); return; }
      if (img.getAttribute('src') === url && naturalW) { layer.hidden = false; message.hidden = true; return; }
      img.onload = () => {
        if (closed || generation !== loadGeneration) return;
        naturalW = img.naturalWidth; naturalH = img.naturalHeight;
        layer.hidden = false; message.hidden = true; fit(); renderItems();
      };
      img.onerror = () => { layer.hidden = true; status('Could not open this screenshot.'); };
      img.src = url;
    } catch (_) { if (!closed && generation === loadGeneration) status('Could not open this screenshot.'); }
  }
  function commit(before) {
    const clean = cleanAnnotations({ v: 1, updatedAt: 0, items });
    if (items.length > 200 || annotationBytes(items) > 40000 || !clean || clean.items.length !== items.length) {
      items = before; selected = null; notify('Annotation limit reached'); renderItems(); updateSelection(); return false;
    }
    if (JSON.stringify(before) === JSON.stringify(items)) { renderItems(); updateSelection(); return false; }
    history.push(before); if (history.length > 60) history.shift();
    future = []; queueSave(); renderItems(); updateSelection(); return true;
  }
  function change(fn) { const before = copy(); fn(); commit(before); }
  function removeSelected() {
    if (!current()) return;
    change(() => { items = items.filter(a => a.id !== selected); selected = null; });
  }
  function historyStep(redo) {
    const from = redo ? future : history, to = redo ? history : future;
    if (!from.length) return;
    to.push(copy()); items = from.pop(); selected = null; queueSave(); renderItems(); updateSelection();
  }
  function askText(value, callback) {
    dialog.innerHTML = '<form class="av-dialog-box"><label>Text label<input maxlength="200" required></label>' +
      '<div><button type="button" class="btn" data-dialog-cancel>Cancel</button><button class="btn fill" type="submit">Save</button></div></form>';
    dialog.hidden = false; const input = dialog.querySelector('input'); input.value = value || ''; input.focus();
    dialog.querySelector('[data-dialog-cancel]').onclick = () => { dialog.hidden = true; };
    dialog.querySelector('form').onsubmit = e => {
      e.preventDefault(); const text = input.value.trim(); if (!text) return;
      dialog.hidden = true; callback(text);
    };
  }
  function confirmClear() {
    dialog.innerHTML = '<div class="av-dialog-box"><strong>Remove all annotations?</strong><p>The original screenshot stays unchanged.</p>' +
      '<div><button class="btn" data-dialog-cancel>Cancel</button><button class="btn" data-dialog-clear>Remove all</button></div></div>';
    dialog.hidden = false;
    dialog.querySelector('[data-dialog-cancel]').onclick = () => { dialog.hidden = true; };
    dialog.querySelector('[data-dialog-clear]').onclick = () => {
      dialog.hidden = true; change(() => { items = []; selected = null; });
    };
  }
  function switchSlot(s) {
    if (s === slot || !options.getImage(s)) return;
    flush(); slot = s; readSlot(); naturalW = naturalH = 0; layer.hidden = true;
    img.removeAttribute('src'); status('Loading screenshot…'); clearSelectionBar(); reset(); controls(); void refreshImage();
  }
  function close() {
    if (closed) return;
    flush(); closed = true; cancelAnimationFrame(frame); clearTimeout(notify.timer);
    observer?.disconnect(); document.removeEventListener('keydown', keydown); document.removeEventListener('keyup', keyup);
    document.removeEventListener('visibilitychange', visibility); window.removeEventListener('resize', fit);
    root.remove(); document.body.style.overflow = previousOverflow; options.onClose?.();
  }
  function menu() {
    pop.hidden = !pop.hidden;
    pop.innerHTML = '<button data-action="share">Share image</button><button data-action="reset">Reset view</button>' +
      '<button data-action="clear">Remove all annotations</button>';
  }
  root.addEventListener('click', e => {
    e.stopPropagation();
    const b = e.target.closest('[data-action]'); if (!b) return;
    const action = b.dataset.action;
    if (action !== 'menu') pop.hidden = true;
    if (action === 'close') close();
    else if (action === 'slot') switchSlot(b.dataset.slot);
    else if (action === 'menu') menu();
    else if (action === 'fit' || action === 'reset') reset();
    else if (action === 'edit') { editing = true; controls(); }
    else if (action === 'done') { flush(); editing = false; selected = null; clearSelectionBar(); renderHandles(); controls(); }
    else if (action === 'tool') {
      prefs.tool = b.dataset.tool; savePrefs(prefs); selected = null; updateSelection();
    } else if (action === 'color') {
      prefs.color = b.dataset.color; savePrefs(prefs);
      if (current()) change(() => { current().color = prefs.color; }); else controls();
    } else if (action === 'undo' || action === 'redo') historyStep(action === 'redo');
    else if (action === 'delete') removeSelected();
    else if (action === 'duplicate' && current()) change(() => {
      const a = moveItem(cloneAnnotations(current()), 0.025, 0.025);
      a.id = Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
      a.z = Math.max(0, ...items.map(i => i.z)) + 1; items.push(a); selected = a.id;
    });
    else if (action === 'fill' && current()) change(() => { current().fill = current().fill ? 0 : 1; });
    else if (action === 'text-edit' && current()?.type === 'text') {
      const a = current(); askText(a.text, text => change(() => { a.text = text; }));
    } else if (action === 'clear') confirmClear();
    else if (action === 'share') { flush(); void options.onShare(slot, copy()); }
    else if (action === 'replace') { close(); options.onReplace(slot); }
    else if (action === 'remove') { close(); options.onRemove(slot); }
  });
  root.addEventListener('change', e => {
    if (!e.target.matches('[data-width]')) return;
    prefs.width = Number(e.target.value); savePrefs(prefs);
    if (current()) change(() => { current().width = prefs.width; });
  });
  function point(e) { return { x: e.clientX, y: e.clientY }; }
  function normalized(p) {
    const r = layer.getBoundingClientRect();
    return [clamp((p.x - r.left) / r.width, 0, 1), clamp((p.y - r.top) / r.height, 0, 1)];
  }
  function inside(p) {
    const r = layer.getBoundingClientRect();
    return p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
  }
  function pinchState() {
    const [a, b] = [...pointers.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  }
  function cancelDrawing() {
    if (gesture?.before) { items = gesture.before; selected = null; renderItems(); updateSelection(); }
    previewGroup.replaceChildren(); preview = null; gesture = null;
  }
  function findHandle(p) {
    const a = current(); if (!a) return null;
    const r = layer.getBoundingClientRect();
    let best = null, distance = 23;
    for (const [name, x, y] of handles(a)) {
      const d = Math.hypot(p.x - r.left - x * r.width, p.y - r.top - y * r.height);
      if (d <= distance) { distance = d; best = name; }
    }
    return best;
  }
  function findItem(x, y) {
    const r = layer.getBoundingClientRect();
    return [...items].sort((a, b) => b.z - a.z).find(a => hitItem(a, x, y, 10 / r.width, 10 / r.height));
  }
  function drawPreview() {
    frame = 0;
    if (!gesture || !['draw', 'move', 'resize'].includes(gesture.kind)) return;
    const a = gesture.kind === 'draw' ? preview : current();
    if (!a) return;
    const el = makeSvgItem(a, 1000 * naturalH / naturalW);
    if (gesture.kind === 'draw') { previewGroup.replaceChildren(el); return; }
    const old = [...itemGroup.children].find(n => n.getAttribute('data-annotation-id') === a.id);
    if (old) old.replaceWith(el);
    renderHandles();
  }
  function schedule() { if (!frame) frame = requestAnimationFrame(drawPreview); }
  stage.addEventListener('pointerdown', e => {
    if (!naturalW || e.target.closest('button') || (e.button !== 0 && e.button !== 1)) return;
    e.preventDefault(); const p = point(e); pointers.set(e.pointerId, p);
    try { stage.setPointerCapture(e.pointerId); } catch (_) {}
    if (pointers.size >= 2) {
      cancelDrawing(); const pin = pinchState();
      gesture = { kind: 'pinch', ...pin, zoom, panX, panY }; return;
    }
    if (!editing || space || e.button === 1) {
      gesture = { kind: zoom > 1 || space || e.button === 1 ? 'pan' : 'view', start: p, panX, panY, time: Date.now() }; return;
    }
    if (!inside(p)) { selected = null; updateSelection(); return; }
    const [x, y] = normalized(p);
    if (prefs.tool === 'select') {
      const handle = findHandle(p);
      const a = handle ? current() : findItem(x, y);
      const wasSelected = a && a.id === selected;
      selected = a?.id || null; updateSelection();
      if (a) gesture = { kind: handle ? 'resize' : 'move', handle, start: p, xy: [x, y], before: copy(), original: cloneAnnotations(a), wasSelected };
    } else if (prefs.tool === 'text') {
      askText('', text => change(() => {
        const a = newAnnotation('text', x, y, prefs.color, prefs.width, Math.max(0, ...items.map(i => i.z)) + 1);
        a.text = text; items.push(a); selected = a.id;
      }));
    } else {
      preview = newAnnotation(prefs.tool, x, y, prefs.color, prefs.width, Math.max(0, ...items.map(i => i.z)) + 1);
      gesture = { kind: 'draw', start: p, xy: [x, y], before: copy() };
      schedule();
    }
  });
  stage.addEventListener('pointermove', e => {
    if (!pointers.has(e.pointerId)) return;
    e.preventDefault(); const p = point(e); pointers.set(e.pointerId, p);
    if (!gesture) return;
    if (gesture.kind === 'pinch' && pointers.size >= 2) {
      const pin = pinchState(), r = stage.getBoundingClientRect(), z = clamp(gesture.zoom * pin.distance / gesture.distance, 1, 8);
      const ratio = z / gesture.zoom, cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      panX = pin.x - cx - (gesture.x - cx - gesture.panX) * ratio;
      panY = pin.y - cy - (gesture.y - cy - gesture.panY) * ratio; zoom = z; applyTransform(); return;
    }
    if (gesture.kind === 'pan' || gesture.kind === 'view') {
      if (gesture.kind === 'pan') { panX = gesture.panX + p.x - gesture.start.x; panY = gesture.panY + p.y - gesture.start.y; applyTransform(); }
      return;
    }
    const [x, y] = normalized(p);
    if (gesture.kind === 'draw' && preview) {
      if (preview.points) {
        const last = preview.points[preview.points.length - 1];
        if (preview.points.length >= 1500 || Math.hypot((last[0] - x) * fitW * zoom, (last[1] - y) * fitH * zoom) < 1.5) return;
      }
      updateDrawing(preview, gesture.xy, x, y);
    } else if (gesture.kind === 'move' || gesture.kind === 'resize') {
      const a = gesture.kind === 'move' ? moveItem(gesture.original, x - gesture.xy[0], y - gesture.xy[1]) :
        resizeItem(gesture.original, gesture.handle, x, y);
      items = items.map(i => i.id === a.id ? a : i);
    }
    schedule();
  });
  function pointerEnd(e, cancelled) {
    if (!pointers.has(e.pointerId)) return;
    const p = point(e); pointers.delete(e.pointerId);
    if (!gesture) return;
    const g = gesture;
    if (g.kind === 'pinch') { if (!pointers.size) gesture = null; return; }
    gesture = null; cancelAnimationFrame(frame); frame = 0;
    if (cancelled) { if (g.before) items = g.before; preview = null; previewGroup.replaceChildren(); renderItems(); updateSelection(); return; }
    const distance = Math.hypot(p.x - g.start.x, p.y - g.start.y);
    if (g.kind === 'draw' && preview) {
      const a = preview; preview = null; previewGroup.replaceChildren();
      if (a.points) {
        let epsilon = 0.0008;
        a.points = simplify(a.points, epsilon, naturalH / naturalW);
        while (a.points.length > 500 && epsilon < 0.05) { epsilon *= 1.5; a.points = simplify(a.points, epsilon, naturalH / naturalW); }
      }
      if (distance > 3 || a.points) { items.push(a); selected = a.id; commit(g.before); }
      else renderItems();
    } else if (g.kind === 'move' || g.kind === 'resize') {
      if (distance > 2) commit(g.before);
      else {
        items = g.before; renderItems(); updateSelection();
        if (g.kind === 'move' && g.wasSelected && current()?.type === 'text') {
          const a = current(); askText(a.text, text => change(() => { a.text = text; }));
        }
      }
    } else if (g.kind === 'view' || g.kind === 'pan') {
      if (g.kind === 'view' && distance > 50 && Math.abs(p.y - g.start.y) < 45) {
        switchSlot(p.x < g.start.x ? 'after' : 'before'); return;
      }
      if (distance < 8) {
        const now = Date.now();
        if (lastTap && now - lastTap.time < 320 && Math.hypot(p.x - lastTap.x, p.y - lastTap.y) < 30) {
          if (zoom > 1) reset(); else zoomAt(2.5, p.x, p.y);
          lastTap = null;
        } else lastTap = { ...p, time: now };
      }
    }
  }
  stage.addEventListener('pointerup', e => pointerEnd(e, false));
  stage.addEventListener('pointercancel', e => pointerEnd(e, true));
  stage.addEventListener('wheel', e => {
    if (!naturalW) return;
    e.preventDefault(); zoomAt(zoom * Math.exp(-e.deltaY * 0.002), e.clientX, e.clientY);
  }, { passive: false });
  function keydown(e) {
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopImmediatePropagation();
      if (!dialog.hidden) dialog.hidden = true; else if (!pop.hidden) pop.hidden = true; else close();
    } else if (e.code === 'Space' && !e.target.matches('input,textarea,select') &&
      (!e.target.matches('button') || stage.matches(':hover'))) {
      e.preventDefault(); space = true;
    } else if (editing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && dialog.hidden) {
      e.preventDefault(); historyStep(e.shiftKey);
    }
  }
  function keyup(e) { if (e.code === 'Space') space = false; }
  function visibility() { if (document.hidden) flush(); }
  document.addEventListener('keydown', keydown, true); document.addEventListener('keyup', keyup);
  document.addEventListener('visibilitychange', visibility); window.addEventListener('resize', fit);
  const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
  observer?.observe(stage);
  readSlot(); controls(); void refreshImage();
  return { ticket: options.ticket, get slot() { return slot; }, close, refreshImage };
}
