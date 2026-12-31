(() => {
  const el = id => document.getElementById('feedback-' + id);
  const tell = message => { el('notice').textContent = message; };
  const statuses = {new: 'New', reviewed: 'Reviewed', closed: 'Closed'};
  let send, session = 0, revision = 0, next, saving = false;
  const submit = el('form').querySelector('button[type="submit"]');

  function close() {
    session++;
    revision++;
    send = undefined;
    next = undefined;
    saving = false;
    submit.disabled = false;
    el('form').reset();
    el('entry').open = false;
    el('filter').value = '';
    el('items').replaceChildren();
    el('more').hidden = true;
    tell('');
  }

  function article(item) {
    const row = document.createElement('article');
    const title = document.createElement('strong');
    title.textContent = item.app;
    const metadata = document.createElement('p');
    metadata.textContent = [item.version, item.platform,
      item.source === 'public' ? 'Public form' : 'Manual entry',
      new Date(item.created * 1000).toLocaleString()].filter(Boolean).join(' · ');
    const message = document.createElement('p');
    message.className = 'feedback-message';
    message.textContent = item.message;
    const label = document.createElement('label');
    label.textContent = 'Status';
    const status = document.createElement('select');
    for (const [value, text] of Object.entries(statuses)) {
      status.add(new Option(text, value, false, value === item.status));
    }
    status.onchange = async () => {
      const turn = session;
      status.disabled = true;
      try {
        await send('feedback-status', {id: item.id, status: status.value});
        if (turn !== session) return;
        item.status = status.value;
        if (el('filter').value) await list();
        else tell('Status saved.');
      } catch (error) {
        if (turn === session) {
          status.value = item.status;
          tell(error.message);
        }
      } finally {
        status.disabled = false;
      }
    };
    label.append(status);
    row.append(title, metadata, message, label);
    return row;
  }

  async function list(before) {
    if (!send) return;
    const turn = ++revision;
    el('more').disabled = true;
    if (!before) {
      next = undefined;
      el('more').hidden = true;
      el('items').replaceChildren();
    }
    tell('Loading feedback…');
    try {
      const result = await send('feedback-list', {status: el('filter').value, before});
      if (turn !== revision) return;
      el('items').append(...result.items.map(article));
      next = result.next;
      el('more').hidden = !next;
      tell(result.items.length ? '' : 'No feedback here yet.');
    } catch (error) {
      if (turn === revision) tell(error.message);
    } finally {
      if (turn === revision) el('more').disabled = false;
    }
  }

  el('form').onsubmit = async event => {
    event.preventDefault();
    if (!send || saving) return;
    const fields = Object.fromEntries(new FormData(el('form')));
    if (new TextEncoder().encode(JSON.stringify(fields)).length > 3700) {
      return tell('Shorten the feedback and try again.');
    }
    const turn = session;
    saving = true;
    submit.disabled = true;
    try {
      await send('feedback-add', fields);
      if (turn !== session) return;
      el('form').reset();
      el('entry').open = false;
      el('filter').value = '';
      await list();
    } catch (error) {
      if (turn === session) tell(error.message);
    } finally {
      if (turn === session) {
        saving = false;
        submit.disabled = false;
      }
    }
  };

  el('filter').onchange = () => list();
  el('refresh').onclick = () => list();
  el('more').onclick = () => { if (next) list(next); };
  window.boofFeedback = {connect(api) { close(); send = api; }, open: () => list(), close};
})();
