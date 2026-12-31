(() => {
  const form = document.getElementById('public-feedback');
  const submit = form.querySelector('[type="submit"]');
  const result = document.getElementById('feedback-result');

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const data = Object.fromEntries(new FormData(form));
    if (!data.message.trim()) {
      result.textContent = 'Enter your feedback.';
      return;
    }
    const body = JSON.stringify(data);
    if (new TextEncoder().encode(body).length > 4096) {
      result.textContent = 'Shorten your feedback and try again.';
      return;
    }
    submit.disabled = true;
    result.textContent = 'Sending…';
    try {
      const response = await fetch('https://house.polecat-arctic.ts.net/boof-access/feedback', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        credentials: 'omit',
        redirect: 'error',
        body,
        signal: AbortSignal.timeout(15000)
      });
      const reply = await response.json();
      if (response.status === 201 && reply.saved === true) {
        form.reset();
        result.textContent = 'Feedback sent. Thanks for taking the time.';
      } else {
        result.textContent = reply.error || 'Couldn’t send feedback. Try again shortly.';
      }
    } catch {
      result.textContent = 'Couldn’t confirm delivery. Check your connection and try again.';
    } finally {
      submit.disabled = false;
    }
  });
  submit.disabled = false;
})();
