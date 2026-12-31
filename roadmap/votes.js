(() => {
  const key = 'boof-roadmap-voter';
  const buttons = [...document.querySelectorAll('[data-vote]')];
  const status = document.getElementById('vote-status');
  let voter;
  let busy = false;
  try {
    voter = localStorage.getItem(key);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(voter)) {
      voter = crypto.randomUUID();
      localStorage.setItem(key, voter);
    }
  } catch {
    status.textContent = 'Allow browser storage and reload to vote.';
    return;
  }

  function render(items) {
    const byId = new Map(items.map(item => [item.id, item]));
    for (const button of buttons) {
      const item = byId.get(button.dataset.vote);
      if (!item) continue;
      button.setAttribute('aria-pressed', String(item.voted));
      const count = button.parentElement.querySelector('[data-count]');
      count.hidden = false;
      count.textContent = `${item.count} ${item.count === 1 ? 'vote' : 'votes'}`;
    }
  }

  async function request(item, selected) {
    if (busy) return;
    busy = true;
    for (const button of buttons) button.setAttribute('aria-disabled', 'true');
    status.textContent = item ? 'Saving vote…' : 'Loading votes…';
    try {
      const response = await fetch('https://house.polecat-arctic.ts.net/boof-access/roadmap', {
        method: 'POST', credentials: 'omit', redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ voter, item, selected }),
        signal: AbortSignal.timeout(12000),
      });
      const data = await response.json();
      if (!response.ok) {
        status.textContent = data.error || 'Voting is unavailable. Try again shortly.';
        return;
      }
      render(data.items);
      status.textContent = item ? (selected ? 'Vote added.' : 'Vote removed.') : '';
    } catch {
      status.textContent = item ? 'Couldn’t confirm your vote. Try again or reload.'
        : 'Couldn’t load votes. Reload to try again.';
    } finally {
      busy = false;
      for (const button of buttons) {
        button.removeAttribute('aria-disabled');
        button.disabled = button.parentElement.querySelector('[data-count]').hidden;
      }
    }
  }

  for (const button of buttons) {
    button.addEventListener('click', () => request(button.dataset.vote, button.getAttribute('aria-pressed') !== 'true'));
  }
  request();
})();
