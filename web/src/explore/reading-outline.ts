// Coordinates refer to the visible source used by SourceText, never to the raw [[term]] syntax.
export type OutlineEntry = {
  text: string;
  sourceOffset: number;
  location: string;
  level: number;
};

type Row = { text: string; start: number; line: number; heading?: OutlineEntry };

const chapter =
  /^第[零〇一二两三四五六七八九十百千万0-9０-９]+(部分|章|卷|篇|节|回)(?:[\s:：、.．—-]+\S.*)?$/u;
const numbered = /^(?:[一二三四五六七八九十百]+、|（[一二三四五六七八九十百]+）)\s*\S/u;
const prose = /[。！？；!?;]|[，,：:]$/u;

function paragraphLinks(rows: Row[]) {
  const entries: OutlineEntry[] = [];
  // PDF text may have thousands of hard line breaks or none at all.
  const stride = Math.max(12, Math.ceil(rows.length / 48));
  let last = -stride;
  let next = 0;
  for (const [i, row] of rows.entries()) {
    if (row.heading) {
      entries.push(row.heading);
      last = i;
      next = row.start + 600;
      continue;
    }
    if (i - last < stride && row.start + row.text.length <= next) continue;
    const chars = Array.from(row.text);
    let start = row.start;
    for (let column = 0; column < chars.length; column += 600) {
      const chunk = chars.slice(column, column + 600).join('');
      const snippet = chunk.trimStart();
      if (snippet) {
        const text = Array.from(snippet).slice(0, 24).join('').trimEnd();
        const skipped = chunk.length - snippet.length;
        const position = column + Array.from(chunk.slice(0, skipped)).length;
        entries.push({
          text,
          sourceOffset: start + skipped,
          location: '第' + (i + 1) + '段' + (position ? ' · 第' + (position + 1) + '字' : ''),
          level: 1,
        });
        last = i;
        next = start + 600;
      }
      start += chunk.length;
    }
  }
  return entries;
}

export function readingOutline(visible: string): OutlineEntry[] {
  if (!visible.trim()) return [];
  const rows: Row[] = [];
  const headings: OutlineEntry[] = [];
  let fence = '';
  let previous: Row | undefined;
  let line = 0;
  function add(row: Row, level: number, text = row.text, prefix = 0) {
    row.heading = {
      text,
      sourceOffset: row.start + row.text.indexOf(text, prefix),
      location: '第' + row.line + '行',
      level,
    };
    headings.push(row.heading);
  }
  for (const match of visible.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/gu)) {
    line++;
    const raw = match[0];
    const text = raw.trim();
    const prior = previous;
    previous = undefined;
    if (!text || /^(?: {4}| {0,3}\t)/u.test(raw)) continue;
    const marker = /^(?:`{3,}|~{3,})/u.exec(text)?.[0];
    if (fence) {
      if (marker?.startsWith(fence) && marker === text) fence = '';
      continue;
    }
    if (marker) {
      fence = marker;
      continue;
    }
    if (prior && /^(?:=+|-+)$/u.test(text)) {
      add(prior, text[0] === '=' ? 1 : 2);
      continue;
    }
    const row = { text, start: match.index + raw.indexOf(text), line };
    rows.push(row);
    const atx = /^(#{1,6})[ \t]+/u.exec(text);
    if (atx) {
      const title = text.slice(atx[0].length);
      let end = title.length;
      while (end && title[end - 1] === '#') end--;
      const label = /[ \t]/u.test(title[end - 1]) ? title.slice(0, end).trimEnd() : title;
      if (label && !/^#+$/u.test(label)) add(row, atx[1].length, label, atx[0].length);
    } else if (text.length <= 80 && !prose.test(text)) {
      const section = chapter.exec(text);
      if (section) add(row, section[1] === '节' ? 2 : 1);
      else if (numbered.test(text)) add(row, 2);
      else if (!/^[#>+*\-]/u.test(text)) previous = row;
    }
  }
  if (visible.length < 800 && rows.length < 20) return [];
  if (headings.length >= 2) return headings;
  const paragraphs = paragraphLinks(rows);
  return paragraphs.length >= 2 ? paragraphs : [];
}
