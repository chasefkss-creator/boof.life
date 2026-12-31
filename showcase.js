// Downloads and Support list their sections as rows and show one at a time.
// Without this script every section stays visible and the rows are plain anchors.
(() => {
  const box = document.querySelector('[data-disclosure]');
  if (!box) return;
  const sections = [...box.querySelectorAll(':scope > section[id]')];
  const index = document.querySelector('[data-disclosure-index]');
  const back = document.querySelector('[data-disclosure-back]');
  const art = document.querySelector('.heading-art');
  const listArt = art.getAttribute('src');
  let listScroll = 0;

  function show() {
    const target = document.getElementById(location.hash.slice(1));
    const section = target && sections.find(item => item.contains(target));
    for (const item of sections) item.hidden = item !== section;
    index.hidden = Boolean(section);
    back.hidden = !section;
    document.body.classList.toggle('detail', Boolean(section));
    art.src = section ? section.dataset.art : listArt;
    return section ? target : null;
  }

  function navigate() {
    const fromList = !index.hidden;
    const position = scrollY;
    const target = show();
    if (target) {
      if (fromList) listScroll = position;
      target.scrollIntoView();
    } else if (!fromList) {
      scrollTo(0, listScroll);
    }
  }

  index.addEventListener('click', event => {
    if (event.target.closest('a[href^="#"]')) listScroll = scrollY;
  });
  back.addEventListener('click', event => {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    history.pushState(null, '', location.pathname + location.search);
    show();
    scrollTo(0, listScroll);
  });
  addEventListener('hashchange', navigate);
  const first = show();
  // Scroll after the deferred menu script has set the header height.
  if (first) addEventListener('DOMContentLoaded', () => first.scrollIntoView());
})();
