import { z } from 'zod';

export const agendaReminderLedgerKey = 'astral.agenda.reminders.v1';

const scopeSchema = z.object({ server: z.string().min(1).max(2048), account: z.string().uuid() }).strict();
const entrySchema = z.object({
  scope: scopeSchema,
  itemId: z.string().uuid(),
  notificationId: z.number().int().min(-2147483648).max(-1),
}).strict();
const ledgerSchema = z.object({ version: z.literal(1), nextId: z.number().int().min(-2147483649).max(-1), entries: z.array(entrySchema).max(5000) }).strict().superRefine((ledger, ctx) => {
  const ids = new Set();
  const items = new Set();
  for (const entry of ledger.entries) {
    const key = JSON.stringify([entry.scope.server, entry.scope.account, entry.itemId]);
    if (ids.has(entry.notificationId) || items.has(key) || entry.notificationId <= ledger.nextId) ctx.addIssue({ code: 'custom', message: '提醒登记编号重复或无效。' });
    ids.add(entry.notificationId);
    items.add(key);
  }
});

export function createAgendaReminderLedger(storage) {
  function read() {
    const raw = storage.getItem(agendaReminderLedgerKey);
    if (raw === null) return { version: 1, nextId: -1, entries: [] };
    return ledgerSchema.parse(JSON.parse(raw));
  }
  function write(ledger) {
    storage.setItem(agendaReminderLedgerKey, JSON.stringify(ledgerSchema.parse(ledger)));
  }
  function sameScope(a, b) { return a.server === b.server && a.account === b.account; }

  return {
    scopes() {
      const scopes = new Map();
      for (const entry of read().entries) scopes.set(JSON.stringify([entry.scope.server, entry.scope.account]), entry.scope);
      return [...scopes.values()];
    },
    list(scope) {
      const validScope = scopeSchema.parse(scope);
      return read().entries.filter((entry) => sameScope(entry.scope, validScope));
    },
    reserve(scope, itemId) {
      const validScope = scopeSchema.parse(scope);
      const validId = z.string().uuid().parse(itemId);
      const ledger = read();
      const existing = ledger.entries.find((entry) => sameScope(entry.scope, validScope) && entry.itemId === validId);
      if (existing) return existing;
      if (ledger.nextId < -2147483648) throw new Error('没有可用的提醒编号。');
      const entry = { scope: validScope, itemId: validId, notificationId: ledger.nextId };
      write({ ...ledger, nextId: ledger.nextId - 1, entries: [...ledger.entries, entry] });
      return entry;
    },
    release(scope, itemId, notificationId) {
      const validScope = scopeSchema.parse(scope);
      const validId = z.string().uuid().parse(itemId);
      z.number().int().min(-2147483648).max(-1).parse(notificationId);
      const ledger = read();
      const entries = ledger.entries.filter((entry) => !(sameScope(entry.scope, validScope) && entry.itemId === validId && entry.notificationId === notificationId));
      if (entries.length !== ledger.entries.length) write({ ...ledger, entries });
    },
  };
}
