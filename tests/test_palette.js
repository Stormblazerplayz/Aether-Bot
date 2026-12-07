// Tests for web/palette.js: what the Ctrl+K box finds and in what order, the letters it marks, the rows it offers,
// a chat as plain text, and which message can be edited.
// Run with: node --test tests/test_palette.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const P = require('../web/palette.js');

const item = (id, label, extra) => Object.assign({ id, label }, extra || {});
const ids = (found) => found.rows.map((r) => r.item.id);
const scores = (found) => found.rows.map((r) => r.score);
const labels = (found) => found.rows.map((r) => r.item.label);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// ---- reading letters

test('fold: no capitals, no accents, one space between words, and where each letter came from', () => {
  assert.deepEqual(P.fold('Café'), { text: 'cafe', back: [0, 1, 2, 3, 4] });
  assert.deepEqual(P.fold('Café'), { text: 'cafe', back: [0, 1, 2, 3, 5] }, 'a loose accent goes with its letter');
  assert.deepEqual(P.fold('  New   CHAT '), { text: 'new chat', back: [2, 3, 4, 5, 8, 9, 10, 11, 12] });
  assert.deepEqual(P.fold(''), { text: '', back: [0] });
  assert.deepEqual(P.fold('   '), { text: '', back: [0] });
  assert.deepEqual(P.fold(null), { text: '', back: [0] });
  assert.deepEqual(P.fold(undefined), { text: '', back: [0] });
  assert.deepEqual(P.fold(42), { text: '42', back: [0, 1, 2] });
  assert.deepEqual(P.fold('\u{1F600}a'), { text: '\u{1F600}a', back: [0, 0, 2, 3] }, 'a picture is two code units, both from the same place');
  assert.equal(P.fold('İSTANBUL').text, 'istanbul');
  assert.equal(P.fold('ÀÉÎÕÜ').text, 'aeiou');
  assert.equal(P.fold('straße').text, 'straße', 'a letter with no plain form stays as it is');
  assert.equal(P.fold('a\tb\nc d').text, 'a b c d', 'tabs, new lines and no-break spaces are spaces');
});

// ---- the steps of a match

test('rank: the steps of a match, best first, with their exact scores and marked letters', () => {
  const items = [
    item('a', 'Airplane list'), // inside a word, at 3
    item('b', 'The garden plan'), // a word starts with it, at 11
    item('c', 'Plan the garden'), // starts with it
    item('d', 'plan'), // the whole text
    item('e', 'Pa lm an'), // the letters come in this order, spread out
    item('f', 'Zebra'), // no
  ];
  const found = P.rank(items, 'plan');
  assert.deepEqual(labels(found), ['plan', 'Plan the garden', 'The garden plan', 'Airplane list', 'Pa lm an']);
  assert.deepEqual(scores(found), [1000, 900, 694.5, 498.5, 296]);
  assert.deepEqual(found.rows.map((r) => r.marks), [[[0, 4]], [[0, 4]], [[11, 15]], [[3, 7]], [[0, 1], [3, 4], [6, 8]]]);
  assert.equal(found.total, 5);
});

test('rank: a word that starts early beats the same word further along', () => {
  const found = P.rank([item('a', 'One two three plan'), item('b', 'One plan')], 'plan');
  assert.deepEqual(ids(found), ['b', 'a']);
  assert.deepEqual(scores(found), [698, 693]);
});

test('rank: a search of several words finds a text that has every word, in any order', () => {
  const items = [item('a', 'Plan the garden'), item('b', 'The garden plan'), item('c', 'Garden only')];
  const found = P.rank(items, 'garden plan');
  assert.deepEqual(labels(found), ['The garden plan', 'Plan the garden']);
  assert.deepEqual(scores(found), [698, 420]);
  assert.deepEqual(found.rows[0].marks, [[4, 15]]);
  assert.deepEqual(found.rows[1].marks, [[0, 4], [9, 15]]);
  assert.equal(P.rank(items, 'garden zebra').total, 0, 'every word has to be there');
  // a word inside another word counts, but a little less than a word that starts there
  assert.equal(P.rank([item('x', 'Gardens of planets')], 'plan garden').rows[0].score, 420);
  assert.equal(P.rank([item('x', 'Replanted garden')], 'plan garden').rows[0].score, 410);
});

test('rank: letters in order find a name with a typo or a short form, but only close together', () => {
  const items = [item('a', 'Plan the garden'), item('b', 'Pxxxxxxxxxxxxxg')];
  const found = P.rank(items, 'pln');
  assert.deepEqual(labels(found), ['Plan the garden']);
  assert.equal(found.rows[0].score, 299);
  assert.deepEqual(found.rows[0].marks, [[0, 2], [3, 4]]);
  const two = P.rank(items, 'pg');
  assert.deepEqual(labels(two), ['Plan the garden'], 'p and g are 15 apart in the second name: too far');
  assert.equal(two.rows[0].score, 292);
  assert.equal(P.rank(items, 'nlp').total, 0, 'the letters have to come in the order typed');
  assert.equal(P.rank(items, 'pz').total, 0, 'a letter that is not there');
  assert.equal(P.rank([item('a', 'Plan the garden')], 'p').rows[0].score, 900, 'one letter is not a typo: it is the start');
  // a long search is not a typo or a short form: 24 letters is the most that are looked for in order
  const spread = 'a-b-c-d-e-f-g-h-i-j-k-l-m-n-o-p-q-r-s-t-u-v-w-x-y';
  const long24 = P.rank([item('l', spread)], 'abcdefghijklmnopqrstuvwx');
  assert.equal(long24.total, 1, '24 letters in order, one apart: found');
  assert.equal(long24.rows[0].score, 277);
  assert.equal(P.rank([item('l', spread)], 'abcdefghijklmnopqrstuvwxy').total, 0, '25 letters: too many to read in order');
});

test('rank: a letter or digit of any alphabet is part of a word, so a match inside one is not at the start of a word', () => {
  assert.equal(P.rank([item('a', 'Plan2go')], 'go').rows[0].score, 497.5, 'a digit before it: inside the word');
  assert.equal(P.rank([item('a', 'Привет')], 'вет').rows[0].score, 498.5, 'letters of another alphabet before it: inside the word');
  assert.equal(P.rank([item('a', 'Привет')], 'при').rows[0].score, 900, 'and at the start of the name it is the start');
  assert.equal(P.rank([item('a', 'x 2go')], 'go').rows[0].score, 498.5, 'a space before the digit: the digit is the word, go is inside it');
  assert.equal(P.rank([item('a', 'x go')], 'go').rows[0].score, 699, 'a word that starts with it');
});

