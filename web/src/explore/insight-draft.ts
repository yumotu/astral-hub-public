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
