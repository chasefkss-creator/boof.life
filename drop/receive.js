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
  let item, objectUrl;
  try {
    tell('Checking link…');
    item = await (await request('info')).json();
    el('name').textContent = item.name;
    el('name').style.overflowWrap = 'anywhere';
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
      history.replaceState(null, '', location.pathname);
      el('receive').hidden = true;
      if (item.kind === 'text') {
        el('text').value = await blob.text();
        el('text').hidden = el('copy').hidden = false;
      } else {
        objectUrl = URL.createObjectURL(blob);
        el('save').href = objectUrl;
        el('save').download = item.name;
        el('save').hidden = false;
        el('save').click();
      }
      tell('Received. The link has been used.');
    } catch (error) { tell(error.message + ' If the link no longer works, ask the sender for a new one.'); el('receive').disabled = false; }
  };
  el('copy').onclick = async () => {
    try { await navigator.clipboard.writeText(el('text').value); tell('Text copied.'); }
    catch { el('text').select(); tell('Copy the selected text.'); }
  };
  window.addEventListener('pagehide', () => {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    el('text').value = '';
  });
})();
