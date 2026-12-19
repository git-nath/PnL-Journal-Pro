// Serve the built Pro web app locally for manual checks.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const root = new URL('../www/', import.meta.url);
const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.bundle.js', ['app.bundle.js', 'text/javascript; charset=utf-8']],
  ['/annotations.css', ['annotations.css', 'text/css; charset=utf-8']],
  ['/fonts/Manrope-Variable.woff2', ['fonts/Manrope-Variable.woff2', 'font/woff2']],
]);
createServer(async (req, res) => {
  const file = files.get(new URL(req.url, 'http://localhost').pathname);
  if (!file) { res.writeHead(404).end(); return; }
  try {
    const data = await readFile(new URL(file[0], root));
    res.writeHead(200, { 'Content-Type': file[1] }).end(data);
  } catch (_) { res.writeHead(404).end(); }
}).listen(5174, '127.0.0.1', () => console.log('Pro preview at http://127.0.0.1:5174'));
