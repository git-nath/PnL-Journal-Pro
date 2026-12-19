import { compressImage, ImageStore } from '../src/imageStorage.js';

const output = document.querySelector('#result');
const results = [];
function check(condition, message) {
  if (!condition) throw new Error(message);
  results.push(message);
}
function canvasBlob(canvas) {
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Canvas encoding failed.')), 'image/png'));
}

async function run() {
  const canvas = document.createElement('canvas');
  canvas.width = 1920;
  canvas.height = 1080;
  const ctx = canvas.getContext('2d');
  for (let y = 0; y < canvas.height; y += 4) {
    for (let x = 0; x < canvas.width; x += 4) {
      ctx.fillStyle = `rgb(${(x * 7 + y) % 256},${(y * 3 + x) % 256},${(x + y * 11) % 256})`;
      ctx.fillRect(x, y, 4, 4);
    }
  }
  const source = await canvasBlob(canvas);
  const image = await compressImage(source);
  check(Math.max(image.width, image.height) === 1280, 'Full image is 1280 pixels on its longest side');
  check(image.fullBlob.size <= 250 * 1024, `Full image is ${image.fullBlob.size} bytes`);
  check(image.thumbBlob.size <= 40 * 1024, `Thumbnail is ${image.thumbBlob.size} bytes`);
  check(['image/webp', 'image/jpeg'].includes(image.fullBlob.type), `Encoded as ${image.fullBlob.type}`);
  const thumb = await createImageBitmap(image.thumbBlob);
  check(Math.max(thumb.width, thumb.height) === 320, 'Thumbnail is 320 pixels on its longest side');
  thumb.close();

  await ImageStore.put('test-trade', 'before', image.fullBlob, image.thumbBlob);
  await ImageStore.put('test-trade', 'after', image.fullBlob, image.thumbBlob);
  check(!!await ImageStore.getThumbUrl('test-trade', 'before'), 'Before thumbnail is available locally');
  check(!!await ImageStore.getFullUrl('test-trade', 'after'), 'After full image is available locally');
  check((await ImageStore.stats()).images === 2, 'Both slots are stored locally');
  await ImageStore.putDownloaded('cached-trade', 'before', 'full', image.fullBlob);
  await ImageStore.putDownloaded('cached-trade', 'before', 'thumb', image.thumbBlob);
  await ImageStore.evictCache(0);
  check(!await ImageStore.has('cached-trade', 'before', 'full'), 'Clearing cache evicts downloaded full images');
  check(await ImageStore.has('cached-trade', 'before', 'thumb'), 'Clearing cache preserves downloaded thumbnails');
  check(await ImageStore.has('test-trade', 'before', 'full'), 'Clearing cache preserves the local original');
  await ImageStore.put('test-trade', 'before', image.fullBlob, image.thumbBlob);
  check(await ImageStore.has('test-trade', 'before', 'thumb'), 'Replacing a slot stores its new thumbnail');
  await ImageStore.remove('test-trade', 'before');
  check(!await ImageStore.has('test-trade', 'before', 'full'), 'Removing a slot removes its local full image');
  check(await ImageStore.has('test-trade', 'after', 'thumb'), 'Removing one slot preserves the other');
}

run().then(() => {
  output.dataset.status = 'pass';
  output.textContent = results.join('\n');
}).catch(error => {
  output.dataset.status = 'fail';
  output.textContent = [...results, error.stack || String(error)].join('\n');
});