test('isKKey: Ctrl+K works on a keyboard with no Latin letter on the K key, and not where another Latin letter sits there', () => {
  assert.equal(P.isKKey({ key: 'k', code: 'KeyK' }), true, 'US layout');
  assert.equal(P.isKKey({ key: 'K', code: 'KeyK' }), true, 'caps lock');
  assert.equal(P.isKKey({ key: 'k', code: 'KeyV' }), true, 'Dvorak: its K is on another key');
  assert.equal(P.isKKey({ key: 'k' }), true, 'no code at all');
  assert.equal(P.isKKey({ key: 'л', code: 'KeyK' }), true, 'Russian');
  assert.equal(P.isKKey({ key: 'κ', code: 'KeyK' }), true, 'Greek');
  assert.equal(P.isKKey({ key: 'ל', code: 'KeyK' }), true, 'Hebrew');
  assert.equal(P.isKKey({ key: 'ن', code: 'KeyK' }), true, 'Arabic');
  assert.equal(P.isKKey({ key: 'Unidentified', code: 'KeyK' }), true, 'a keyboard that does not say which letter');
  assert.equal(P.isKKey({ key: 't', code: 'KeyK' }), false, 'Dvorak: the key in the K place is T');
  assert.equal(P.isKKey({ key: 'л', code: 'KeyN' }), false, 'another key of the Russian layout');
  assert.equal(P.isKKey({ key: 'j', code: 'KeyJ' }), false);
  assert.equal(P.isKKey({ key: 'Enter', code: 'Enter' }), false);
  assert.equal(P.isKKey({}), false);
  assert.equal(P.isKKey(null), false);
  assert.equal(P.isKKey('k'), false, 'only a key event counts');
});

test('rank: other words and the grey line find a row too, but count less than its name', () => {
  const local = item('l', 'Local AI', { keys: ['ollama'], hint: 'on this pc' });
  const byKey = P.rank([local], 'ollama').rows[0];
  assert.deepEqual([byKey.score, byKey.marks, byKey.via], [600, [], 'ollama']);
  assert.equal(P.rank([local], 'oll').rows[0].score, 540);
  const byHint = P.rank([local], 'on th').rows[0];
  assert.deepEqual([byHint.score, byHint.marks, byHint.via], [360, [], ''], 'the grey line is on the screen already');
  const sound = item('s', 'Sound', { keys: ['sound'] });
  const own = P.rank([sound], 'sound').rows[0];
  assert.deepEqual([own.score, own.marks, own.via], [1000, [[0, 5]], ''], 'the name wins when it is the better match');
  const weak = item('w', 'Zxapx', { keys: ['ap'] });
  const side = P.rank([weak], 'ap').rows[0];
  assert.deepEqual([side.score, side.marks, side.via], [600, [], 'ap'], 'a key better than the name: no letters of the name are marked');
  const accent = item('f', 'Doors', { keys: ['Façade '] });
  assert.equal(P.rank([accent], 'FACADE').rows[0].via, 'Façade', 'what is shown is what was given, cleaned up');
  assert.equal(P.rank([local], 'zzz').total, 0);
});

test('rank: odd keys and hints are ignored instead of breaking the search', () => {
  const odd = [
    item('a', 'Alpha', { keys: 'not a list', hint: 5 }),
    item('b', 'Beta', { keys: [1, null, '', '  ', 'real'], hint: null }),
    item('c', 'Gamma', { keys: null, hint: undefined }),
  ];
  assert.deepEqual(ids(P.rank(odd, 'real')), ['b']);
  assert.deepEqual(ids(P.rank(odd, 'alpha')), ['a']);
  assert.deepEqual(ids(P.rank(odd, 'gamma')), ['c']);
  assert.equal(P.rank(odd, 'not a list').total, 0);
});

test('rank: boost puts a row ahead of an equal one, a tie keeps the order given, and boost stays between 0 and 40', () => {
  const rows = [
    item('1', 'Alpha 1'),
    item('2', 'Alpha 2'),
    item('3', 'Alpha 3', { boost: 30 }),
    item('4', 'Alpha 4', { boost: 1000 }),
    item('5', 'Alpha 5', { boost: -5 }),
    item('6', 'Alpha 6', { boost: '9' }),
    item('7', 'Alpha 7', { boost: NaN }),
  ];
  const found = P.rank(rows, 'alpha');
  assert.deepEqual(ids(found), ['4', '3', '1', '2', '5', '6', '7']);
  assert.deepEqual(scores(found), [940, 930, 900, 900, 900, 900, 900]);
});

test('rank: at most 50 rows are listed, the total says how many matched, and a limit can be given', () => {
  const many = Array.from({ length: 120 }, (_, i) => item('i' + i, 'Item ' + i));
  const found = P.rank(many, 'item');
  assert.equal(P.MAX_SHOWN, 50);
  assert.equal(found.rows.length, 50);
  assert.equal(found.total, 120);
  assert.deepEqual(ids(found).slice(0, 3), ['i0', 'i1', 'i2'], 'a tie keeps the order given: the engine lists the newest chat first');
  assert.equal(P.rank(many, 'item', 5).rows.length, 5);
  for (const odd of [0, -3, 1.5, NaN, '7', null, undefined]) assert.equal(P.rank(many, 'item', odd).rows.length, 50, String(odd));
  const none = P.rank(many, '');
  assert.equal(none.rows.length, 50);
  assert.equal(none.total, 120);
  assert.ok(none.rows.every((r) => r.score === 0 && r.marks.length === 0 && r.via === ''));
  assert.deepEqual(ids(none).slice(0, 2), ['i0', 'i1'], 'with nothing typed the order is the one given');
});

test('rank: capitals, accents, extra spaces and a very long search are all read the same way', () => {
  const items = [item('a', 'Café au lait'), item('b', 'Naïve  plan'), item('c', 'a'.repeat(80))];
  assert.deepEqual(ids(P.rank(items, 'CAFE')), ['a']);
  assert.deepEqual(ids(P.rank(items, 'cafÉ')), ['a']);
  const spaced = P.rank(items, '  naive    PLAN  ');
  assert.deepEqual(ids(spaced), ['b']);
  assert.equal(spaced.rows[0].score, 1000, 'the two spaces in the name are read as one');
  assert.deepEqual(spaced.rows[0].marks, [[0, 11]], 'and the marks still fit the name as it is written');
  const long = P.rank(items, 'a'.repeat(200));
  assert.equal(long.rows[0].item.id, 'c', 'only the first 80 letters are read');
  assert.equal(long.rows[0].score, 1000);
  for (const blank of ['', '   ', '\t\n', null, undefined]) {
    const all = P.rank(items, blank);
    assert.equal(all.total, 3, JSON.stringify(blank));
    assert.ok(all.rows.every((r) => r.score === 0));
  }
  assert.equal(P.rank(items, 42).total, 0, 'a number is searched as its digits');
  assert.equal(P.rank([item('n', 'Room 42')], 42).rows[0].score, 700 - 2.5);
});

