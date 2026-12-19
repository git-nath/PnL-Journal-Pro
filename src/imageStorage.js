import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { flattenImage } from './annotations.js';

const DB_NAME = 'pnl-journal-images';
const STORE_NAME = 'images';
const MAX_IMAGE_BYTES = 250 * 1024;
const MAX_THUMB_BYTES = 40 * 1024;
let dbPromise;
const objectUrls = new Map();
const annotatedJobs = new Map();

const safeName = value => encodeURIComponent(String(value));
const imageKey = (ticket, slot, kind) => `${String(ticket)}:${slot}:${kind}`;
const fileExtension = mime => mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : 'webp';

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) return reject(new Error('Local image storage is unavailable.'));
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open local image storage.'));
  });
  return dbPromise;
}

async function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Local image storage failed.'));
  });
}

async function readRecord(key) {
  const db = await openDb();
  return requestResult(db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(key));
}

async function writeRecord(record) {
  const db = await openDb();
  return requestResult(db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).put(record));
}

async function allRecords() {
  const db = await openDb();
  return requestResult(db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAll());
}

function blobToBase64(blob) {
  return blob.arrayBuffer().then(buffer => {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  });
}

function base64ToBlob(value, mime) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime || 'image/webp' });
}

async function writeFileRecord(record, blob) {
  if (!Capacitor.isNativePlatform()) {
    await writeRecord({ ...record, blob });
    return;
  }
  const path = record.path;
  await Filesystem.writeFile({
    path,
    data: await blobToBase64(blob),
    directory: Directory.Data,
    recursive: true,
  });
  try {
    await writeRecord({ ...record, blob: undefined });
  } catch (error) {
    try { await Filesystem.deleteFile({ path, directory: Directory.Data }); } catch (_) {}
    throw error;
  }
}

async function removeRecord(record) {
  if (!record) return;
  const url = objectUrls.get(record.key);
  if (url) URL.revokeObjectURL(url);
  objectUrls.delete(record.key);
  if (Capacitor.isNativePlatform() && record.path) {
    try { await Filesystem.deleteFile({ path: record.path, directory: Directory.Data }); } catch (_) {}
  }
  const db = await openDb();
  await requestResult(db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).delete(record.key));
}

async function encodeCanvas(canvas, preferredMime, startQuality, maxBytes) {
  const qualities = [startQuality, 0.64, 0.55, 0.46, 0.36, 0.28, 0.20, 0.14, 0.08];
  for (const quality of [...new Set(qualities.filter(value => value <= startQuality))]) {
    const blob = await new Promise(resolve => canvas.toBlob(resolve, preferredMime, quality));
    if (!blob) throw new Error('This image could not be compressed. Try another photo.');
    if (blob.type === preferredMime && blob.size <= maxBytes) return blob;
    if (blob.type !== preferredMime && preferredMime === 'image/webp') {
      return encodeCanvas(canvas, 'image/jpeg', startQuality, maxBytes);
    }
    if (blob.type === preferredMime && blob.size <= maxBytes) return blob;
    if (preferredMime === 'image/jpeg' && blob.type !== preferredMime) {
      throw new Error('This device cannot encode the screenshot as WebP or JPEG.');
    }
  }
  throw new Error('This photo is too large to store safely. Choose a smaller image.');
}

async function createCanvas(bitmap, longestSide) {
  const ratio = Math.min(1, longestSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * ratio));
  const height = Math.max(1, Math.round(bitmap.height * ratio));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('Image compression is unavailable on this device.');
  context.drawImage(bitmap, 0, 0, width, height);
  return { canvas, width, height };
}

async function decodeImage(sourceBlob) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(sourceBlob, { imageOrientation: 'from-image' }); }
    catch (_) {
      try { return await createImageBitmap(sourceBlob); } catch (_) {}
    }
  }
  const url = URL.createObjectURL(sourceBlob);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error('This photo could not be opened.'));
      image.src = url;
    });
    return image;
  } finally { URL.revokeObjectURL(url); }
}

