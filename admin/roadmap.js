(() => {
  const panel = document.getElementById('roadmap-votes');
  const status = document.getElementById('roadmap-vote-status');
  const list = document.getElementById('roadmap-vote-items');
  let send;
  let generation = 0;

  async function load() {
    if (!send || !panel.open) return;
    const turn = ++generation;
    list.replaceChildren();
    status.textContent = 'Loading votes…';
    try {
      const result = await send('roadmap-votes');
      if (turn !== generation || !panel.open) return;
      list.replaceChildren(...result.items.map(item => {
        const row = document.createElement('li');
        row.textContent = `${item.title} · ${item.count} ${item.count === 1 ? 'vote' : 'votes'}`;
        return row;
      }));
      status.textContent = '';
    } catch (error) {
      if (turn === generation) status.textContent = error.message || 'Couldn’t load votes.';
    }
  }

  panel.addEventListener('toggle', load);
  document.getElementById('feedback-refresh').addEventListener('click', load);
  window.boofRoadmap = {
    connect(api) { send = api; load(); },
    close() {
      generation++;
      send = undefined;
      panel.open = false;
      list.replaceChildren();
      status.textContent = '';
    },
  };
})();