test('rank: rows without an id or a name are left out, and nothing that is not a list is searched', () => {
  const bad = [null, undefined, 5, 'text', {}, { id: 'x' }, { label: 'x' }, { id: '', label: 'x' }, { id: 'y', label: '   ' }, { id: 'z', label: 7 }, { id: 3, label: 'number id' }, item('ok', 'Fine')];
  assert.deepEqual(ids(P.rank(bad, '')), ['ok']);
  assert.deepEqual(ids(P.rank(bad, 'fine')), ['ok']);
  assert.equal(P.rank(bad, '').total, 1);
  for (const notAList of ['nope', null, undefined, 7, {}]) {
    assert.deepEqual(P.rank(notAList, 'x'), { rows: [], total: 0 });
    assert.deepEqual(P.rank(notAList, ''), { rows: [], total: 0 });
  }
});

test('rank: the rows come back as they were given, and are not changed', () => {
  const frozen = [item('a', 'Alpha', { keys: Object.freeze(['first']) }), item('b', 'Alphabet')].map((x) => Object.freeze(x));
  const found = P.rank(frozen, 'alpha');
  assert.equal(found.rows[0].item, frozen[0]);
  assert.equal(found.rows[1].item, frozen[1]);
  assert.deepEqual(P.rank(frozen, 'alpha'), found, 'the same search twice gives the same answer');
});

test('rank: an empty search never marks letters, and a search that matches nothing lists nothing', () => {
  const items = [item('a', 'Alpha'), item('b', 'Beta')];
  assert.deepEqual(P.rank(items, 'qqqq'), { rows: [], total: 0 });
});

// ---- marking the letters that matched

test('segments: a name cut into what matched and what did not', () => {
  const seg = P.segments;
  assert.deepEqual(seg('Copy this chat', [[10, 14]]), [{ text: 'Copy this ', hit: false }, { text: 'chat', hit: true }]);
  assert.deepEqual(seg('Copy this chat', [[0, 4], [10, 14]]), [
    { text: 'Copy', hit: true }, { text: ' this ', hit: false }, { text: 'chat', hit: true },
  ]);
  assert.deepEqual(seg('abcdef', [[0, 2], [2, 4]]), [{ text: 'abcd', hit: true }, { text: 'ef', hit: false }], 'ranges that touch are one');
  assert.deepEqual(seg('abcdef', [[1, 3], [2, 5]]), [{ text: 'a', hit: false }, { text: 'bcde', hit: true }, { text: 'f', hit: false }], 'overlaps are one');
  assert.deepEqual(seg('abcdef', [[4, 99]]), [{ text: 'abcd', hit: false }, { text: 'ef', hit: true }], 'past the end is cut off');
  assert.deepEqual(seg('abc', [[-5, 2]]), [{ text: 'ab', hit: true }, { text: 'c', hit: false }], 'before the start is cut off');
  assert.deepEqual(seg('abc', [[4, 6]]), [{ text: 'abc', hit: false }]);
  assert.deepEqual(seg('abc', [[3, 3]]), [{ text: 'abc', hit: false }], 'an empty range marks nothing');
  assert.deepEqual(seg('abcdef', [[5, 2]]), [{ text: 'abcdef', hit: false }], 'a backwards range marks nothing');
  assert.deepEqual(seg('abcdef', [[4, 6], [0, 1]]), [{ text: 'a', hit: true }, { text: 'bcd', hit: false }, { text: 'ef', hit: true }], 'in any order');
  assert.deepEqual(seg('abc', []), [{ text: 'abc', hit: false }]);
  for (const garbage of [null, undefined, 'x', 5, {}, [null], [[1]], [['a', 'b']], [[NaN, 3]], [[0, Infinity, 1]]]) {
    const whole = seg('abc', garbage);
    assert.equal(whole.map((s) => s.text).join(''), 'abc', JSON.stringify(garbage));
  }
  assert.deepEqual(seg('', [[0, 3]]), []);
  assert.deepEqual(seg(null, [[0, 3]]), []);
  assert.deepEqual(seg('Hi \u{1F600} there', [[3, 5]]), [{ text: 'Hi ', hit: false }, { text: '\u{1F600}', hit: true }, { text: ' there', hit: false }]);
});

test('rank + segments: the marked letters fit the name as it is written (accents, spaces, pictures, loose accents)', () => {
  const shown = (label, query) => {
    const row = P.rank([item('x', label)], query).rows[0];
    return P.segments(label, row.marks).filter((s) => s.hit).map((s) => s.text);
  };
  assert.deepEqual(shown('Café au lait', 'cafe'), ['Café']);
  assert.deepEqual(shown('Café au lait', 'cafe'), ['Café'], 'a loose accent stays with its letter');
  assert.deepEqual(shown('Café au lait', 'cafe au'), ['Café au']);
  assert.deepEqual(shown('Naïve  plan', 'naive plan'), ['Naïve  plan'], 'a double space in the name is marked as it is');
  assert.deepEqual(shown('  padded  name', 'name'), ['name']);
  assert.deepEqual(shown('\u{1F600} smile', 'smile'), ['smile']);
  assert.deepEqual(shown('\u{1F600}smile', 'smile'), ['smile'], 'a picture before the letters moves them by two');
  assert.deepEqual(shown('가나', 'ᄀ'), ['가'], 'a letter made of parts is marked whole');
  assert.deepEqual(shown('Plan the garden', 'pln'), ['Pl', 'n']);
  assert.deepEqual(shown('Plan the garden', 'garden plan'), ['Plan', 'garden']);
});

// ---- the arrow keys

test('move: Down and Up go round, and no row chosen yet starts at the first or the last', () => {
  assert.equal(P.move(0, 1, 3), 1);
  assert.equal(P.move(1, 1, 3), 2);
  assert.equal(P.move(2, 1, 3), 0, 'past the last comes back to the first');
  assert.equal(P.move(0, -1, 3), 2, 'before the first goes to the last');
  assert.equal(P.move(2, -1, 3), 1);
  assert.equal(P.move(-1, 1, 3), 0, 'nothing chosen: Down goes to the first');
  assert.equal(P.move(-1, -1, 3), 2, 'nothing chosen: Up goes to the last');
  assert.equal(P.move(null, 1, 3), 0);
  assert.equal(P.move(undefined, -1, 3), 2);
  assert.equal(P.move(7, 1, 3), 0, 'a place that is gone counts as nothing chosen');
  assert.equal(P.move(7, -1, 3), 2);
  assert.equal(P.move(1, 2, 3), 0, 'Page keys jump by more than one');
  assert.equal(P.move(1, -4, 3), 0);
  assert.equal(P.move(0, 1, 1), 0, 'one row stays chosen');
  assert.equal(P.move(0, 1, 0), -1, 'no rows, no choice');
  assert.equal(P.move(0, -1, 0), -1);
  assert.equal(P.move(0, 1, -2), -1);
  assert.equal(P.move(0, 1, NaN), -1);
  assert.equal(P.move(2, NaN, 5), 2, 'a step that is not a number moves nowhere');
  assert.equal(P.move(2, 1.5, 5), 2);
  assert.equal(P.move(2, '1', 5), 2);
});

