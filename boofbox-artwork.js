(() => {
  const hero = document.querySelector('#boofbox')
  const slides = [...hero.querySelectorAll('.art img')]
  const controls = hero.querySelector('.art-controls')
  const picks = [...controls.querySelectorAll('[aria-pressed]')]
  const playback = document.querySelector('#art-playback')
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
  let current = 0
  let playing = !reducedMotion.matches
  let timer

  function show(index) {
    slides[current].hidden = true
    picks[current].setAttribute('aria-pressed', 'false')
    current = index
    slides[current].hidden = false
    picks[current].setAttribute('aria-pressed', 'true')
  }

  function schedule() {
    clearTimeout(timer)
    if (playing && !document.hidden && !hero.hidden) {
      timer = setTimeout(() => {
        show((current + 1) % slides.length)
        schedule()
      }, 7000)
    }
  }

  function setPlaying(value) {
    playing = value
    playback.textContent = playing ? 'Pause' : 'Play'
    playback.setAttribute('aria-label', playing ? 'Pause artwork rotation' : 'Play artwork rotation')
    schedule()
  }

  picks.forEach((pick, index) => {
    pick.addEventListener('click', () => {
      show(index)
      setPlaying(false)
    })
  })

  playback.addEventListener('click', () => setPlaying(!playing))
  reducedMotion.addEventListener('change', () => setPlaying(!reducedMotion.matches))
  document.addEventListener('visibilitychange', schedule)
  new MutationObserver(schedule).observe(hero, {attributes: true, attributeFilter: ['hidden']})
  controls.hidden = false
  setPlaying(playing)
})()
