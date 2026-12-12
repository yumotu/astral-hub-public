export const READING_KEY = 'astral.explore.reading.v1';
const LIMIT = 32;
const scopeId = /^[a-f0-9]{64}$/;
const cardId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
type Position = { offset: number; inset: number };
type Entry = { scope: string; card: string; point: Position | null };

// The app's scope includes the server and account. Never put that string in storage.
export async function readingScope(scope: string) {
  try {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope));
    return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

function valid(point: Position) {
  return (
    point &&
    Number.isInteger(point.offset) &&
    point.offset >= 0 &&
    point.offset < 48_000 &&
    Number.isInteger(point.inset) &&
    point.inset >= 0 &&
    point.inset <= 64
  );
}

function parse(raw: string | null): Entry[] {
  if (!raw || raw.length > 8192) return [];
  let rows;
  try {
    rows = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(rows) || rows.length > LIMIT) return [];
  const entries: Entry[] = [];
  for (const row of rows) {
    if (
      typeof row?.scope !== 'string' ||
      !scopeId.test(row.scope) ||
      typeof row.card !== 'string' ||
      !cardId.test(row.card) ||
      !(row.point === null || valid(row.point))
    )
      continue;
    const { scope, card, point } = row;
    entries.push({ scope, card, point: point && { offset: point.offset, inset: point.inset } });
  }
  return entries;
}

export function createReadingHistory(
  storage: () => Pick<Storage, 'getItem' | 'setItem'> = () => sessionStorage,
) {
  let memory: Entry[] | undefined;
  function read() {
    if (memory) return memory;
    try {
      return parse(storage().getItem(READING_KEY));
    } catch {
      return [];
    }
  }
  return {
    latest(scope: string) {
      return read().find((row) => row.scope === scope)?.card;
    },
    position(scope: string, card: string) {
      return read().find((row) => row.scope === scope && row.card === card)?.point ?? null;
    },
    visit(scope: string, card: string, point: Position | null) {
      if (!scopeId.test(scope) || !cardId.test(card) || (point !== null && !valid(point))) return;
      const rows = read().filter((row) => row.scope !== scope || row.card !== card);
      rows.unshift({ scope, card, point: point && { offset: point.offset, inset: point.inset } });
      rows.length = Math.min(LIMIT, rows.length);
      try {
        storage().setItem(READING_KEY, JSON.stringify(rows));
        memory = undefined;
      } catch {
        memory = rows;
      }
    },
  };
}

// Support tabs opened before the bounded journal. Only use a card still in this account's snapshot.
export function legacyActiveCard(scope: string) {
  try {
    const card = sessionStorage.getItem('astral.explore.active:' + scope);
    return card && cardId.test(card) ? card : undefined;
  } catch {
    return undefined;
  }
}

export const readingHistory = createReadingHistory();
