(() => {
  const el = id => document.getElementById('alerts-' + id);
  let send, timer, generation = 0, busy, enabled, feedbackEnabled, through;
  const when = seconds => new Date(seconds * 1000).toLocaleString();
  function display(data) {
    const unread = data.items.filter(i => i.unread).length;
    through = data.items[0]?.id || 0;
    enabled = data.enabled;
    feedbackEnabled = data.feedbackEnabled;
    el('feedback-phone').textContent = feedbackEnabled ? 'Turn off feedback alerts' : 'Enable feedback alerts';
    el('option').textContent = el('tab').textContent = unread ? 'Alerts (' + unread + ')' : 'Alerts';
    el('phone').textContent = enabled ? 'Turn off phone alerts' : 'Enable phone alerts';
    el('status').textContent = [
      data.sampled ? 'Last check ' + when(data.sampled) : 'Waiting for the first check',
      data.sampled && Date.now()/1000 - data.sampled > 180 ? 'Checks overdue' : '',
      enabled ? 'Other phone alerts on' : 'Other phone alerts off',
      feedbackEnabled ? 'Feedback alerts on' : 'Feedback alerts off', data.delivery,
      data.muted ? 'Maintenance active. Only access alerts go to your phone.' : ''
    ].filter(Boolean).join(' · ');
    el('items').replaceChildren(...data.items.map(item => {
      const row = document.createElement('article');
      const title = document.createElement(item.unread ? 'strong' : 'span');
      title.textContent = item.message;
      const detail = document.createElement('small');
      detail.textContent = (item.unread ? 'Unread · ' : '') + item.category + ' · ' + when(item.stamp);
      row.append(title, detail);
      return row;
    }));
    if (!through) el('items').textContent = 'No alerts yet.';
    el('read').disabled = !unread;
    el('phone').disabled = el('feedback-phone').disabled = false;
  }
  async function update(action='alerts-list', values={}) {
    if (!send || busy) return;
    busy = true;
    const turn = generation;
    clearTimeout(timer);
    for (const id of ['read','phone','feedback-phone','refresh']) el(id).disabled = true;
    try {
      const data = await send(action, values);
      if (turn === generation) display(data);
    } catch {
      if (turn === generation) el('status').textContent = 'Couldn’t confirm the latest alerts or settings. Refresh to check.';
    } finally {
      if (turn === generation) {
        busy = false;
        el('refresh').disabled = false;
        timer = setTimeout(() => update(), 60000);
      }
    }
  }
  function close() {
    generation++;
    clearTimeout(timer);
    send = undefined;
    busy = false;
    el('items').replaceChildren();
    el('status').textContent = '';
    el('option').textContent = el('tab').textContent = 'Alerts';
    el('phone').textContent = 'Phone alerts';
    el('feedback-phone').textContent = 'Feedback alerts';
    el('read').disabled = el('phone').disabled = el('feedback-phone').disabled = true;
  }
  el('read').onclick = () => update('alerts-read', {through});
  el('refresh').onclick = () => update();
  el('phone').onclick = () => {
    if (!enabled && !confirm('Send generic alerts to the Jarvis ntfy topic saved on this VPS? Anyone subscribed to that topic can see these reminders.')) return;
    update('alerts-phone', {enabled: !enabled});
  };
  el('feedback-phone').onclick = () => update('alerts-feedback-phone', {enabled: !feedbackEnabled});
  window.boofAlerts = {connect(api) { close(); send = api; update(); }, open: () => update(), close};
})();
