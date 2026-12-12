import type { Destination, Receipt } from './collection';

type Outcome = { receipt?: Receipt; error?: string; retryOf?: string };
type Attempt = {
  cards: string[];
  text: string;
  target: Destination;
  outcome: Outcome;
};

// Lives only in the owning ExploreSession. Neither the text nor the receipts are persisted.
export type InsightDraft = {
  ids: Set<string>;
  edited?: string;
  editedFrom?: Set<string>;
  memory: boolean;
  lesson: boolean;
  attempts: Attempt[];
};

export function startDraft(activeId: string): InsightDraft {
  return { ids: new Set([activeId]), memory: false, lesson: false, attempts: [] };
}

export function selectCards(draft: InsightDraft, ids: Set<string>): InsightDraft {
  // The destination must be chosen again for a different collection, even for identical text.
  return { ...draft, ids, memory: false, lesson: false };
}

export function editInsight(draft: InsightDraft, text: string): InsightDraft {
  return { ...draft, edited: text, editedFrom: draft.editedFrom ?? draft.ids };
}

export function adoptSuggestion(draft: InsightDraft): InsightDraft {
  return { ...draft, edited: undefined, editedFrom: undefined, memory: false, lesson: false };
}

// Match collectionId's inputs. Keep each destination's retry chain independent.
function matches(attempt: Attempt, ids: Set<string>, text: string, target: Destination) {
  return (
    attempt.target === target &&
    attempt.text === text &&
    attempt.cards.length === ids.size &&
    attempt.cards.every((id) => ids.has(id))
  );
}

export function outcomeFor(draft: InsightDraft, insight: string, target: Destination) {
  const text = insight.trim();
  return draft.attempts.find((entry) => matches(entry, draft.ids, text, target))?.outcome;
}

// syncInsight verifies the deterministic ID and payload before issuing a receipt.
// Failed checks can retain an old receipt for retries, never for navigation.
function openableId(draft: InsightDraft, insight: string, target: Destination) {
  const length = insight.trim().length;
  if (!draft[target] || !draft.ids.size || length < (target === 'memory' ? 1 : 2) || length > 2000)
    return;
  const outcome = outcomeFor(draft, insight, target);
  const receipt = outcome?.receipt;
  if (!receipt || outcome.error !== undefined) return;
  if (
    target === 'memory'
      ? receipt.status !== 'saved'
      : receipt.status !== 'generating' && receipt.status !== 'ready'
  )
    return;
  if (
    typeof receipt.id === 'string' &&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(receipt.id)
  )
    return receipt.id;
}

export function openableLessonId(draft: InsightDraft, insight: string) {
  return openableId(draft, insight, 'lesson');
}

export function openableMemoryId(draft: InsightDraft, insight: string) {
  return openableId(draft, insight, 'memory');
}

export function hasOtherInsightWork(collections: Map<string, InsightDraft>, current: string) {
  for (const [id, draft] of collections) {
    if (draft.attempts.some(({ outcome }) => outcome.error !== undefined)) return true;
    if (
      id !== current &&
      (draft.edited !== undefined ||
        draft.memory ||
        draft.lesson ||
        draft.ids.size !== 1 ||
        !draft.ids.has(id))
    )
      return true;
  }
  return false;
}

export function recordOutcome(
  draft: InsightDraft,
  insight: string,
  target: Destination,
  outcome: Outcome,
): InsightDraft {
  const text = insight.trim();
  const attempts = draft.attempts.filter((entry) => !matches(entry, draft.ids, text, target));
  attempts.push({ cards: [...draft.ids], text, target, outcome });
  return { ...draft, attempts };
}

export function pruneDrafts(drafts: Map<string, InsightDraft>, available: Set<string>) {
  const retained = new Map(drafts);
  for (const [id, draft] of drafts) {
    if (
      !available.has(id) ||
      [...draft.ids, ...(draft.editedFrom ?? [])].some((key) => !available.has(key))
    ) {
      retained.delete(id);
    } else {
      const attempts = draft.attempts.filter((entry) =>
        entry.cards.every((key) => available.has(key)),
      );
      if (attempts.length !== draft.attempts.length) retained.set(id, { ...draft, attempts });
    }
  }
  return retained;
}
