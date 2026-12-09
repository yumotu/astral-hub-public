import { z } from 'zod';

const notificationSchema = z.object({
  id: z.number().int().min(-2147483648).max(-1),
  at: z.number().int().nonnegative(),
  title: z.string().min(1).max(160),
  body: z.string().min(1).max(160),
}).strict();
const idSchema = z.number().int().min(-2147483648).max(-1);
const channel = { id: 'astral-tasks', name: '星屿任务通知', importance: 4, visibility: 0, vibration: true };

export function createAndroidAgendaReminderAdapter(plugin, { now = Date.now } = {}) {
  return {
    async permissions() {
      const [display, exact] = await Promise.all([plugin.checkPermissions(), plugin.checkExactNotificationSetting()]);
      return { display: display.display, exact: exact.exact_alarm };
    },
    async requestDisplay() {
      return (await plugin.requestPermissions()).display;
    },
    async openExactSettings() {
      return (await plugin.changeExactNotificationSetting()).exact_alarm;
    },
    async schedule(input) {
      const notification = notificationSchema.parse(input);
      if (notification.at <= now()) throw new Error('提醒时间已过，请重新同步。');
      if ((await plugin.checkPermissions()).display !== 'granted') throw new Error('通知权限未开启。');
      await plugin.createChannel(channel);
      const channels = await plugin.listChannels();
      if (channels.channels.find((value) => value.id === channel.id)?.importance === 0) throw new Error('星屿任务通知类别已关闭。');
      if (notification.at <= now()) throw new Error('提醒时间已过，请重新同步。');
      const result = await plugin.schedule({ notifications: [{
        id: notification.id,
        title: notification.title,
        body: notification.body,
        channelId: channel.id,
        smallIcon: 'ic_stat_astral',
        largeIcon: 'ic_notification_astral',
        iconColor: '#5263e7',
        schedule: { at: new Date(notification.at), allowWhileIdle: true },
      }] });
      if (!result.notifications?.some((value) => value.id === notification.id)) throw new Error('系统没有确认提醒登记。');
    },
    async cancel({ id }) {
      await plugin.cancel({ notifications: [{ id: idSchema.parse(id) }] });
    },
  };
}
