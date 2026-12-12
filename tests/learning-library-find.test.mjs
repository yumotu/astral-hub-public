import assert from 'node:assert/strict';
import test from 'node:test';
import { findLibraryLessons } from '../web/src/learning-library-find.ts';

const lessons = Object.freeze([
  { id: 'one', title: '轨道与速度', topic: '火星  ＰＩ', level: 'beginner', source: 'explore' },
  { id: 'two', title: '轨道与速度', topic: '月球', level: 'advanced', explanation: '答案内容' },
  { id: 'three', title: 'C++ [a.*] <b>', topic: 'A&B', level: 'beginner', status: 'error' },
  { id: 'four', title: '准备中的课程', level: 'advanced', source: 'explore', status: 'generating' },
].map(Object.freeze));
const find = (query, level = '', explore = false) => findLibraryLessons(lessons, query, level, explore);

test('blank queries keep server order and duplicate titles retain their own IDs', () => {
  assert.deepEqual(find(' \n　'), lessons);
  const hits = find('轨道');
  assert.equal(hits.length, 2);
  assert.equal(hits[0], lessons[0]);
  assert.equal(hits[1], lessons[1]);
  assert.deepEqual(findLibraryLessons([], '轨道', '', true), []);
});

test('matches all literal tokens across title and topic without changing display text', () => {
  assert.deepEqual(find(' Pi  速度　火星 '), [lessons[0]]);
  assert.deepEqual(find('速度 月球'), [lessons[1]]);
  assert.deepEqual(find('火星 月球'), []);
  assert.deepEqual(find('c++ [a.*] <b> a&b'), [lessons[2]]);
  assert.deepEqual(find('a.+'), []);
  assert.equal(lessons[0].topic, '火星  ＰＩ');
});

test('source and level compose independently without excluding pending and failed records', () => {
  assert.deepEqual(find('', '', true), [lessons[0], lessons[3]]);
  assert.deepEqual(find('轨道', 'advanced', true), []);
  assert.deepEqual(find('轨道', 'advanced'), [lessons[1]]);
  assert.deepEqual(find('准备', 'advanced', true), [lessons[3]]);
  assert.deepEqual(find('C++', 'beginner'), [lessons[2]]);
});

test('never matches hidden fields or invents text for absent topics', () => {
  for (const text of ['one', 'advanced', 'explore', '答案内容', 'undefined', 'generating'])
    assert.deepEqual(find(text), []);
});