test('jump: PageDown and PageUp go further and stop at the first and the last row', () => {
  assert.equal(P.PAGE_ROWS, 8);
  assert.equal(P.jump(0, 8, 30), 8);
  assert.equal(P.jump(8, 8, 30), 16);
  assert.equal(P.jump(25, 8, 30), 29, 'the end is the last row, not the first');
  assert.equal(P.jump(29, 8, 30), 29);
  assert.equal(P.jump(3, -8, 30), 0, 'the start is the first row, not the last');
  assert.equal(P.jump(20, -8, 30), 12);
  assert.equal(P.jump(-1, 8, 30), 0, 'nothing chosen: Down goes to the first');
  assert.equal(P.jump(-1, -8, 30), 29, 'nothing chosen: Up goes to the last');
  assert.equal(P.jump(99, 8, 30), 0, 'a place that is gone counts as nothing chosen');
  assert.equal(P.jump(0, 8, 1), 0, 'one row stays chosen');
  assert.equal(P.jump(0, 8, 0), -1, 'no rows, no choice');
  assert.equal(P.jump(0, 8, NaN), -1);
  assert.equal(P.jump(4, NaN, 30), 4);
});

// ---- what the box lists

const sampleParts = (n) => ({
  commands: P.commands({ who: 'Ada', busy: false, canCopy: true, canEdit: true, canRegenerate: true }),
  bots: P.botItems([{ id: 'a', name: 'Ada' }, { id: 'b', name: 'Ben' }], () => 'Haiku 5.5'),
  teams: P.teamItems([{ id: 't', name: 'Study crew' }], () => '2 bots'),
  chats: P.chatItems(Array.from({ length: n }, (_, i) => ({ id: 'c' + i, title: 'Chat number ' + i, updated: '2026-12-07T11:00:00Z' })), () => 'Ada', Date.parse('2026-12-07T12:00:00Z')),
});

test('view: before anything is typed the list is the actions, the newest few chats, the bots, the teams and the Settings pages', () => {
  const found = P.view(sampleParts(40), '');
  assert.deepEqual(ids(found), [
    'new-chat', 'copy-chat', 'edit-last', 'regenerate', 'new-bot', 'new-team', 'shortcuts',
    'chat:c0', 'chat:c1', 'chat:c2', 'chat:c3', 'chat:c4', 'chat:c5',
    'bot:a', 'bot:b', 'team:t',
    'settings:claude', 'settings:local', 'settings:tools', 'settings:console', 'settings:sound', 'settings:skills', 'settings:routines', 'settings:updates',
  ]);
  assert.equal(found.total, 24, 'only the newest ' + P.RECENT_CHATS + ' chats are counted before anything is typed');
  assert.equal(P.RECENT_CHATS, 6);
  assert.ok(found.rows.every((r) => r.score === 0 && r.marks.length === 0 && r.via === ''));
});

test('view: a reply being written puts Stop first', () => {
  const parts = sampleParts(2);
  parts.commands = P.commands({ who: 'Ada', busy: true, canCopy: true });
  assert.deepEqual(ids(P.view(parts, '')).slice(0, 3), ['stop', 'new-chat', 'copy-chat']);
});

test('view: typing searches every chat, not only the newest few', () => {
  const parts = sampleParts(40);
  const found = P.view(parts, 'number 3');
  assert.deepEqual(ids(found).filter((id) => id.startsWith('chat:')), [
    'chat:c3', 'chat:c30', 'chat:c31', 'chat:c32', 'chat:c33', 'chat:c34', 'chat:c35', 'chat:c36', 'chat:c37', 'chat:c38', 'chat:c39',
    'chat:c13', 'chat:c23',
  ], 'the words that start with 3 come first, then the 3 inside 13 and 23');
  assert.ok(ids(found).includes('chat:c39'), 'a chat far down the list is found');
  assert.equal(P.view(parts, '   ').total, 24, 'a search of only spaces is no search');
});

test('view: rows that match equally keep the order actions, chats, bots, teams, Settings', () => {
  const parts = {
    commands: [item('new-chat', 'Sound mixer', { kind: 'action' }), item('settings:sound', 'Sound', { kind: 'settings' })],
    chats: [item('chat:1', 'Sound check')],
    bots: [item('bot:1', 'Sound bot')],
    teams: [item('team:1', 'Sound team')],
  };
  assert.deepEqual(ids(P.view(parts, 'sound')), ['settings:sound', 'new-chat', 'chat:1', 'bot:1', 'team:1'], 'the exact name wins, then the order given');
  assert.deepEqual(ids(P.view(parts, 'sound ')), ['settings:sound', 'new-chat', 'chat:1', 'bot:1', 'team:1']);
  parts.commands[1].label = 'Sounds';
  assert.deepEqual(ids(P.view(parts, 'sou')), ['new-chat', 'chat:1', 'bot:1', 'team:1', 'settings:sound'], 'all start with it: the actions, the chats, the bots, the teams, then the Settings pages');
});

test('view: missing or odd lists are left out, and a limit can be given', () => {
  assert.deepEqual(P.view(undefined, '').rows, []);
  assert.deepEqual(P.view(null, 'x').rows, []);
  assert.deepEqual(P.view({}, '').rows, []);
  assert.deepEqual(P.view({ commands: 'no', bots: 7, teams: null, chats: {} }, '').rows, []);
  assert.deepEqual(P.view({ commands: [null, 3, item('new-chat', 'New chat', { kind: 'action' })] }, '').rows.map((r) => r.item.id), ['new-chat']);
  assert.equal(P.view(sampleParts(40), '', 5).rows.length, 5);
  assert.equal(P.view(sampleParts(40), '', 5).total, 24);
});

test('status: the line under the rows, and what a screen reader hears', () => {
  assert.equal(P.status(0, 0, true), 'Nothing matches.');
  assert.equal(P.status(0, 0, false), 'Nothing to show yet.');
  assert.equal(P.status(1, 1, true), '1 result.');
  assert.equal(P.status(2, 2, true), '2 results.');
  assert.equal(P.status(24, 24, false), '24 results.');
  assert.equal(P.status(50, 51, true), 'Showing 50 of 51. Type more letters to narrow them.');
  assert.equal(P.status(50, 1203, true), 'Showing 50 of 1,203. Type more letters to narrow them.');
  assert.equal(P.status(50, 1234567, true), 'Showing 50 of 1,234,567. Type more letters to narrow them.');
  assert.equal(P.status(5, 3, true), '5 results.', 'a total smaller than the rows shown is not believed');
  assert.equal(P.status(-4, 9, true), 'Nothing matches.');
  assert.equal(P.status(NaN, NaN, false), 'Nothing to show yet.');
  assert.equal(P.status('3', '3', true), 'Nothing matches.', 'numbers only');
});

// ---- how long ago

