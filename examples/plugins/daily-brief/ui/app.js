const notes = document.querySelector('#notes');
const button = document.querySelector('#run');
const status = document.querySelector('#status');
const points = document.querySelector('#points');
const paint = (theme) => {
  document.documentElement.dataset.theme = theme;
};

// window.astral is provided by the host page. It is the only way to reach the
// signed-in account: every call runs a function this plugin exposes to the page.
const astral = window.astral;
astral.onTheme(paint);
astral.ready.then((info) => paint(info.theme));

button.addEventListener('click', async () => {
  const text = notes.value.trim();
  if (!text) {
    status.textContent = '先写一段笔记。';
    notes.focus();
    return;
  }
  button.disabled = true;
  status.textContent = '正在整理…';
  points.replaceChildren();
  try {
    const { text: result } = await astral.call('tidy', { text });
    status.textContent = '';
    for (const line of result.split('\n')) {
      const item = document.createElement('li');
      item.textContent = line;
      points.append(item);
    }
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
