// Host side of the plugin page protocol. A plugin page runs in a frame with an
// opaque origin, so its messages cannot be recognised by origin: they are
// matched to the frame element and to the nonce of the page the host opened.
// A document the plugin page navigates to has neither, so it is ignored. Only
// functions the plugin exposes to the page are run, on behalf of the account.
const limits = { pending: 4, perMinute: 60, idLength: 64 };
const problem = (status, message) => Object.assign(new Error(message), { status });

export function createPluginUIHost({ frame, describe, run, nonce, target = globalThis, now = Date.now }) {
  const calls = [];
  const pending = new Set();

  function listener(event) {
    const element = frame();
    const message = event.data;
    if (!element || !message || message.astral !== 1 || message.nonce !== nonce) return;
    const source = element.contentWindow;
    if (!source || event.source !== source) return;
    if (message.kind === 'ready') {
      const info = describe();
      if (info) source.postMessage({ astral: 1, kind: 'init', ...info }, '*');
      return;
    }
    if (message.kind !== 'call') return;
    const reply = (value) =>
      source.postMessage({ astral: 1, kind: 'result', id: message.id, ...value }, '*');
    let id;
    let fn;
    try {
      id = message.id;
      if (!(typeof id === 'number' || typeof id === 'string') || String(id).length > limits.idLength) return;
      if (pending.has(id)) return;
      fn = describe()?.functions.find((item) => item.id === message.fn);
      if (!fn) throw problem(404, '这个功能不存在，或者不能在插件页运行。');
      const input = message.input;
      if (!input || typeof input !== 'object' || Array.isArray(input))
        throw problem(400, '传给插件功能的参数不正确。');
      const minute = now() - 60000;
      while (calls.length && calls[0] < minute) calls.shift();
      if (pending.size >= limits.pending || calls.length >= limits.perMinute)
        throw problem(429, '插件页面的请求过多，请稍后再试。');
    } catch (error) {
      reply({ ok: false, error: { message: error.message, status: error.status } });
      return;
    }
    pending.add(id);
    calls.push(now());
    run(fn.id, message.input).then(
      (result) => reply({ ok: true, result }),
      (error) =>
        reply({
          ok: false,
          error: {
            message: String(error?.message ?? error).slice(0, 500),
            status: Number.isInteger(error?.status) ? error.status : undefined,
          },
        }),
    ).finally(() => pending.delete(id));
  }

  target.addEventListener('message', listener);
  return {
    theme(value) {
      frame()?.contentWindow?.postMessage({ astral: 1, kind: 'theme', theme: value }, '*');
    },
    detach() {
      target.removeEventListener('message', listener);
    },
  };
}