export async function compressImage(sourceBlob) {
  let bitmap;
  try {
    bitmap = await decodeImage(sourceBlob);
    const dimensions = { width: bitmap.width, height: bitmap.height };
    const fullCanvas = await createCanvas(bitmap, 1280);
    const fullBlob = await encodeCanvas(fullCanvas.canvas, 'image/webp', 0.72, MAX_IMAGE_BYTES);
    const thumbCanvas = await createCanvas(bitmap, 320);
    const thumbBlob = await encodeCanvas(thumbCanvas.canvas, fullBlob.type, 0.6, MAX_THUMB_BYTES);
    return {
      fullBlob,
      thumbBlob,
      mime: fullBlob.type,
      width: fullCanvas.width,
      height: fullCanvas.height,
      sourceWidth: dimensions.width,
      sourceHeight: dimensions.height,
    };
  } finally {
    bitmap?.close?.();
  }
}

export const ImageStore = {
  async put(ticket, slot, fullBlob, thumbBlob, info = {}) {
    if (!['before', 'after'].includes(slot)) throw new Error('Unknown screenshot slot.');
    const previous = [];
    for (const kind of ['full', 'thumb']) {
      const record = await readRecord(imageKey(ticket, slot, kind));
      if (record) {
        const blob = await this.getBlob(ticket, slot, kind);
        if (blob) previous.push({ record, blob });
      }
    }
    await this.remove(ticket, slot);
    const encodedTicket = safeName(ticket);
    const updatedAt = Number(info.updatedAt) || Date.now();
    const entries = [
      { kind: 'full', blob: fullBlob },
      { kind: 'thumb', blob: thumbBlob },
    ];
    try {
      for (const { kind, blob } of entries) {
        const key = imageKey(ticket, slot, kind);
        const extension = fileExtension(blob.type);
        const filename = kind === 'thumb' ? `${slot}_thumb.${extension}` : `${slot}.${extension}`;
        const path = `screenshots/${encodedTicket}/${filename}`;
        await writeFileRecord({
          key, ticket: String(ticket), slot, kind, path,
          mime: blob.type || 'image/webp', bytes: blob.size,
          cache: false, uploaded: false, updatedAt, lastAccess: updatedAt,
        }, blob);
      }
    } catch (error) {
      await this.remove(ticket, slot);
      for (const { record, blob } of previous) {
        try { await writeFileRecord(record, blob); } catch (_) {}
      }
      throw error;
    }
    return { bytes: fullBlob.size, thumbBytes: thumbBlob.size };
  },

  async putDownloaded(ticket, slot, kind, blob, info = {}) {
    const key = imageKey(ticket, slot, kind);
    const previous = await readRecord(key);
    if (previous) await removeRecord(previous);
    const extension = fileExtension(blob.type);
    const filename = kind === 'thumb' ? `${slot}_thumb.${extension}` : `${slot}.${extension}`;
    const path = `screenshots/${safeName(ticket)}/${filename}`;
    await writeFileRecord({
      key, ticket: String(ticket), slot, kind, path,
      mime: blob.type || 'image/webp', bytes: blob.size,
      cache: kind === 'full', uploaded: true,
      updatedAt: Number(info.updatedAt) || Date.now(), lastAccess: Date.now(),
    }, blob);
  },

  async getBlob(ticket, slot, kind, version) {
    const key = imageKey(ticket, slot, kind);
    const record = await readRecord(key);
    if (!record || version != null && Number(record.updatedAt) !== Number(version)) return null;
    record.lastAccess = Date.now();
    await writeRecord(record);
    if (!Capacitor.isNativePlatform()) return record.blob || null;
    const result = await Filesystem.readFile({ path: record.path, directory: Directory.Data });
    return base64ToBlob(result.data, record.mime);
  },

  async getUrl(ticket, slot, kind, version) {
    const key = imageKey(ticket, slot, kind);
    const record = await readRecord(key);
    if (!record || version != null && Number(record.updatedAt) !== Number(version)) return null;
    const cachedUrl = objectUrls.get(key);
    if (cachedUrl) return cachedUrl;
    const blob = await this.getBlob(ticket, slot, kind, version);
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    objectUrls.set(key, url);
    return url;
  },

  getThumbUrl(ticket, slot, version) { return this.getUrl(ticket, slot, 'thumb', version); },
  getFullUrl(ticket, slot, version) { return this.getUrl(ticket, slot, 'full', version); },
  getFullBlob(ticket, slot, version) { return this.getBlob(ticket, slot, 'full', version); },

  // Annotated previews are local caches. Uploads only read full and thumb.
  async getAnnotatedThumbUrl(ticket, slot, annotations, imageVersion) {
    if (!annotations?.items?.length) return this.getThumbUrl(ticket, slot, imageVersion);
    const key = imageKey(ticket, slot, 'annotated');
    const version = String(imageVersion || 0) + ':' + String(annotations.updatedAt || 0);
    const record = await readRecord(key);
    if (record?.version === version) return this.getUrl(ticket, slot, 'annotated');
    const previous = annotatedJobs.get(key);
    if (!previous || previous.version !== version) {
      const job = (async () => {
        if (previous) { try { await previous.promise; } catch (_) {} }
        const source = await readRecord(imageKey(ticket, slot, 'thumb'));
        if (!source || Number(source.updatedAt) !== Number(imageVersion)) return null;
        const thumb = await this.getBlob(ticket, slot, 'thumb');
        if (!thumb) return null;
        const blob = await flattenImage(thumb, annotations.items);
        const latest = await readRecord(imageKey(ticket, slot, 'thumb'));
        if (!latest || Number(latest.updatedAt) !== Number(imageVersion)) return null;
        const old = await readRecord(key);
        if (old) await removeRecord(old);
        const path = 'screenshots/' + safeName(ticket) + '/' + slot + '_thumb_annotated.webp';
        await writeFileRecord({ key, ticket: String(ticket), slot, kind: 'annotated', path,
          mime: blob.type, bytes: blob.size, version, cache: true, updatedAt: Date.now(), lastAccess: Date.now() }, blob);
        return this.getUrl(ticket, slot, 'annotated');
      })().finally(() => { if (annotatedJobs.get(key)?.promise === job) annotatedJobs.delete(key); });
      annotatedJobs.set(key, { version, promise: job });
    }
    return annotatedJobs.get(key).promise;
  },

  async has(ticket, slot, kind) { return !!(await readRecord(imageKey(ticket, slot, kind))); },
  async hasVersion(ticket, slot, kind, version) {
    const record = await readRecord(imageKey(ticket, slot, kind));
    return !!record && Number(record.updatedAt) === Number(version);
  },

  async markUploaded(ticket, slot) {
    for (const kind of ['full', 'thumb']) {
      const key = imageKey(ticket, slot, kind), record = await readRecord(key);
      if (record) { record.uploaded = true; await writeRecord(record); }
    }
  },

  async remove(ticket, slot) {
    const records = await Promise.all(['full', 'thumb', 'annotated'].map(kind => readRecord(imageKey(ticket, slot, kind))));
    await Promise.all(records.filter(Boolean).map(removeRecord));
  },

  async removeAll() { for (const record of await allRecords()) await removeRecord(record); },

  async records() { return allRecords(); },

  async stats() {
    const records = await allRecords();
    const full = records.filter(record => record.kind === 'full');
    return {
      images: full.length,
      bytes: records.reduce((sum, record) => sum + (Number(record.bytes) || 0), 0),
      cacheBytes: full.filter(record => record.cache).reduce((sum, record) => sum + (Number(record.bytes) || 0), 0),
    };
  },

  async evictCache(maxBytes = Infinity) {
    const cached = (await allRecords()).filter(record => record.kind === 'full' && record.cache);
    cached.sort((a, b) => (Number(a.lastAccess) || 0) - (Number(b.lastAccess) || 0));
    let size = cached.reduce((sum, record) => sum + (Number(record.bytes) || 0), 0);
    let removed = 0;
    for (const record of cached) {
      if (size <= maxBytes) break;
      size -= Number(record.bytes) || 0;
      await removeRecord(record);
      removed++;
    }
    return removed;
  },
};
