(() => {
  const el = id => document.getElementById('drop-' + id);
  const tell = text => { el('status').textContent = text; };
  const url = key => 'https://boof.life/drop/#' + key;
  let api, upload, pending, timer, generation = 0, revision = 0;
  const submit = el('send').querySelector('button');

  function close() {
    generation++;
    revision++;
    pending?.abort();
    clearTimeout(timer);
    api = upload = undefined;
    submit.disabled = false;
    el('send').reset();
    el('items').replaceChildren();
    tell('');
  }

  function row(item) {
    const article = document.createElement('article');
    const label = document.createElement('strong');
    label.style.overflowWrap = 'anywhere';
    label.textContent = item.name;
    const info = document.createElement('p');
    info.textContent = Math.ceil(item.size / 1024) + ' KiB · Expires ' + new Date(item.expires * 1000).toLocaleTimeString();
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
    actions.append(copy, link, remove);
    article.append(label, info, actions);
    return article;
  }

  async function list(key) {
    if (!api) return;
    const turn = ++revision;
    clearTimeout(timer);
    try {
      const result = await api(key ? 'drop-delete' : 'drop-list', key ? {key} : {});
      if (turn !== revision) return;
      const items = result.items;
      el('items').replaceChildren(...items.map(row));
      if (!items.length) tell('No active transfers.');
      else {
        tell(key ? 'Transfer removed.' : 'Open on another paired device or copy a link.');
        timer = setTimeout(() => list(), 30000);
      }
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
  window.boofDrop = {connect(send, transfer) { close(); api = send; upload = transfer; }, open: list, close};
})();
