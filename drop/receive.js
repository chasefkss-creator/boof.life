(async () => {
  const el = id => document.getElementById(id);
  window.addEventListener('hashchange', () => location.reload());
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  const key = location.hash.slice(1);
  if (!/^[\w-]{43}$/.test(key) || self !== top) return;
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

  function clearFile() {
    clearTimeout(expiryTimer);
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
    el('name').textContent = 'File expired';
    tell('This browser’s 10-minute copy has expired. Ask the sender for a new link.');
    return false;
  }

  function checkExpiry() {
    if (fileAvailable()) expiryTimer = setTimeout(checkExpiry, expiresAt - Date.now());
  }

  function keepFile(blob) {
    const extension = item.name.split('.').pop().toLowerCase();
    receivedFile = blob;
    previewType = Object.hasOwn(imageTypes, extension) ? imageTypes[extension] :
      textExtensions.test(extension) ? 'text' : undefined;
    expiresAt = Date.now() + keepFor;
    objectUrl = URL.createObjectURL(blob);
    el('save').href = objectUrl;
    el('save').download = item.name;
    el('save').hidden = false;
    el('view').hidden = !previewType;
    tell('Available in this tab until ' + new Date(expiresAt).toLocaleTimeString() + '.'
      + (previewType ? '' : ' Download to open this file type.'));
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
  window.addEventListener('focus', fileAvailable);
  document.addEventListener('visibilitychange', fileAvailable);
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
      history.replaceState(null, '', location.pathname);
      el('receive').hidden = true;
      if (item.kind === 'text') {
        el('text').value = await blob.text();
        el('text').hidden = el('copy').hidden = false;
        tell('Received. The link has been used.');
      } else {
        keepFile(blob);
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
