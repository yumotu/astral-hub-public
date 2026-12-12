import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import appPackage from '../../../package.json';
import { MAX_SOURCE_LENGTH } from './explore-types';

export async function pdfText(file: File, signal: AbortSignal) {
  const data = await file.arrayBuffer();
  signal.throwIfAborted();
  GlobalWorkerOptions.workerSrc = `${pdfWorkerUrl}?v=${appPackage.version}`;
  const task = getDocument({
    data,
    enableXfa: false,
    cMapUrl: new URL('/pdfjs/cmaps/', location.href).href,
    cMapPacked: true,
    standardFontDataUrl: new URL('/pdfjs/standard_fonts/', location.href).href,
    wasmUrl: new URL('/pdfjs/wasm/', location.href).href,
  });
  const abort = () => void task.destroy();
  signal.addEventListener('abort', abort, { once: true });
  try {
    const pdf = await task.promise;
    const pages = [];
    let length = 0;
    for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
      signal.throwIfAborted();
      const page = await pdf.getPage(pageNo);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
        .join('');
      page.cleanup();
      length += Array.from(text).length + (pageNo > 1 ? 2 : 0);
      if (length > MAX_SOURCE_LENGTH)
        throw new RangeError('PDF 正文超出单卡上限，请分段粘贴。未导入任何内容。');
      pages.push(text);
    }
    return pages.join('\n\n');
  } finally {
    signal.removeEventListener('abort', abort);
    if (!signal.aborted) await task.destroy();
  }
}
