export function installShareBridge() {
  let callback;
  const notificationCalls = [];
  const notifications = {
    checkPermissions: { display: 'prompt', sound: 'prompt' },
    checkExactNotificationSetting: { exact_alarm: 'denied' },
    getPending: { notifications: [] },
    getDeliveredNotifications: { notifications: [] },
    listChannels: { channels: [] },
    requestPermissions: { display: 'denied', sound: 'denied' },
    schedule: { notifications: [] },
  };
  window.androidBridge = {};
  window.Capacitor = {
    PluginHeaders: [{ name: 'AstralEntry', methods: [
      { name: 'addListener', rtype: 'callback' },
      { name: 'removeListener', rtype: 'callback' },
    ] }, {
      name: 'LocalNotifications',
      methods: [
        { name: 'addListener', rtype: 'callback' },
        { name: 'removeListener', rtype: 'callback' },
        ...Object.keys(notifications).map(name => ({ name, rtype: 'promise' })),
      ],
    }],
    nativeCallback(plugin, method, _options, receive) {
      if (plugin === 'AstralEntry' && method === 'addListener') callback = receive;
      return Promise.resolve('share-entry-listener');
    },
    nativePromise(plugin, method) {
      if (plugin === 'LocalNotifications') {
        notificationCalls.push(method);
        return Promise.resolve(notifications[method]);
      }
      return Promise.resolve({});
    },
  };
  window.captureDeliveryBridge = {
    notificationCalls,
    ready: () => typeof callback === 'function',
    share: (id, value) => callback({ deliveryId: id, draft: { source: 'share', text: value } }),
  };
}
