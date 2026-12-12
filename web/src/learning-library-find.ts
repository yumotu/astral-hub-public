import type { Lesson } from './learning-review';

function normalize(value: string) {
  return value.normalize('NFKC').toLowerCase();
}

// Search only the loaded summaries. Keep the original order and object identity,
// including different lessons that happen to share a title.
export function findLibraryLessons(
  lessons: readonly Lesson[],
  query: string,
  level: string,
  exploreOnly: boolean,
) {
  const terms = normalize(query).split(/\s+/u).filter(Boolean);
  return lessons.filter((lesson) => {
    if (level && lesson.level !== level) return false;
    if (exploreOnly && lesson.source !== 'explore') return false;
    if (!terms.length) return true;
    const text = normalize(lesson.title + '\n' + (lesson.topic ?? ''));
    return terms.every(term => text.includes(term));
  });
}
