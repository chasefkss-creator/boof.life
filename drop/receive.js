(async () => {
  const el = id => document.getElementById(id);
  window.addEventListener('hashchange', () => location.reload());
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  const key = location.hash.slice(1);
  if (self !== top) return;
  const tell = text => { el('message').textContent = text; };
  async function request(action) {
    const result = await fetch('https://house.polecat-arctic.ts.net/boof-access/drop', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, credentials: 'omit', redirect: 'error',
      body: JSON.stringify({action, key}), signal: AbortSignal.timeout(action === 'info' ? 15000 : 600000)
    });
    if (!result.ok) throw new Error((await result.json()).error || 'Transfer unavailable.');
    return result;
  }
  const keepFor = 10 * 60 * 1000;
  const imageTypes = {png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp'};
  const textExtensions = /^(txt|md|csv|tsv|log|json|xml|html?|css|js|yaml|yml|ini)$/;
  let item, objectUrl, previewUrl, receivedFile, previewType, expiresAt, expiryTimer;
  let leaving = false;
  let savedId;
  let database;

  function openDatabase() {
    if (database) return database;
    database = new Promise((resolve, reject) => {
      const request = indexedDB.open('boof-drop', 1);
      request.onupgradeneeded = () => {
        const files = request.result.createObjectStore('files');
        files.createIndex('expiry', 'expiresAt');
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return database;
  }

  async function withFiles(mode, operation) {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('files', mode);
      const request = operation(transaction.objectStore('files'));
      transaction.oncomplete = () => resolve(request?.result);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  function purgeExpired() {
    return withFiles('readwrite', files => {
      const scan = files.index('expiry').openCursor(IDBKeyRange.upperBound(Date.now()));
      scan.onsuccess = () => {
        const cursor = scan.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };
    });
  }

  function showExpired() {
    el('name').textContent = 'File expired';
    tell('This browser’s 10-minute copy has expired. Ask the sender for a new link.');
  }

  function clearFile() {
    clearTimeout(expiryTimer);
    el('remaining').hidden = true;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    objectUrl = previewUrl = receivedFile = undefined;
    el('save').removeAttribute('href');
    el('save').removeAttribute('download');
    el('preview-image').removeAttribute('src');
    el('preview-text').value = '';
    for (const id of ['save', 'view', 'preview', 'preview-image', 'preview-text']) el(id).hidden = true;
    el('view').setAttribute('aria-expanded', 'false');
  }

  function fileAvailable() {
    if (!objectUrl) return false;
    if (Date.now() < expiresAt) return true;
    clearFile();
    if (savedId) withFiles('readwrite', files => files.delete(savedId)).catch(() => {});
    showExpired();
    return false;
  }

  function checkExpiry() {
    clearTimeout(expiryTimer);
    if (!fileAvailable()) return;
    const milliseconds = Math.max(0, expiresAt - Date.now());
    const seconds = Math.ceil(milliseconds / 1000);
    const minutes = Math.floor(seconds / 60);
    el('remaining').textContent = minutes + ':' + String(seconds % 60).padStart(2, '0') + ' left';
    el('remaining').hidden = false;
    expiryTimer = setTimeout(checkExpiry, milliseconds % 1000 || 1000);
  }

  function displayFile({blob, name, expiresAt: deadline}) {
    el('name').textContent = name;
    const extension = name.split('.').pop().toLowerCase();
    receivedFile = blob;
    previewType = Object.hasOwn(imageTypes, extension) ? imageTypes[extension] :
      textExtensions.test(extension) ? 'text' : undefined;
    expiresAt = deadline;
    objectUrl = URL.createObjectURL(blob);
    el('save').href = objectUrl;
    el('save').download = name;
    el('save').hidden = false;
    el('view').hidden = !previewType;
    tell(previewType ? 'Available in this tab.' : 'Download to open this file type.');
    if (!savedId) tell(el('message').textContent + ' Browser storage is unavailable. Keep this page open.');
    checkExpiry();
  }

  el('save').onclick = event => {
    if (!fileAvailable()) event.preventDefault();
  };
  el('preview-image').onerror = () => {
    if (fileAvailable()) tell('This image could not be previewed. You can still download it.');
  };
  el('view').onclick = async () => {
    if (!fileAvailable()) return;
    const open = el('preview').hidden;
    el('preview').hidden = !open;
    el('view').setAttribute('aria-expanded', String(open));
    el('view').textContent = open ? 'Hide preview' : 'View file';
    if (!open) return;
    if (previewType === 'text') {
      const limit = 256 * 1024;
      const text = await receivedFile.slice(0, limit).text();
      if (!fileAvailable()) return;
      el('preview-text').value = text + (receivedFile.size > limit ? '\n\n[Preview truncated]' : '');
      el('preview-text').hidden = false;
    } else {
      if (!previewUrl) previewUrl = URL.createObjectURL(receivedFile.slice(0, receivedFile.size, previewType));
      el('preview-image').src = previewUrl;
      el('preview-image').hidden = false;
    }
  };
  window.addEventListener('focus', checkExpiry);
  document.addEventListener('visibilitychange', checkExpiry);
  purgeExpired().catch(() => {});
  if (!/^[\w-]{43}$/.test(key)) {
    savedId = history.state?.boofDropFile;
    if (!savedId) return;
    tell('Restoring file…');
    try {
      const record = await withFiles('readonly', files => files.get(savedId));
      if (leaving) return;
      if (!record || record.expiresAt <= Date.now()) return showExpired();
      displayFile(record);
    } catch {
      if (!leaving) tell('Couldn’t restore this file. Check browser storage or ask the sender for a new link.');
    }
    return;
  }
  try {
    tell('Checking link…');
    item = await (await request('info')).json();
    el('name').textContent = item.name;
    tell(Math.ceil(item.size / 1024) + ' KiB · Expires ' + new Date(item.expires * 1000).toLocaleTimeString()
      + '. Receiving uses this link once.');
    el('receive').hidden = false;
  } catch (error) { return tell(error.message); }
  el('receive').onclick = async () => {
    el('receive').disabled = true;
    tell('Receiving…');
    try {
      const blob = await (await request('receive')).blob();
      if (blob.size !== item.size) throw new Error('Incomplete transfer. Ask the sender for a fresh link.');
      if (leaving) return;
      el('receive').hidden = true;
      if (item.kind === 'text') {
        history.replaceState(null, '', location.pathname);
        el('text').value = await blob.text();
        el('text').hidden = el('copy').hidden = false;
        tell('Received. The link has been used.');
      } else {
        const record = {blob, name: item.name, expiresAt: Date.now() + keepFor};
        const id = crypto.randomUUID();
        // Store the ID before the write so a refresh can restore a completed write.
        history.replaceState({boofDropFile: id}, '', location.pathname);
        try {
          await withFiles('readwrite', files => files.put(record, id));
          savedId = id;
        } catch {
          if (!leaving) history.replaceState(null, '', location.pathname);
        }
        if (!leaving) displayFile(record);
      }
    } catch (error) { tell(error.message + ' If the link no longer works, ask the sender for a new one.'); el('receive').disabled = false; }
  };
  el('copy').onclick = async () => {
    try { await navigator.clipboard.writeText(el('text').value); tell('Text copied.'); }
    catch { el('text').select(); tell('Copy the selected text.'); }
  };
  window.addEventListener('pagehide', () => {
    leaving = true;
    clearFile();
    el('text').value = '';
  });
})();
