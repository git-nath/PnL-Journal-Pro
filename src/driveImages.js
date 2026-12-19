const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';

function safeTicket(ticket) {
  return String(ticket).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 120) || 'trade';
}
const extensionFor = mime => mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : 'webp';

async function checkedFetch(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const error = new Error(`Google Drive request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return response;
}

async function uploadFile(accessToken, name, blob) {
  const boundary = `pnljournal_${crypto.randomUUID().replace(/-/g, '')}`;
  const metadata = { name, parents: ['appDataFolder'], mimeType: blob.type || 'image/webp' };
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
    JSON.stringify(metadata),
    `\r\n--${boundary}\r\nContent-Type: ${metadata.mimeType}\r\n\r\n`,
    blob,
    `\r\n--${boundary}--`,
  ], { type: `multipart/related; boundary=${boundary}` });
  const response = await checkedFetch(`${UPLOAD_API}/files?uploadType=multipart&fields=id,name,size,mimeType`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body,
  });
  return response.json();
}

export async function uploadScreenshot(accessToken, ticket, slot, fullBlob, thumbBlob) {
  const base = `${safeTicket(ticket)}_${slot}`;
  let full;
  try {
    full = await uploadFile(accessToken, `${base}.${extensionFor(fullBlob.type)}`, fullBlob);
    const thumb = await uploadFile(accessToken, `${base}_t.${extensionFor(thumbBlob.type)}`, thumbBlob);
    return { driveFileId: full.id, driveThumbId: thumb.id };
  } catch (error) {
    if (full?.id) await deleteDriveFiles(accessToken, [full.id]).catch(() => {});
    throw error;
  }
}

export async function deleteDriveFiles(accessToken, fileIds) {
  for (const id of [...new Set((fileIds || []).filter(Boolean))]) {
    const response = await fetch(`${API}/files/${encodeURIComponent(id)}`, {
      method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok && response.status !== 404) {
      const error = new Error(`Could not delete a Google Drive image (${response.status}).`);
      error.status = response.status;
      throw error;
    }
  }
}

export async function downloadDriveFile(accessToken, fileId, mime = 'image/webp') {
  const response = await checkedFetch(`${API}/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const blob = await response.blob();
  return blob.type?.startsWith('image/') ? blob : new Blob([blob], { type: mime });
}

export async function listAppDataFiles(accessToken) {
  const url = new URL(`${API}/files`);
  url.searchParams.set('spaces', 'appDataFolder');
  url.searchParams.set('pageSize', '1000');
  url.searchParams.set('fields', 'nextPageToken,files(id,name,mimeType,size)');
  const files = [];
  do {
    const response = await checkedFetch(url.toString(), { headers: { Authorization: `Bearer ${accessToken}` } });
    const page = await response.json();
    files.push(...(page.files || []));
    if (page.nextPageToken) url.searchParams.set('pageToken', page.nextPageToken);
    else url.searchParams.delete('pageToken');
  } while (url.searchParams.has('pageToken'));
  return files;
}