test('ago: a few words for how long ago a chat was written', () => {
  const now = Date.parse('2026-12-07T12:00:00Z');
  const at = (seconds) => new Date(now - seconds * 1000).toISOString();
  const day = 86400;
  const table = [
    [0, 'just now'], [59, 'just now'], [60, '1 min ago'], [45 * 60, '45 min ago'], [3599, '59 min ago'],
    [3600, '1 hour ago'], [7200, '2 hours ago'], [day - 1, '23 hours ago'], [day, 'yesterday'], [2 * day - 1, 'yesterday'],
    [2 * day, '2 days ago'], [30 * day, '30 days ago'], [31 * day, '1 month ago'], [59 * day, '1 month ago'], [60 * day, '2 months ago'],
    [359 * day, '11 months ago'], [360 * day, '1 year ago'], [364 * day, '1 year ago'], [365 * day, '1 year ago'], [729 * day, '1 year ago'], [730 * day, '2 years ago'],
  ];
  for (const [seconds, words] of table) assert.equal(P.ago(at(seconds), now), words, seconds + ' seconds');
  assert.equal(P.ago(new Date(now + 5000).toISOString(), now), 'just now', 'a clock that is a little ahead');
  for (const bad of ['', 'yesterday', null, undefined, 'not a date', {}]) assert.equal(P.ago(bad, now), '', String(bad));
  assert.equal(P.ago(new Date().toISOString()), 'just now', 'without a time given it uses the clock');
});

// ---- the rows the page offers

test('commands: the rows of the box, in order, and only the ones that can be used now', () => {
  const idsOf = (ctx) => P.commands(ctx).map((c) => c.id);
  const settings = P.TABS.map((t) => 'settings:' + t.tab);
  assert.deepEqual(idsOf({}), ['new-chat', 'new-bot', 'new-team', 'shortcuts', ...settings]);
  assert.deepEqual(idsOf({ canCopy: true, canEdit: true, canRegenerate: true }),
    ['new-chat', 'copy-chat', 'edit-last', 'regenerate', 'new-bot', 'new-team', 'shortcuts', ...settings]);
  assert.deepEqual(idsOf({ busy: true }).slice(0, 2), ['stop', 'new-chat'], 'Stop comes first while a reply is being written');
  assert.deepEqual(idsOf(null), idsOf({}));
  assert.deepEqual(idsOf(undefined), idsOf({}));
  assert.deepEqual(idsOf('text'), idsOf({}));
  const mia = P.commands({ who: '  Mia  ', busy: true });
  assert.equal(mia[0].hint, 'Mia is answering');
  assert.equal(mia[1].hint, 'with Mia');
  assert.equal(P.commands({ busy: true })[0].hint, '');
  assert.equal(P.commands({})[0].hint, '');
  const all = P.commands({ busy: true, canCopy: true, canEdit: true, canRegenerate: true, who: 'Mia' });
  assert.equal(new Set(all.map((c) => c.id)).size, all.length, 'every id is used once');
  for (const row of all) {
    assert.ok(P.KINDS[row.kind], row.id + ' has a kind the box can name');
    assert.ok(typeof row.label === 'string' && row.label.trim() !== '', row.id);
    assert.ok(Array.isArray(row.keys) && row.keys.every((k) => typeof k === 'string' && k.trim() !== ''), row.id);
    assert.ok(row.boost >= 0 && row.boost <= 40, row.id);
    assert.equal(typeof row.hint, 'string', row.id);
  }
});

test('commands: the words a person would type bring up the right row first', () => {
  const rows = P.commands({ who: 'Mia', canCopy: true, canEdit: true, canRegenerate: true });
  const first = (q) => P.rank(rows, q).rows[0].item.id;
  const table = {
    'new chat': 'new-chat', new: 'new-chat', 'new bot': 'new-bot', 'new team': 'new-team', copy: 'copy-chat', transcript: 'copy-chat',
    edit: 'edit-last', resend: 'edit-last', regen: 'regenerate', retry: 'regenerate', shortcuts: 'shortcuts', hotkeys: 'shortcuts',
    ollama: 'settings:local', volume: 'settings:sound', 'api key': 'settings:claude', updates: 'settings:updates',
    routines: 'settings:routines', 'bot tools': 'settings:tools', web: 'settings:tools', skills: 'settings:skills', console: 'settings:console',
  };
  for (const [query, id] of Object.entries(table)) assert.equal(first(query), id, query);
  assert.equal(P.rank(rows, 'zzzzzz').total, 0);
  const stop = P.commands({ busy: true, who: 'Mia', canCopy: true });
  assert.equal(P.rank(stop, 'st').rows[0].item.id, 'stop', 'Stop is ahead of everything that starts with the same letters');
});

test('tabOf: a Settings row opens its own tab, and nothing else opens one', () => {
  for (const tab of P.TABS) assert.equal(P.tabOf('settings:' + tab.tab), tab.tab);
  for (const bad of ['settings:', 'settings:nope', 'settings', 'bot:settings:claude', 'new-chat', '', null, undefined, 5, {}]) {
    assert.equal(P.tabOf(bad), '', String(bad));
  }
});

test('the Settings rows are the Settings tabs of the page, in the same order, with the same words', () => {
  const html = read('web/index.html');
  const tabs = [...html.matchAll(/<button id="tab-([a-z]+)"[^>]*data-tab="([a-z]+)">([^<]+)/g)].map((m) => ({ id: m[1], tab: m[2], label: m[3].trim() }));
  assert.equal(tabs.length, 8, 'the page has eight tabs');
  assert.deepEqual(P.TABS.map((t) => ({ id: t.tab, tab: t.tab, label: t.label })), tabs);
});

test('every word that finds a Settings tab is a word the page really uses', () => {
  const files = fs.readdirSync(path.join(ROOT, 'web')).filter((f) => f !== 'palette.js' && /\.(html|js)$/.test(f));
  const page = P.fold(files.map((f) => read('web/' + f)).join('\n')).text;
  const missing = [];
  for (const tab of P.TABS) {
    for (const phrase of [tab.label].concat(tab.keys)) {
      for (const word of P.fold(phrase).text.split(' ')) if (!page.includes(word)) missing.push(tab.tab + ': ' + phrase + ' (' + word + ')');
    }
  }
  assert.deepEqual(missing, [], 'a search word that the page never says finds a tab for no reason');
});

