import { z } from 'zod';

const reminderItemSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(['event', 'todo']),
  title: z.string().min(1).max(160),
  date: z.iso.date().nullable(),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable(),
  done: z.boolean(),
  revision: z.number().int().positive(),
});

export function agendaReminderWindow(now = new Date()) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new TypeError('当前时间无效。');
  const end = new Date(now);
  end.setHours(0, 0, 0, 0);
  end.setDate(end.getDate() + 7);
  return { start: now.getTime(), end: end.getTime() };
}

export function agendaReminders(items, now = new Date()) {
  const validated = z.array(reminderItemSchema).max(500).parse(items);
  const { start, end } = agendaReminderWindow(now);
  const reminders = new Map();
  const seen = new Set();
  for (const item of validated) {
    if (seen.has(item.id)) throw new Error('日程列表包含重复事项。');
    seen.add(item.id);
    if (item.done || !item.date || !item.time) continue;
    const [year, month, day] = item.date.split('-').map(Number);
    const [hour, minute] = item.time.split(':').map(Number);
    const due = new Date(0);
    due.setFullYear(year, month - 1, day);
    due.setHours(hour, minute, 0, 0);
    if (due.getFullYear() !== year || due.getMonth() !== month - 1 || due.getDate() !== day || due.getHours() !== hour || due.getMinutes() !== minute) throw new Error('日程时间在当前时区不存在。');
    const timestamp = due.getTime();
    if (timestamp <= start || timestamp >= end) continue;
    reminders.set(item.id, { id: item.id, title: item.title, at: timestamp, revision: item.revision });
  }
  return reminders;
}

export function planAgendaReminders(desired, registered) {
  const add = [];
  const update = [];
  const remove = [];
  for (const [id, reminder] of desired) {
    const existing = registered.get(id);
    if (!existing) add.push(reminder);
    else if (existing.at !== reminder.at || existing.title !== reminder.title || existing.revision !== reminder.revision) update.push(reminder);
  }
  for (const [id, reminder] of registered) {
    if (!desired.has(id)) remove.push(reminder);
  }
  return { add, update, remove };
}
