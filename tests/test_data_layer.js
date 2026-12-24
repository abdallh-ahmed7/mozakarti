/* Real-code tests for the data layer that touches user progress:
   mergeSeedItems, validateImport, applySeedCorrectionV2.
   The functions are extracted verbatim from app.js (brace-matched) and
   evaluated — no logic is copied into this file, so a regression in
   app.js fails here. Whole-file load is avoided because app.js boots
   the DOM at top level.
   Run: node tests/test_data_layer.js */
'use strict';
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

/* Extract one top-level function declaration verbatim, skipping strings
   and comments while matching braces. */
function extractFunction(source, name) {
  const start = source.indexOf('function ' + name + '(');
  assert.notStrictEqual(start, -1, name + ' not found in app.js');
  let i = source.indexOf('{', start);
  let depth = 0;
  for (; i < source.length; i++) {
    const c = source[i], next = source[i + 1];
    if (c === "'" || c === '"' || c === '`') {
      i++;
      while (i < source.length && source[i] !== c) { if (source[i] === '\\') i++; i++; }
    } else if (c === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++;
    } else if (c === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i++;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error('unbalanced braces extracting ' + name);
}

const sandbox = { console, SEED_VERSION: 2 };
vm.createContext(sandbox);
for (const name of ['mergeSeedItems', 'validateImport', 'applySeedCorrectionV2']) {
  vm.runInContext(extractFunction(src, name), sandbox);
}
const { mergeSeedItems, validateImport, applySeedCorrectionV2 } = sandbox;

let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok -', name); }
const lec = (id, title, extra) => Object.assign(
  { id, title, category: 'Slides', url: 'https://drive/' + id, done: false }, extra);

/* --- mergeSeedItems: progress preserved --- */
check('merge keeps done/note/priority/plan on matched lectures', () => {
  const existing = [lec('a', 'Ch 1', {
    done: true, doneAt: '2026-12-20', note: 'مهم', priority: true, plannedDate: '2026-12-25',
  })];
  const seed = [lec('seed-a', 'Ch 1 (renamed)')];
  seed[0].url = existing[0].url;
  const merged = mergeSeedItems(existing, seed);
  assert.strictEqual(merged.length, 1);
  assert.strictEqual(merged[0].done, true);
  assert.strictEqual(merged[0].doneAt, '2026-12-20');
  assert.strictEqual(merged[0].note, 'مهم');
  assert.strictEqual(merged[0].priority, true);
  assert.strictEqual(merged[0].plannedDate, '2026-12-25');
  assert.strictEqual(merged[0].title, 'Ch 1 (renamed)', 'seed title refreshes when not user-edited');
});
check('merge adds new seed lectures unchecked and drops untouched removed ones', () => {
  const existing = [lec('gone', 'Removed untouched')];
  const seed = [lec('new', 'Brand new')];
  const merged = mergeSeedItems(existing, seed);
  assert.strictEqual(merged.length, 1);
  assert.strictEqual(merged[0].id, 'new');
  assert.strictEqual(merged[0].done, false);
});
check('merge keeps touched removed lectures flagged removedFromSeed', () => {
  const existing = [lec('mine', 'Removed but done', { done: true })];
  const merged = mergeSeedItems(existing, []);
  assert.strictEqual(merged.length, 1);
  assert.strictEqual(merged[0].done, true);
  assert.strictEqual(merged[0].removedFromSeed, true);
});
check('merge matches by category+title when Drive file got a new URL', () => {
  const existing = [lec('old', 'Ch 2', { done: true, url: 'https://drive/old-id' })];
  const seed = [lec('new', 'Ch 2', { url: 'https://drive/new-id' })];
  const merged = mergeSeedItems(existing, seed);
  assert.strictEqual(merged.length, 1);
  assert.strictEqual(merged[0].done, true);
  assert.strictEqual(merged[0].url, 'https://drive/new-id');
});
check('user-edited title is not overwritten by merge', () => {
  const existing = [lec('a', 'My title', { titleEdited: true })];
  const seed = [lec('s', 'Seed title')];
  seed[0].url = existing[0].url;
  const merged = mergeSeedItems(existing, seed);
  assert.strictEqual(merged[0].title, 'My title');
});

/* --- validateImport: invalid rejected, valid normalized --- */
check('invalid imports are rejected', () => {
  for (const bad of [null, undefined, 42, 'text', {}, { subjects: [] },
                     { tasks: [] }, { subjects: {}, tasks: [] }]) {
    assert.strictEqual(validateImport(bad), null, JSON.stringify(bad));
  }
});
check('valid import keeps progress and drops malformed entries', () => {
  const out = validateImport({
    realData: true, seedVersion: 2,
    subjects: [
      { id: 's1', name: 'DB', lectures: [
        { id: 'l1', title: 'ERD', done: true, note: 'n', priority: 1 },
        { title: 'no id' }, 'junk', null,
      ] },
      { name: 'no id subject' },
    ],
    tasks: [{ id: 't1', title: 'revise', done: true }, { id: 't2' }],
    activityDays: ['2026-12-20', 5, null],
    sessions: [{ id: 'x', subjectId: 's1', day: 9, time: '10:00' }],
  });
  assert.strictEqual(out.subjects.length, 1);
  assert.strictEqual(out.subjects[0].lectures.length, 1);
  assert.strictEqual(out.subjects[0].lectures[0].done, true);
  assert.strictEqual(out.subjects[0].lectures[0].priority, true);
  assert.strictEqual(out.tasks.length, 1);
  assert.deepStrictEqual([...out.activityDays], ['2026-12-20']);
  assert.strictEqual(out.sessions.length, 0, 'day out of range dropped');
});

/* --- applySeedCorrectionV2: fixes duplicate, idempotent --- */
const DUP = 'https://drive.google.com/file/d/1ZBOCXiQiUR_GMgD2Nsmb3bWi0x_zzPc4/view';
const FIXED = 'https://drive.google.com/file/d/19GUbSnLYPRerul5cYjfoHVAZIOThz7w_/view';
function saState(lectures) {
  return { subjects: [{ name: 'System Analysis', lectures }] };
}
check('correction rewrites duplicate URL in place, keeping user state', () => {
  const state = saState([
    { id: 'q', title: 'dup', category: 'Questions & Summaries', url: DUP, done: true, note: 'x' },
  ]);
  applySeedCorrectionV2(state);
  const lectures = state.subjects[0].lectures;
  assert.strictEqual(lectures.length, 1);
  assert.strictEqual(lectures[0].url, FIXED);
  assert.strictEqual(lectures[0].done, true);
  assert.strictEqual(lectures[0].note, 'x');
});
check('correction folds duplicate into existing fixed item', () => {
  const state = saState([
    { id: 'old', title: 'dup', category: 'Questions & Summaries', url: DUP, done: true, note: 'old note' },
    { id: 'fix', title: 'CHAPTER 3 - 50 MCQ By Badr.pdf', category: 'Questions & Summaries', url: FIXED, done: false, note: '' },
  ]);
  applySeedCorrectionV2(state);
  const lectures = state.subjects[0].lectures;
  assert.strictEqual(lectures.length, 1);
  assert.strictEqual(lectures[0].id, 'fix');
  assert.strictEqual(lectures[0].done, true);
  assert.strictEqual(lectures[0].note, 'old note');
});
check('correction is idempotent and ignores other subjects', () => {
  const state = { subjects: [
    { name: 'System Analysis', lectures: [
      { id: 'q', title: 'dup', category: 'Questions & Summaries', url: DUP, done: true }] },
    { name: 'DB', lectures: [
      { id: 'd', title: 'other', category: 'Questions & Summaries', url: DUP, done: false }] },
  ] };
  applySeedCorrectionV2(state);
  const once = JSON.stringify(state);
  applySeedCorrectionV2(state);
  assert.strictEqual(JSON.stringify(state), once, 'second run changes nothing');
  assert.strictEqual(state.subjects[1].lectures[0].url, DUP, 'other subject untouched');
});

console.log(`\n${passed} checks passed`);