test('SHORTCUTS: the keys the box lists', () => {
  assert.deepEqual(P.SHORTCUTS[0], { keys: ['Ctrl', 'K'], what: 'Open the search box' });
  for (const line of P.SHORTCUTS) {
    assert.ok(Array.isArray(line.keys) && line.keys.length >= 1 && line.keys.length <= 2, line.what);
    assert.ok(line.keys.every((k) => typeof k === 'string' && k !== ''), line.what);
    assert.ok(typeof line.what === 'string' && line.what.length > 5, line.keys.join('+'));
    if (line.either) assert.equal(line.keys.length, 2, 'only two keys can be alternatives');
  }
  assert.equal(new Set(P.SHORTCUTS.map((l) => l.keys.join('+'))).size, P.SHORTCUTS.length, 'a key is listed once');
  // A line that needs something names a need the page can tell (only the skills so far); the words for the line without it
  // are only given for a line that needs something, and are real words.
  for (const line of P.SHORTCUTS) {
    if ('needs' in line) assert.equal(line.needs, 'skills', line.what);
    if ('without' in line) {
      assert.ok('needs' in line, 'words for a missing need on a line that needs nothing: ' + line.what);
      assert.ok(typeof line.without === 'string' && line.without.length > 5 && line.without !== line.what, line.what);
    }
  }
  assert.deepEqual(P.SHORTCUTS.filter((l) => l.needs).map((l) => l.keys.join('+')), ['/', '↑+↓'], 'the lines that wait for a skill');
});

test('shortcutsFor: the "/" line is listed only when a skill is saved, and the arrow keys line stops speaking of the skills menu', () => {
  const keysOf = (lines) => lines.map((l) => l.keys.join('+'));
  const withSkills = P.shortcutsFor({ skills: 2 });
  assert.deepEqual(keysOf(withSkills), ['Ctrl+K', 'Enter', 'Shift+Enter', '/', '↑+↓', 'Esc']);
  assert.equal(withSkills[3].what, 'At the start of a message: pick skills for this chat');
  assert.equal(withSkills[4].what, 'Move along the rows of the search box or the skills menu');
  assert.equal(withSkills[4].either, true);
  // one skill is enough, and a skill count that is a long list is no different
  assert.deepEqual(P.shortcutsFor({ skills: 1 }), withSkills);
  assert.deepEqual(P.shortcutsFor({ skills: 30 }), withSkills);

  const none = P.shortcutsFor({ skills: 0 });
  assert.deepEqual(keysOf(none), ['Ctrl+K', 'Enter', 'Shift+Enter', '↑+↓', 'Esc']);
  assert.equal(none[3].what, 'Move along the rows of the search box');
  assert.equal(none[3].either, true, 'the arrow keys are still two ways to do one thing');
  // Nothing else changes: the other four lines are the very ones in the list, with the same words
  for (const line of none.filter((l) => l.keys.join('+') !== '↑+↓')) {
    const same = P.SHORTCUTS.find((s) => s.keys.join('+') === line.keys.join('+'));
    assert.equal(line.what, same.what);
    assert.deepEqual(line.keys, same.keys);
  }
  // What the page can pass that does not mean "there are skills" lists none
  for (const odd of [undefined, null, {}, 'skills', 3, { skills: 0 }, { skills: -1 }, { skills: NaN }, { skills: Infinity },
    { skills: '2' }, { skills: true }, { skills: [1, 2] }, { skill: 5 }]) {
    assert.deepEqual(P.shortcutsFor(odd), none, JSON.stringify(odd));
  }
  // The lines are copies: changing one changes neither the list nor the next answer
  withSkills[0].keys.push('X');
  withSkills[0].what = 'changed';
  assert.deepEqual(P.SHORTCUTS[0], { keys: ['Ctrl', 'K'], what: 'Open the search box' });
  assert.deepEqual(P.shortcutsFor({ skills: 2 })[0], { keys: ['Ctrl', 'K'], what: 'Open the search box' });
  // The lines have the shape the page paints: keys, what, and either only when it is true
  for (const line of P.shortcutsFor({ skills: 2 })) {
    assert.deepEqual(Object.keys(line).filter((k) => !['keys', 'what', 'either'].includes(k)), [], line.what);
    if ('either' in line) assert.equal(line.either, true);
  }
});

// ---- bots, teams and chats as rows

test('botItems and teamItems: one row each, named as the page names them', () => {
  const bots = [{ id: 'b1', name: '  Mia  ', model: 'm1' }, { id: 'b2', name: '' }, { id: '', name: 'No id' }, null, 7, { name: 'Only a name' }];
  assert.deepEqual(P.botItems(bots, (b) => b.model || ''), [
    { id: 'bot:b1', kind: 'bot', label: 'Mia', hint: 'm1', keys: [], boost: 0 },
    { id: 'bot:b2', kind: 'bot', label: 'Bot', hint: '', keys: [], boost: 0 },
  ]);
  assert.deepEqual(P.botItems([{ id: 'x', name: 'Zed' }]), [{ id: 'bot:x', kind: 'bot', label: 'Zed', hint: '', keys: [], boost: 0 }]);
  assert.deepEqual(P.teamItems([{ id: 't1', name: 'Build crew' }, { id: 't2' }], () => '3 bots'), [
    { id: 'team:t1', kind: 'team', label: 'Build crew', hint: '3 bots', keys: [], boost: 0 },
    { id: 'team:t2', kind: 'team', label: 'Team', hint: '3 bots', keys: [], boost: 0 },
  ]);
  for (const notAList of [null, undefined, 'x', 3, {}]) {
    assert.deepEqual(P.botItems(notAList), []);
    assert.deepEqual(P.teamItems(notAList), []);
    assert.deepEqual(P.chatItems(notAList), []);
  }
});

test('chatItems: the title, the bot or team it belongs to, and how long ago', () => {
  const now = Date.parse('2026-12-07T12:00:00Z');
  const chats = [
    { id: 'c1', title: 'Plan the board', updated: '2026-12-07T11:30:00Z', botId: 'b1' },
    { id: 'c2', title: '', updated: 'garbage' },
    { id: 'c3', title: '  Two\n lines  ', updated: '2026-12-06T11:00:00Z', botId: 'b9' },
    { title: 'No id' },
  ];
  assert.deepEqual(P.chatItems(chats, (c) => (c.botId === 'b1' ? 'Mia' : ''), now), [
    { id: 'chat:c1', kind: 'chat', label: 'Plan the board', hint: 'Mia · 30 min ago', keys: [], boost: 0 },
    { id: 'chat:c2', kind: 'chat', label: 'New chat', hint: '', keys: [], boost: 0 },
    { id: 'chat:c3', kind: 'chat', label: 'Two lines', hint: 'yesterday', keys: [], boost: 0 },
  ]);
  assert.equal(P.chatItems([{ id: 'c1', title: 'x', updated: '2026-12-07T11:59:59Z' }], undefined, now)[0].hint, 'just now');
});

test('chats are found by their title first, then by the bot they belong to', () => {
  const now = Date.parse('2026-12-07T12:00:00Z');
  const owner = (c) => c.who;
  const rows = P.chatItems([
    { id: '1', title: 'Garden plan', who: 'Mia', updated: '2026-12-07T11:00:00Z' },
    { id: '2', title: 'Homework', who: 'Mia', updated: '2026-12-07T10:00:00Z' },
    { id: '3', title: 'Mia is great', who: 'Ben', updated: '2026-12-07T09:00:00Z' },
  ], owner, now);
  const found = P.rank(rows, 'mia');
  assert.deepEqual(ids(found), ['chat:3', 'chat:1', 'chat:2'], 'a title that starts with it first, then the chats of Mia, newest first');
  assert.deepEqual(scores(found), [900, 360, 360]);
});

