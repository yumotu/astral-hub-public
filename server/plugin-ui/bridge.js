// Loaded automatically into every plugin page. window.astral is the only way
// a plugin page reaches the signed-in account: each call is carried by the
// host page, which runs the function and sends the result back.
(() => {
  if (window.astral) return;
  const themeListeners = [];
  const waiting = new Map();
  let sequence = 0;
  let connected = false;
  let timer = 0;
  let attempts = 0;
  // Set by the host on the script tag: the host ignores messages without it.
  const nonce = document.currentScript?.getAttribute('data-astral') ?? '';
  const send = (message) => parent.postMessage({ astral: 1, nonce, ...message }, '*');
  const ready = new Promise((resolve) => {
    addEventListener('message', (event) => {
      const message = event.data;
      if (event.source !== parent || !message || message.astral !== 1) return;
      if (message.kind === 'init') {
        connected = true;
        clearInterval(timer);
        resolve(message);
      } else if (message.kind === 'theme') for (const listener of themeListeners) listener(message.theme);
      else if (message.kind === 'result') {
        const waiter = waiting.get(message.id);
        if (!waiter) return;
        waiting.delete(message.id);
        if (message.ok) waiter.resolve(message.result);
        else
          waiter.reject(
            Object.assign(new Error(message.error?.message ?? '调用没有完成。'), {
              status: message.error?.status,
            }),
          );
      }
    });
    const announce = () => send({ kind: 'ready' });
    announce();
    timer = setInterval(() => (++attempts < 20 ? announce() : clearInterval(timer)), 500);
  });
  window.astral = {
    ready,
    call(fn, input) {
      return connected
        ? new Promise((resolve, reject) => {
            const id = ++sequence;
            waiting.set(id, { resolve, reject });
            send({ kind: 'call', id, fn, input: input ?? {} });
          })
        : Promise.reject(new Error('插件页面还没有连接到星屿。'));
    },
    onTheme(listener) {
      themeListeners.push(listener);
    },
  };
})();
