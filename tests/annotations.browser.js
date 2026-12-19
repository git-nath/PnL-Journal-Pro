import { createAnnotationViewer } from '../src/annotationViewer.js';
import { cleanAnnotations, flattenImage, serializeAnnotations } from '../src/annotations.js';
import { ImageStore } from '../src/imageStorage.js';

const result = document.querySelector('#result'), lines = [];
const delay = (n = 30) => new Promise(resolve => setTimeout(resolve, n));
function check(value, message) {
  if (!value) throw new Error(message);
  lines.push('PASS ' + message); result.textContent = lines.join('\n');
}
function chart() {
  const c = document.createElement('canvas'); c.width = 1600; c.height = 900;
  const g = c.getContext('2d'); g.fillStyle = '#101a18'; g.fillRect(0, 0, 1600, 900);
  g.strokeStyle = '#263a34'; g.lineWidth = 1;
  for (let x = 0; x < 1600; x += 80) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 900); g.stroke(); }
  for (let y = 0; y < 900; y += 60) { g.beginPath(); g.moveTo(0, y); g.lineTo(1600, y); g.stroke(); }
  let y = 660;
  for (let i = 0; i < 65; i++) {
    const x = 45 + i * 23, next = Math.max(130, Math.min(770, y + Math.sin(i * 1.7) * 24 - 8));
    g.strokeStyle = g.fillStyle = next < y ? '#34d9a0' : '#ff6b6b';
    g.lineWidth = 2; g.beginPath(); g.moveTo(x, Math.min(y, next) - 13); g.lineTo(x, Math.max(y, next) + 13); g.stroke();
    g.fillRect(x - 7, Math.min(y, next), 14, Math.max(3, Math.abs(y - next))); y = next;
  }
  g.font = 'bold 29px system-ui'; g.fillStyle = '#e5eee9'; g.fillText('XAUUSD  ·  5m  ·  Example chart', 28, 40);
  return c;
}
const canvas = chart(), imageUrl = canvas.toDataURL('image/png');
const sample = [
  { id: 'r', type: 'rect', color: '#b4ee2e', width: 0.004, x: 0.40, y: 0.44, w: 0.14, h: 0.17, fill: 0, z: 1 },
  { id: 'a', type: 'arrow', color: '#ffd84d', width: 0.004, x1: 0.62, y1: 0.56, x2: 0.54, y2: 0.45, z: 2 },
  { id: 't', type: 'text', color: '#ffffff', width: 0.004, x: 0.64, y: 0.57, size: 0.03, text: 'Entry area', z: 3 },
];
let model, viewer;
function open(items = []) {
  model = { updatedAt: 1, annotations: { v: 1, updatedAt: 1, items } };
  viewer = createAnnotationViewer({
    ticket: 'fixture', slot: 'before', getImage: s => s === 'before' ? model : null,
    getUrl: async () => imageUrl,
    onChange: (_, a) => {
      model.annotations = { v: 1, updatedAt: Date.now(), items: a };
      localStorage.setItem('pnl_annotation_test_fixture', JSON.stringify(serializeAnnotations(model.annotations)));
    },
    onClose: () => {}, onReplace: () => {}, onRemove: () => {}, onShare: () => {},
  });
}
async function ready() {
  for (let i = 0; i < 100; i++) {
    if (document.querySelector('.av-layer:not([hidden])')?.getBoundingClientRect().width) { await delay(); return; }
    await delay(20);
  }
  throw new Error('Viewer did not load');
}
const q = s => document.querySelector('#imageViewer ' + s);
function action(name) { const el = q('[data-action="' + name + '"]'); if (!el) throw new Error('Missing ' + name); el.click(); }
function tool(name) { q('[data-tool="' + name + '"]').click(); }
function xy(x, y) {
  const r = q('.av-layer').getBoundingClientRect(); return [r.left + x * r.width, r.top + y * r.height];
}
function pointer(type, x, y, id = 1, pointerType = 'mouse', button = 0) {
  q('.av-stage').dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: id,
    pointerType, button, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y }));
}
function drag(a, b, id = 1, type = 'mouse') {
  pointer('pointerdown', ...a, id, type); pointer('pointermove', ...b, id, type); pointer('pointerup', ...b, id, type);
}
function draw(name, a, b) { tool(name); drag(xy(...a), xy(...b)); }
function blob(c) { return new Promise(resolve => c.toBlob(resolve, 'image/webp', 0.9)); }