// ---- a chat as plain text

const CHAT = {
  title: 'Plan the board',
  messages: [
    { id: 'm0', role: 'user', hidden: true, kind: 'intro', text: 'Say hello' },
    { id: 'm1', role: 'assistant', text: 'Hello! I am Mia.' },
    { id: 'm2', role: 'user', text: '  Plan the board  ' },
    { id: 'm3', role: 'assistant', text: 'Here is the plan.\n\n- one\n- two', stopped: true },
    { id: 'm4', role: 'user', text: '', attachments: [{ id: 'u1', name: 'cat.png' }, { id: 'u2' }] },
    { id: 'm5', role: 'assistant', text: '', error: 'No key' },
    { id: 'm6', role: 'user', hidden: true, kind: 'timer', text: 'Keep going' },
    { id: 'm7', role: 'assistant', from: 't1', text: 'Done: the logo.' },
    { id: 'm8', role: 'assistant', from: 'gone', text: 'A teammate who left.' },
    { id: 'm9', role: 'tool', text: 'not words' },
    null,
    { id: 'm10', role: 'user', text: 'Thanks', attachments: [{ id: 'u3', name: 'dog.png' }] },
    { id: 'm11', role: 'assistant', text: 'You are welcome.' },
  ],
};
const NAMES = { you: 'Sam', bot: 'Mia', byId: (id) => ({ t1: 'Ben' }[id] || '') };

test('chatText: the words of a chat, the person’s and the bot’s, and nothing hidden', () => {
  assert.equal(P.chatText(CHAT, NAMES),
    'Plan the board\n\n' +
    'Mia:\nHello! I am Mia.\n\n' +
    'Sam:\nPlan the board\n\n' +
    'Mia:\nHere is the plan.\n\n- one\n- two\n[Stopped]\n\n' +
    'Sam:\n[Picture: cat.png]\n[Picture: image]\n\n' +
    'Ben:\nDone: the logo.\n\n' +
    'Teammate:\nA teammate who left.\n\n' +
    'Sam:\nThanks\n[Picture: dog.png]\n\n' +
    'Mia:\nYou are welcome.\n');
});

test('chatText: names fall back to You and Assistant, a missing title is Chat, and a chat with no words is empty', () => {
  const small = { messages: [{ role: 'user', text: 'Hi' }, { role: 'assistant', text: 'Hello' }] };
  assert.equal(P.chatText(small), 'Chat\n\nYou:\nHi\n\nAssistant:\nHello\n');
  assert.equal(P.chatText(small, null), 'Chat\n\nYou:\nHi\n\nAssistant:\nHello\n');
  assert.equal(P.chatText(Object.assign({ title: '   ' }, small), { you: ' ', bot: '' }), 'Chat\n\nYou:\nHi\n\nAssistant:\nHello\n');
  assert.equal(P.chatText({ title: ' Long\n title ', messages: small.messages }, { you: 'Al', bot: 'Bo' }), 'Long title\n\nAl:\nHi\n\nBo:\nHello\n');
  for (const empty of [null, undefined, {}, { title: 'x' }, { title: 'x', messages: [] }, { messages: 'text' }, { messages: [{ role: 'user', hidden: true, text: 'x' }] },
    { messages: [{ role: 'assistant', text: '   ' }] }, { messages: [{ role: 'user', text: '', attachments: [] }] }, 'text', 5]) {
    assert.equal(P.chatText(empty, NAMES), '', JSON.stringify(empty));
  }
  assert.equal(P.chatText({ messages: [{ role: 'user', text: 'a', attachments: 'not a list' }] }), 'Chat\n\nYou:\na\n');
  assert.equal(P.chatText({ messages: [{ role: 'assistant', text: 'a', stopped: true, attachments: [{ name: 'x' }] }] }), 'Chat\n\nAssistant:\na\n[Stopped]\n', 'only the person’s pictures are listed');
  assert.equal(P.chatText({ messages: [{ role: 'user', text: 'a', stopped: true }] }), 'Chat\n\nYou:\na\n', 'only a reply can be stopped');
  assert.equal(P.chatText({ messages: [{ role: 'assistant', from: 't1', text: 'a' }] }, { byId: 'not a function', bot: 'Mia' }), 'Chat\n\nTeammate:\na\n');
});

test('chatText: a teammate that is gone is still named by the answer, as the thread names it', () => {
  const gone = { messages: [
    { role: 'assistant', from: 't9', from_name: 'Zed', text: 'Done: the map.' },
    { role: 'assistant', from: 't1', from_name: 'Old name', text: 'Done: the logo.' },
    { role: 'assistant', from: 't9', from_name: '  ', text: 'Done: the rest.' },
    { role: 'assistant', from: 't9', text: 'And one with no name at all.' },
    { role: 'assistant', text: 'Mine.', from_name: 'Not a teammate' },
  ] };
  assert.equal(P.chatText(gone, NAMES),
    'Chat\n\nZed:\nDone: the map.\n\nBen:\nDone: the logo.\n\nTeammate:\nDone: the rest.\n\nTeammate:\nAnd one with no name at all.\n\nMia:\nMine.\n',
    'a name known now wins over the saved one; a saved name comes before "Teammate"; a lead\'s own answer ignores it');
  assert.equal(P.chatText({ messages: [{ role: 'assistant', from: 't9', from_name: ' Zed\n the  Great ', text: 'a' }] }, { bot: 'Mia' }),
    'Chat\n\nZed the Great:\na\n', 'the saved name is tidied like the others');
});

// ---- edit and regenerate

test('editable: the last message of the person, when no reply is being written', () => {
  const msgs = [
    { id: 'a', role: 'user', hidden: true, kind: 'intro', text: 'hello' },
    { id: 'b', role: 'assistant', text: 'Hi' },
    { id: 'c', role: 'user', text: 'One' },
    { id: 'd', role: 'assistant', text: 'Reply' },
    { id: 'e', role: 'user', hidden: true, kind: 'timer', text: 'go on' },
    { id: 'f', role: 'assistant', text: 'More' },
  ];
  assert.equal(P.editable(msgs, false), 2, 'the hidden rounds after it do not count');
  assert.equal(P.editable(msgs, true), -1, 'not while a reply is being written');
  assert.equal(P.editable(msgs.slice(0, 2), false), -1, 'the hello of a new bot is not theirs');
  assert.equal(P.editable(msgs.slice(0, 3), false), 2);
  assert.equal(P.editable([], false), -1);
  assert.equal(P.editable(null, false), -1);
  assert.equal(P.editable('x', false), -1);
  assert.equal(P.editable([{ id: 'local', role: 'user', text: 'x' }], false), -1, 'still on its way to the engine');
  assert.equal(P.editable([{ role: 'user', text: 'x' }], false), -1, 'no id yet');
  assert.equal(P.editable([{ id: '', role: 'user', text: 'x' }], false), -1);
  assert.equal(P.editable([{ id: 7, role: 'user', text: 'x' }], false), -1);
  assert.equal(P.editable([{ id: 'c', role: 'user', text: 'x' }, { id: 'd', role: 'assistant', text: 'y' }, null, 5], false), 0, 'a broken entry is skipped');
  assert.equal(P.editable([{ id: 'c', role: 'user', text: 'x' }, { id: 'l', role: 'user', text: 'second, not saved yet' }].map((m, i) => (i ? Object.assign({}, m, { id: 'local' }) : m)), false), -1,
    'the last message of the person is the one that counts, even when it cannot be edited yet');
});

