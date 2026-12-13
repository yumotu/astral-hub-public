// The simulated phone. Listeners follow the Android bridge: the callback is stored under an id
// and results arrive through window.Capacitor.fromNative.
export const install = function install() {
  const others = {
    AppAppearance: { setTheme: {}, openNotificationSettings: {} },
    AstralMailLinks: { open: { opened: true } },
    AstralSpeech: { available: { available: false } },
    AppUpdates: { status: { state: 'idle', received: 0, total: 0 }, download: { ready: false }, install: { opened: true } },
    LocalNotifications: {
      checkPermissions: { display: 'prompt', sound: 'prompt' }, requestPermissions: { display: 'granted', sound: 'granted' },
      listChannels: { channels: [] }, getDeliveredNotifications: { notifications: [] }, createChannel: {}, schedule: { notifications: [] },
    },
    Geolocation: { requestPermissions: { location: 'prompt', coarseLocation: 'prompt' } },
  };
  // Listener methods carry their callback; the others answer through a promise.
  const header = (name, methods) => ({
    name,
    jsName: name,
    methods: ['addListener', 'removeListener', ...methods].map((m) => ({
      name: m,
      rtype: m === 'addListener' || m === 'removeListener' ? 'callback' : 'promise',
    })),
  });
  const callbacks = new Map(),
    entryCallbacks = [],
    calls = [];
  let next = 0;
  const fromNative = (result) => {
    const callback = callbacks.get(result.callbackId);
    if (callback) callback(result.result);
  };
  const nativeCallback = (plugin, method, options, callback) => {
    const id = String(++next);
    callbacks.set(id, callback);
    calls.push([plugin, method, 'callback', typeof callback]);
    if (plugin === 'AstralEntry' && method === 'addListener') {
      entryCallbacks.push(id);
      // What the system handed over before the app was running arrives once the app listens.
      const kept = (window.__entryKept || []).splice(0);
      setTimeout(
        () => kept.forEach((event) => fromNative({ callbackId: id, success: true, result: event })),
        0,
      );
    }
    return Promise.resolve(id);
  };
  const nativePromise = (plugin, method, options, callback) => {
    calls.push([plugin, method, 'promise', typeof callback]);
    if (method === 'addListener' || method === 'removeListener') return Promise.resolve('callback-1');
    const answer = others[plugin]?.[method];
    return answer === undefined ? Promise.resolve({}) : Promise.resolve(structuredClone(answer));
  };
  window.androidBridge = {};
  window.Capacitor = {
    PluginHeaders: [
      header('AstralEntry', []),
      ...Object.entries(others).map(([name, methods]) => header(name, Object.keys(methods))),
    ],
    nativePromise,
    nativeCallback,
    fromNative,
  };
  window.shareBridge = {
    calls,
    emit: (event) => {
      if (!entryCallbacks.length) throw new Error('the app is not listening for entries');
      for (const id of [...entryCallbacks])
        fromNative({ callbackId: id, success: true, result: structuredClone(event) });
    },
  };
};
