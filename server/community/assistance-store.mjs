import { fail } from '../accounts.mjs';

export function createAssistanceStore({ store, now, conversationMetadata }) {
  const parentIdentity = (owner, source) => {
    const segment = store.db
      .prepare(
        'SELECT display_id FROM assistant_segments WHERE owner=? AND origin=? AND native_id=?',
      )
      .get(owner, source.origin, source.id);
    if (!segment)
      return { key: JSON.stringify(['native', source.origin, source.id]), aliases: [], source };
    const first = store.db
      .prepare(
        'SELECT origin,native_id FROM assistant_segments WHERE owner=? AND display_id=? ORDER BY ordinal LIMIT 1',
      )
      .get(owner, segment.display_id);
    const aliases = store.db
      .prepare(
        'SELECT origin,native_id FROM assistant_segments WHERE owner=? AND display_id=? ORDER BY ordinal',
      )
      .all(owner, segment.display_id)
      .map((ref) => JSON.stringify(['native', ref.origin, ref.native_id]));
    return {
      key: JSON.stringify(['display', segment.display_id]),
      aliases,
      source: { origin: first.origin, id: first.native_id },
    };
  };
  const helperSaved = (owner, id) => {
    const lifetime = store.db
      .prepare('SELECT retained FROM pi_assistance_lifetimes WHERE owner=? AND id=?')
      .get(owner, id);
    const metadata = conversationMetadata.get(owner, id);
    return !!lifetime?.retained || !!(metadata && !metadata.archivedAt);
  };
  const helperClosed = (owner, id) =>
    !!store.db
      .prepare('SELECT 1 FROM pi_closed_conversations WHERE owner=? AND conversation_id=?')
      .get(owner, id);
  const assertHelperOpen = (owner, id) => {
    if (helperClosed(owner, id))
      throw fail(409, '临时对话的删除结果尚未确认，原记录已保留；请明确重试删除后再打开。');
  };
  function helperParent(owner, id) {
    const source = store.db
      .prepare('SELECT source FROM pi_assistance_sources WHERE owner=? AND id=?')
      .get(owner, id);
    if (source) return parentIdentity(owner, JSON.parse(source.source));
    const binding = store.db
      .prepare(
        'SELECT parent_key FROM pi_assistance_parents WHERE owner=? AND id=? ORDER BY rowid DESC LIMIT 1',
      )
      .get(owner, id);
    if (!binding) return { key: JSON.stringify(['legacy', id]), aliases: [] };
    const key = JSON.parse(binding.parent_key);
    if (key[0] === 'native') return parentIdentity(owner, { origin: key[1], id: key[2] });
    return { key: binding.parent_key, aliases: [] };
  }
  function touchHelper(owner, id) {
    store.db
      .prepare(
        `INSERT INTO pi_assistance_lifetimes(owner,id,last_active) VALUES(?,?,?)
      ON CONFLICT(owner,id) DO UPDATE SET last_active=excluded.last_active`,
      )
      .run(owner, id, now());
  }
  function removeHelperBindings(owner, id) {
    const parent = helperParent(owner, id);
    const keys = new Set([
      parent.key,
      ...parent.aliases,
      ...store.db
        .prepare('SELECT parent_key FROM pi_assistance_parents WHERE owner=? AND id=?')
        .all(owner, id)
        .map((row) => row.parent_key),
    ]);
    for (const parentKey of keys)
      store.db
        .prepare('INSERT OR REPLACE INTO pi_assistance_expirations VALUES(?,?,?,?)')
        .run(owner, parentKey, id, now());
    for (const table of [
      'pi_assistance_sources',
      'pi_assistance_conversations',
      'pi_assistance_parents',
      'pi_assistance_lifetimes',
    ])
      store.db.prepare(`DELETE FROM ${table} WHERE owner=? AND id=?`).run(owner, id);
  }
  return { parentIdentity, helperSaved, helperClosed, assertHelperOpen, helperParent, touchHelper, removeHelperBindings };
}
