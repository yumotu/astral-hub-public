import type { Wrong } from './learning-review';

type Searchable = Pick<Wrong, 'title'> & {
  question: Pick<Wrong['question'], 'kind' | 'prompt'>;
};

const normalize = (text: string) => text.normalize('NFKC').toLowerCase();

// Same literal, all-terms semantics as library search. Never stringify a question:
// the API can include a previous attempt, solutions and grading notes.
export function wrongMatcher(query: string, kind: string) {
  const terms = normalize(query).split(/\s+/u).filter(Boolean);
  return ({ title, question }: Searchable) => {
    if (kind && question.kind !== kind) return false;
    if (!terms.length) return true;
    const text = normalize(title + '\n' + question.prompt);
    return terms.every(term => text.includes(term));
  };
}
