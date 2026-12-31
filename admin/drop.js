(() => {
  const el = id => document.getElementById('drop-' + id);
  const tell = text => { el('status').textContent = text; };
  const url = key => 'https://boof.life/drop/#' + key;
  let api, upload, download, pending, timer, countdown, generation = 0, revision = 0;
  const downloads = new Map();
  const submit = el('send').querySelector('button');

  function close() {
    generation++;
    revision++;
    pending?.abort();
    clearTimeout(timer);
    clearInterval(countdown);
    for (const controller of downloads.values()) controller.abort();
    downloads.clear();
    api = upload = download = undefined;
    submit.disabled = false;
    el('send').reset();
    el('items').replaceChildren();
    tell('');
  }

  async function saveFile(item, button) {
    if (!download || downloads.has(item.key)) return;
    const turn = generation;
    const controller = new AbortController();
    downloads.set(item.key, controller);
    const timeout = setTimeout(() => controller.abort(), 600000);
    button.disabled = true;
    tell('Downloading ' + item.name + '…');
    try {
      const blob = await download(item.key, controller.signal);
      if (turn !== generation) return;
      if (blob.size !== item.size) throw new Error('Incomplete download. Try again.');
      const link = document.createElement('a');
      const objectUrl = URL.createObjectURL(blob);
      link.href = objectUrl;
      link.download = item.name;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
      tell(item.name + ' is ready to save.');
    } catch (error) {
      if (turn === generation) tell(error.name === 'AbortError' ? 'Download timed out.' : error.message);
    } finally {
      clearTimeout(timeout);
      if (turn === generation) {
        downloads.delete(item.key);
        button.disabled = false;
      }
    }
  }

  function row(item) {
    const article = document.createElement('article');
    const label = document.createElement('strong');
    label.style.overflowWrap = 'anywhere';
    label.textContent = item.name;
    const info = document.createElement('p');
    info.append(Math.ceil(item.size / 1024) + ' KiB · ');
    const remaining = document.createElement('time');
    const expiresAt = item.expires * 1000;
    remaining.dateTime = new Date(expiresAt).toISOString();
    remaining.title = 'Expires at ' + new Date(expiresAt).toLocaleTimeString();
    info.append(remaining);
    const actions = document.createElement('div');
    actions.className = 'actions';
    const copy = document.createElement('button');
    copy.textContent = 'Copy link';
    const link = document.createElement('a');
    link.className = 'button';
    link.href = url(item.key);
    link.target = '_blank';
    link.rel = 'noreferrer';
    link.textContent = 'Open transfer';
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(link.href);
        tell('One-time link copied.');
      } catch { tell('Press and hold Open transfer to copy the link.'); }
    };
    const remove = document.createElement('button');
    remove.textContent = 'Remove';
    remove.onclick = () => {
      if (confirm('Remove this transfer and invalidate its link?')) list(item.key);
    };
    const save = document.createElement('button');
    save.textContent = 'Download';
    save.className = 'primary';
    save.onclick = () => saveFile(item, save);
    actions.append(save);
    if (!item.linkUsed) actions.append(copy, link);
    actions.append(remove);
    article.append(label, info, actions);
    return {article, remaining, expiresAt};
  }

  function showItems(items) {
    clearInterval(countdown);
    const rows = items.map(row);
    el('items').replaceChildren(...rows.map(({article}) => article));

    function tick() {
      const now = Date.now();
      let expired = false;
      for (const {article, remaining, expiresAt} of rows) {
        if (!article.parentNode) continue;
        const seconds = Math.ceil((expiresAt - now) / 1000);
        if (seconds <= 0) {
          article.remove();
          expired = true;
        } else {
          const minutes = Math.floor(seconds / 60);
          remaining.textContent = minutes + ':' + String(seconds % 60).padStart(2, '0') + ' left';
        }
      }
      if (!el('items').childElementCount) {
        clearInterval(countdown);
        if (expired) tell('No active transfers.');
        return false;
      }
      return true;
    }

    if (tick()) countdown = setInterval(tick, 1000);
  }

  async function list(key) {
    if (!api) return;
    const turn = ++revision;
    clearTimeout(timer);
    try {
      const result = await api(key ? 'drop-delete' : 'drop-list', key ? {key} : {});
      if (turn !== revision) return;
      const items = result.items.filter(item => item.expires * 1000 > Date.now());
      showItems(items);
      if (!items.length) tell('No active transfers.');
      else tell(key ? 'File removed.' : 'Available on your signed-in devices until the time shown.');
      const nextExpiry = Math.min(...items.map(item => item.expires * 1000));
      timer = setTimeout(() => list(), Math.max(1000, Math.min(15000, nextExpiry - Date.now())));
    } catch {
      if (turn === revision) {
        tell('Couldn’t refresh transfers. Retrying in 30 seconds.');
        timer = setTimeout(() => list(), 30000);
      }
    }
  }

  el('send').onsubmit = async event => {
    event.preventDefault();
    if (!upload || submit.disabled) return;
    const file = el('file').files[0];
    const text = el('text').value;
    if (Boolean(file) === Boolean(text)) return tell('Choose one file or paste text.');
    const source = file || new File([text], 'Clipboard.txt', {type:'text/plain'});
    if (!source.size || source.size > (file ? 32 * 1024 * 1024 : 65536)) return tell('Check the transfer size.');
    const turn = generation;
    pending = new AbortController();
    const controller = pending;
    const timeout = setTimeout(() => controller.abort(), 600000);
    submit.disabled = true;
    tell('Uploading…');
    try {
      await upload(source, file ? 'file' : 'text', pending.signal);
      if (turn !== generation) return;
      el('send').reset();
      await list();
    } catch (error) {
      if (turn === generation) {
        const reason = error.name === 'AbortError' ? 'Upload timed out.' :
          error instanceof TypeError ? 'Check your connection and sign-in.' : error.message;
        tell(reason + ' Refresh before retrying.');
      }
    } finally {
      clearTimeout(timeout);
      if (turn === generation) submit.disabled = false;
    }
  };
  el('refresh').onclick = () => list();
  window.boofDrop = {connect(send, transfer, fetchFile) { close(); api = send; upload = transfer; download = fetchFile; }, open: list, close};
})();
