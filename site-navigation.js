(() => {
  const header = document.querySelector('.public-header');
  const toggle = header.querySelector('.menu-toggle');
  const nav = document.getElementById(toggle.getAttribute('aria-controls'));
  const mobile = matchMedia('(max-width: 999px)');
  function open(show) {
    header.dataset.menu = show ? 'open' : 'closed';
    toggle.setAttribute('aria-expanded', String(show));
  }
  toggle.addEventListener('click', () => open(header.dataset.menu === 'closed'));
  header.addEventListener('keydown', event => {
    if (event.key === 'Escape' && mobile.matches && header.dataset.menu === 'open') {
      open(false);
      toggle.focus();
    }
  });
  document.addEventListener('click', event => {
    if (mobile.matches && header.dataset.menu === 'open' && !header.contains(event.target)) open(false);
  });
  mobile.addEventListener('change', () => {
    if (mobile.matches && nav.contains(document.activeElement)) open(true);
    else {
      if (!mobile.matches && document.activeElement === toggle) nav.querySelector('a').focus();
      open(false);
    }
  });
  open(false);
})();
