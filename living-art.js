(() => {
  function refreshSky() {
    const hour = new Date().getHours();
    document.documentElement.dataset.sky = hour < 6 || hour >= 21 ? 'night'
      : hour < 9 ? 'dawn' : hour < 17 ? 'day' : 'dusk';
  }
  refreshSky();
  setInterval(refreshSky, 60_000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshSky();
  });
})();
