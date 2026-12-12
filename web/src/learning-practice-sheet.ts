import type { Wrong } from './learning-review';
import { sourceProblem } from './learning-wrong-source.ts';

type PracticeQuestion = {
  key: string;
  title: string;
  prompt: string;
  options: string[];
};

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim();
}

// Keep only printable fields. The key pins the selection to an exact version
// and content, including option order. It never goes into the document.
function printable(item: Wrong, id: string): PracticeQuestion | null {
  const { title, question } = item;
  if (item.resolved !== false || !question || sourceProblem(item) ||
      !nonempty(title) || !nonempty(question.prompt)) return null;
  const { kind, prompt, revision = 1 } = question;
  if (kind !== 'short' && kind !== 'choice') return null;
  const options = kind === 'choice' ? question.options : [];
  if (!Array.isArray(options) || (kind === 'choice' && (options.length < 2 || options.length > 6)) ||
      !options.every(nonempty)) return null;
  const key = JSON.stringify([id, revision, title, prompt, options]);
  return { key, title, prompt, options: [...options] };
}

export function practiceQuestions(matches: Iterable<Wrong>) {
  const byId = new Map<string, PracticeQuestion | null>();
  let skipped = 0;
  for (const item of matches) {
    const id = JSON.stringify([item.lessonId, item.questionId]);
    const question = printable(item, id);
    const previous = byId.get(id);
    // Conflicting copies of the same question must not silently pick a winner.
    if (previous !== undefined && previous?.key !== question?.key) {
      if (previous) skipped++;
      byId.set(id, null);
    } else if (previous === undefined) {
      if (!question && !item.resolved) skipped++;
      byId.set(id, question);
    }
  }
  const questions = [...byId.values()].filter(q => q !== null);
  return { questions, skipped };
}

// A fence longer than any user-supplied run keeps HTML, links, math and code
// literal even when the original question contains its own Markdown fences.
function literal(text: string) {
  let length = 3;
  for (const run of text.matchAll(/`+/g)) length = Math.max(length, run[0].length + 1);
  const fence = '`'.repeat(length);
  // Match the read-only textarea's line endings in the clipboard and file.
  return [fence + 'text', text.replace(/\r\n?/g, '\n'), fence].join('\n');
}

// Null means a selected question vanished or changed. Never export a subset
// under the previous selection count, or silently add newly loaded rows.
export function practiceMarkdown(questions: PracticeQuestion[], selected: ReadonlySet<string>) {
  const chosen = questions.filter(q => selected.has(q.key));
  if (chosen.length !== selected.size) return null;
  if (!chosen.length) return '';
  const rows = chosen.map(({ title, prompt, options }, index) => {
    const choices = options.map((text, i) => String.fromCharCode(65 + i) + '. ' + text);
    const body = ['课程：' + title, '', prompt, ...(choices.length ? ['', ...choices] : [])].join('\n');
    return ['## 第 ' + (index + 1) + ' 题', literal(body), '作答：＿＿＿＿＿＿＿＿＿＿＿＿'].join('\n\n');
  });
  return ['# 错题自测单', ...rows].join('\n\n') + '\n';
}
