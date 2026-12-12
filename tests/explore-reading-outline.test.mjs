import assert from 'node:assert/strict';
import test from 'node:test';
import { readingOutline } from '../web/src/explore/reading-outline.ts';
import { locateQuote } from '../web/src/explore/explore-types.ts';

const body = '岸边记录每日的温差。'.repeat(90);

test('short and empty articles do not need a directory', () => {
  for (const text of ['', ' '.repeat(1200), '# 第一页\n## 题目\n一段话', body.slice(0, 120)])
    assert.deepEqual(readingOutline(text), []);
});

test('visible UTF-16 offsets survive repeated titles, terms, astral symbols and mixed line endings', () => {
  const title = '潮汐与\u{1F30A}';
  const importText =
    '𠀀[[前言]]\r\n  ## [[潮汐]]与\u{1F30A} ###\r' + body + '\n## ' + title + '\r\n' + body;
  const visible = importText.replaceAll('[[', '').replaceAll(']]', '');
  const outline = readingOutline(visible);
  assert.deepEqual(
    outline.map((entry) => entry.text),
    [title, title],
  );
  assert.deepEqual(
    outline.map((entry) => entry.location),
    ['第2行', '第4行'],
  );
  assert.deepEqual(
    outline.map((entry) => entry.sourceOffset),
    [visible.indexOf(title), visible.lastIndexOf(title)],
  );
  for (const entry of outline) assert.deepEqual(locateQuote({ importText }, entry), entry);
});

test('headings respect code fences, indentation, ordinary prose and Markdown syntax', () => {
  const source = [
    '# 标题 #',
    '      ## 缩进的示例',
    '\t第一章 代码',
    '####### 太深',
    '#标签',
    '### ###',
    '````ts',
    '# 例子',
    '```',
    '## 仍然是代码',
    '````',
    '~~~',
    '第一章 假章节',
    '~~~~',
    '小标题',
    '===',
    '第十二章　观测',
    '第３节：气候',
    '第二部分',
    '一、海岸',
    '（二）记录',
    '第一章提到问题',
    '第二章 提到了结论。',
    '> # 引用',
    body,
    '```',
    '## 未闭合',
  ].join('\n');
  const outline = readingOutline(source);
  assert.deepEqual(
    outline.map((entry) => entry.text),
    ['标题', '小标题', '第十二章　观测', '第３节：气候', '第二部分', '一、海岸', '（二）记录'],
  );
  assert.deepEqual(
    outline.map((entry) => entry.level),
    [1, 1, 1, 2, 1, 2, 2],
  );
  for (const entry of outline) assert.ok(source.startsWith(entry.text, entry.sourceOffset));
});

test('paragraph navigation shows real snippets at distinct positions and bounds dense line breaks', () => {
  for (const source of [
    Array(52).fill('  重复的段落').join('\r\n\r\n'),
    '字\n'.repeat(12000),
    '\u{1F30A}'.repeat(24000),
  ]) {
    const outline = readingOutline(source);
    assert.ok(outline.length >= 2 && outline.length <= 50);
    assert.equal(new Set(outline.map((entry) => entry.location)).size, outline.length);
    let last = -1;
    for (const entry of outline) {
      assert.ok(entry.sourceOffset > last && source.startsWith(entry.text, entry.sourceOffset));
      assert.ok(entry.text.isWellFormed() && entry.text.trim());
      last = entry.sourceOffset;
    }
  }
});

test('a lone heading replaces its paragraph preview and a long unbroken paragraph remains reachable', () => {
  const original = '# 开篇\r\n' + '𠀀'.repeat(2000);
  const outline = readingOutline(original);
  assert.equal(outline[0].text, '开篇');
  assert.equal(outline.filter(({ text }) => text.includes('开篇')).length, 1);
  assert.ok(outline.some((entry) => entry.location.includes('第1201字')));
  for (const item of outline) assert.ok(original.startsWith(item.text, item.sourceOffset));
});

test('two long paragraphs, indented code and empty fenced articles', () => {
  const piece = body.slice(0, 421);
  assert.equal(readingOutline(piece + '\n' + piece).length, 2);
  for (const source of ['~~~\n' + body + '\n~~~', '    ' + body, '\t' + body])
    assert.deepEqual(readingOutline(source), []);
});