async function run() {
  lines.length = 0; result.textContent = 'Running…';
  try {
    viewer?.close(); open(); await ready();
    const stage = q('.av-stage'), r = stage.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    stage.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -Math.log(4) / 0.002, clientX: cx, clientY: cy }));
    check(q('.av-fit').textContent.includes('400%'), 'Mouse wheel zoom reaches 4x');
    const before = q('.av-layer').getBoundingClientRect().left;
    drag([cx, cy], [cx + 60, cy + 20]);
    check(q('.av-layer').getBoundingClientRect().left > before, 'Mouse drag pans while zoomed');
    for (let i = 0; i < 2; i++) { pointer('pointerdown', cx, cy); pointer('pointerup', cx, cy); }
    check(q('.av-fit').hidden, 'Double tap resets to fit');
    pointer('pointerdown', cx - 30, cy, 10, 'touch'); pointer('pointerdown', cx + 30, cy, 11, 'touch');
    pointer('pointermove', cx - 120, cy, 10, 'touch'); pointer('pointermove', cx + 120, cy, 11, 'touch');
    pointer('pointerup', cx - 120, cy, 10, 'touch'); pointer('pointerup', cx + 120, cy, 11, 'touch');
    check(q('.av-fit').textContent.includes('400%'), 'Two-pointer pinch reaches 4x');
    action('edit'); draw('rect', [0.49, 0.47], [0.53, 0.52]); action('fit');
    let rect = q('.av-items rect');
    check(rect && Math.abs(Number(rect.getAttribute('x')) - 490) < 2, 'Zoomed rectangle stays at the same image coordinate after Fit');
    draw('arrow', [0.58, 0.60], [0.68, 0.48]);
    draw('pen', [0.25, 0.34], [0.34, 0.40]);
    tool('text'); pointer('pointerdown', ...xy(0.55, 0.66)); pointer('pointerup', ...xy(0.55, 0.66));
    q('.av-dialog input').value = 'Entry'; q('.av-dialog form').requestSubmit();
    check(q('.av-items text')?.textContent === 'Entry', 'Rectangle, arrow, pen and text render');
    tool('select'); drag(xy(0.49, 0.495), xy(0.45, 0.475));
    let item = q('.av-items rect'), x = Number(item.getAttribute('x'));
    check(Math.abs(x - 450) < 3, 'Selected rectangle moves');
    drag(xy(0.49, 0.50), xy(0.53, 0.54));
    item = q('.av-items rect');
    check(Number(item.getAttribute('width')) > 60, 'Rectangle handle resizes');
    q('[data-color="#ff6b6b"]').click();
    check(q('.av-items rect').getAttribute('stroke') === '#ff6b6b', 'Selected item recolors');
    action('delete'); check(!q('.av-items rect'), 'Delete removes selection');
    action('undo'); check(!!q('.av-items rect'), 'Undo restores selection');
    action('redo'); check(!q('.av-items rect'), 'Redo removes it again');
    action('undo'); action('done'); viewer.close();
    const saved = JSON.parse(localStorage.getItem('pnl_annotation_test_fixture'));
    open(cleanAnnotations(saved).items); await ready();
    check(!!q('.av-items rect') && q('.av-items text')?.textContent === 'Entry', 'Annotations reopen from local storage');
    const root = document.querySelector('#imageViewer');
    Object.assign(root.style, { width: '400px', height: '680px', right: 'auto', bottom: 'auto' }); await delay(80);
    check(Math.abs(Number(q('.av-items rect').getAttribute('x')) - 450) < 3, 'Different viewport preserves image coordinates');
    viewer.close();
    const full = await blob(canvas), thumbCanvas = document.createElement('canvas'); thumbCanvas.width = 320; thumbCanvas.height = 180;
    thumbCanvas.getContext('2d').drawImage(canvas, 0, 0, 320, 180);
    const thumb = await blob(thumbCanvas), items = cleanAnnotations(saved).items;
    const flattened = await flattenImage(full, items), bitmap = await createImageBitmap(flattened);
    check(bitmap.width === 1600 && bitmap.height === 900, 'Export retains original image resolution'); bitmap.close();
    await ImageStore.put('annotation-fixture', 'before', full, thumb, { updatedAt: 42 });
    const url = await ImageStore.getAnnotatedThumbUrl('annotation-fixture', 'before', { v: 1, updatedAt: 9, items }, 42);
    const records = await ImageStore.records();
    check(!!url && records.some(r => r.ticket === 'annotation-fixture' && r.kind === 'annotated'), 'Annotated preview is cached locally');
    const original = await ImageStore.getFullBlob('annotation-fixture', 'before');
    check(original.size === full.size, 'Original image remains unchanged');
    await ImageStore.remove('annotation-fixture', 'before');
    lines.push('All local browser checks completed.');
  } catch (error) {
    viewer?.close(); lines.push('FAIL ' + (error?.stack || error));
  }
  result.textContent = lines.join('\n');
}
document.querySelector('#run').onclick = run;
document.querySelector('#example').onclick = async () => { viewer?.close(); open(sample); await ready(); };
