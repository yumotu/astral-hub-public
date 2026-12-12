import { readingHistory } from './reading-position';

// Character positions use visible UTF-16 offsets, including repeated paragraphs, terms and marks.
// Measure relative to the scrolling box, correcting for the card's animated entrance scale.
function measure(body: HTMLElement, source: HTMLElement) {
  const box = body.getBoundingClientRect();
  const scale = box.height / parseFloat(getComputedStyle(body).height) || 1;
  const range = document.createRange();
  const walker = document.createTreeWalker(source, NodeFilter.SHOW_TEXT);
  let length = 0;
  const runs: { node: Text; start: number }[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.length) runs.push({ node, start: length });
    length += node.length;
  }
  function top(offset: number) {
    let low = 0,
      high = runs.length;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (runs[middle].start <= offset) low = middle;
      else high = middle;
    }
    const { node, start } = runs[low];
    range.setStart(node, offset - start);
    range.setEnd(node, offset - start + 1);
    return (range.getBoundingClientRect().top - box.top) / scale;
  }
  return { length, top };
}

export function trackReading(body: HTMLElement, scope: string, card: string, resume: boolean) {
  const source = body.querySelector<HTMLElement>('.explore-reading [data-explore-source]');
  let saved = source ? readingHistory.position(scope, card) : null;
  readingHistory.visit(scope, card, saved);
  if (!source) return;
  const article = source;
  let following = resume;
  let width = article.clientWidth;
  let height = article.clientHeight;
  let lastTop = body.scrollTop;
  let timer: number | undefined;
  let dirty = false;

  function restore() {
    if (!following || !saved || !width || !height) return;
    const { length, top } = measure(body, article);
    if (saved.offset >= length) return;
    body.scrollTop += top(saved.offset) - saved.inset;
    lastTop = body.scrollTop;
  }
  function persist() {
    window.clearTimeout(timer);
    if (dirty) readingHistory.visit(scope, card, saved);
    dirty = false;
  }
  function capture() {
    if (
      !body.clientHeight ||
      body.scrollTop === lastTop ||
      width !== article.clientWidth ||
      height !== article.clientHeight
    )
      return;
    lastTop = body.scrollTop;
    following = true;
    if (lastTop <= 1) saved = null;
    else {
      const { length, top } = measure(body, article);
      // Find the first line starting in the viewport. Keep its intra-line inset across reflow.
      let low = 0,
        high = length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (top(mid) < 0) low = mid + 1;
        else high = mid;
      }
      if (low === length) {
        // Reading the chat below the article should not replace the article bookmark.
        following = false;
        return;
      }
      const inset = Math.round(top(low));
      saved = inset > 64 ? null : { offset: low, inset };
    }
    dirty = true;
    window.clearTimeout(timer);
    timer = window.setTimeout(persist, 160);
  }
  function flush() {
    capture();
    persist();
  }

  restore();
  const observer = new ResizeObserver(() => {
    if (width === article.clientWidth && height === article.clientHeight) return;
    width = article.clientWidth;
    height = article.clientHeight;
    restore();
  });
  observer.observe(article);
  body.addEventListener('scroll', capture, { passive: true });
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', flush);
  return {
    // A reply scroll is explicit. Do not let the resize observer move it back to the article.
    pause() {
      following = false;
      lastTop = body.scrollTop;
    },
    close() {
      observer.disconnect();
      body.removeEventListener('scroll', capture);
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', flush);
      flush();
    },
  };
}