test('canRegenerate: the same rule as the Regenerate button', () => {
  const user = { id: 'u', role: 'user', text: 'Q' };
  const reply = { id: 'a', role: 'assistant', text: 'A' };
  assert.equal(P.canRegenerate([user, reply], false), true);
  assert.equal(P.canRegenerate([user, reply], true), false, 'not while a reply is being written');
  assert.equal(P.canRegenerate([user], false), false, 'nothing to answer again');
  assert.equal(P.canRegenerate([reply, user], false), false);
  assert.equal(P.canRegenerate([user, Object.assign({ from: 't1' }, reply)], false), false, 'a teammate’s answer is kept');
  assert.equal(P.canRegenerate([], false), false);
  assert.equal(P.canRegenerate(null, false), false);
  assert.equal(P.canRegenerate([user, null], false), false);
});

// ---- many items, and anything typed

test('20,000 chats are searched quickly', () => {
  const now = Date.parse('2026-12-07T12:00:00Z');
  const chats = Array.from({ length: 20000 }, (_, i) => ({ id: 'c' + i, title: 'Chat about topic ' + (i % 997) + ' and thing ' + i, updated: '2026-12-07T10:00:00Z' }));
  const rows = P.chatItems(chats, () => 'Mia', now);
  assert.equal(rows.length, 20000);
  const timed = (query) => {
    const start = process.hrtime.bigint();
    const found = P.rank(rows, query);
    return { found, ms: Number(process.hrtime.bigint() - start) / 1e6 };
  };
  const first = timed('thing 19999');
  assert.deepEqual(ids(first.found), ['chat:c19999']);
  assert.equal(first.found.total, 1);
  const again = timed('thing 19999');
  assert.deepEqual(ids(again.found), ['chat:c19999']);
  const wide = timed('topic');
  assert.equal(wide.found.total, 20000);
  assert.equal(wide.found.rows.length, 50);
  const fuzzy = timed('cht');
  assert.ok(fuzzy.found.total > 0);
  const nothing = timed('qqqqqq');
  assert.equal(nothing.found.total, 0);
  for (const run of [first, again, wide, fuzzy, nothing]) assert.ok(run.ms < 3000, 'a search took ' + run.ms + ' ms');
});

test('anything typed or pasted is safe to search with', () => {
  const rows = P.commands({ who: 'Mia', canCopy: true });
  const nasty = [
    '.*', '(', '[', '\\', '$^', '??', '|||', 'a'.repeat(5000), '\u0000', '\ud800', '\u{1F600}'.repeat(300), 'x '.repeat(500),
    '́́́', ' ', '\n\t', '<script>', '__proto__', 'constructor', 'toString',
  ];
  for (const query of nasty) {
    const found = P.rank(rows, query);
    assert.ok(found.rows.length <= 50 && found.total >= found.rows.length, JSON.stringify(query.slice(0, 20)));
    for (const row of found.rows) P.segments(row.item.label, row.marks);
  }
});

// A small seeded random generator, so a failure can be repeated.
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('property: for many random names and searches the answer is ordered, marked inside the name, and finds every plain match', () => {
  const alphabet = ['a', 'b', 'c', 'e', 'é', 'E', ' ', ' ', 'İ', '\u{1F600}', 'Z', '-', '1', 'é'];
  for (let seed = 1; seed <= 25; seed += 1) {
    const rand = seeded(seed);
    const pick = (n) => Array.from({ length: n }, () => alphabet[Math.floor(rand() * alphabet.length)]).join('');
    const items = [];
    for (let i = 0; i < 60; i += 1) {
      const label = pick(1 + Math.floor(rand() * 20));
      if (label.trim() !== '') items.push(item('i' + i, label, { boost: rand() < 0.2 ? Math.floor(rand() * 40) : 0 }));
    }
    for (let q = 0; q < 30; q += 1) {
      const from = items[Math.floor(rand() * items.length)].label;
      const query = rand() < 0.5 ? pick(1 + Math.floor(rand() * 4)) : from.slice(Math.floor(rand() * from.length), 1 + Math.floor(rand() * from.length));
      const found = P.rank(items, query);
      const where = 'seed ' + seed + ' query ' + JSON.stringify(query);
      assert.equal(found.rows.length, Math.min(found.total, 50), where);
      const order = new Map(items.map((x, i) => [x.id, i]));
      for (let k = 1; k < found.rows.length; k += 1) {
        const before = found.rows[k - 1];
        const after = found.rows[k];
        assert.ok(before.score >= after.score, 'not in order: ' + where);
        if (before.score === after.score) assert.ok(order.get(before.item.id) < order.get(after.item.id), 'a tie lost its order: ' + where);
      }
      for (const row of found.rows) {
        const cut = P.segments(row.item.label, row.marks);
        assert.equal(cut.map((s) => s.text).join(''), row.item.label, 'the pieces are the name: ' + where);
        assert.ok(cut.every((s, k) => s.text !== '' && (k === 0 || s.hit !== cut[k - 1].hit)), 'pieces alternate: ' + where);
      }
      // A row whose name has what was typed inside it is always found, and at least as high as the steps say.
      const typed = P.fold(query).text;
      if (typed !== '') {
        const everyone = P.rank(items, query, 1000);
        const present = new Map(everyone.rows.map((r) => [r.item.id, r]));
        for (const x of items) {
          const name = P.fold(x.label).text;
          if (!name.includes(typed)) continue;
          const row = present.get(x.id);
          assert.ok(row, x.label + ' has ' + typed + ' inside but was not found: ' + where);
          const floor = name === typed ? 1000 : name.startsWith(typed) ? 900 : 450;
          assert.ok(row.score >= floor, x.label + ' scored ' + row.score + ', the step says at least ' + floor + ': ' + where);
        }
      }
    }
  }
});

test('this file never touches the page, so it runs the same here and in the app', () => {
  const source = read('web/palette.js');
  assert.ok(!/\b(document|window|localStorage|fetch|navigator)\b/.test(source.replace(/\/\/.*$/gm, '')), 'no page references');
});
