// Tests for web/memory.js: the rules for a bot's notes in the bot editor. Run with: node --test tests/test_memory.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const M = require('../web/memory.js');
const C = require('../web/companions.js');

// What the engine allows and says, read from its own source, so the two cannot drift apart.
const header = fs.readFileSync(path.join(ROOT, 'src', 'tools.h'), 'utf8');
const engine = fs.readFileSync(path.join(ROOT, 'src', 'tools.cpp'), 'utf8');
const number = (name) => Number(new RegExp('inline constexpr size_t ' + name + ' = (\\d+);').exec(header)[1]);

const FACE = '\u{1f600}'; // one character that takes four bytes
const same = (a, b, what) => assert.deepEqual(a, b, what);

test('the limits here are the limits of the engine', () => {
  assert.equal(M.MAX_NOTES, number('kMaxNotes'));
  assert.equal(M.MAX_NOTE, number('kNoteChars'));
  assert.equal(M.MAX_NOTES, 30);
  assert.equal(M.MAX_NOTE, 200);
});

test('the sentences are the sentences of the engine', () => {
  for (const sentence of [M.SAYS.empty, M.SAYS.repeat, M.SAYS.other]) {
    assert.ok(engine.includes('"' + sentence + '"'), 'the engine says: ' + sentence);
  }
  // The two sentences with a number in them are built from pieces; the pieces are the engine's.
  for (const piece of ['"A note can have "', '" characters at most. This one has "', '"The notes are full ("', '" of "',
    '"). Delete one first."']) {
    assert.ok(engine.includes(piece), 'the engine has the piece ' + piece);
  }
  assert.equal(M.tooLong(201), 'A note can have 200 characters at most. This one has 201.');
  assert.equal(M.tooLong(500), 'A note can have 200 characters at most. This one has 500.');
  assert.equal(M.fullLine(), 'The notes are full (30 of 30). Delete one first.');
});

test('cleanNote keeps a note the way the engine does', () => {
  const cases = [
    ['Likes cats', 'Likes cats'],
    ['  Likes   cats  ', 'Likes cats'],
    ['line one\nline two', 'line one line two'],
    ['a\r\n\r\nb', 'a b'],
    ['tab\tseparated', 'tab separated'],
    ['no\u00a0break\u3000space', 'no break space'],
    ['Caf\u00e9 \u200bmenu', 'Caf\u00e9 menu'],
    ['bidi \u202eevil\u202c text', 'bidi evil text'],
    ['trailing\u200b ', 'trailing'],
    // A space that was in front of a hidden character at the end is the last thing the engine trims.
    ['trailing \u200b', 'trailing'],
    ['one\u0000two', 'onetwo'],
    ['emoji ' + FACE + ' ok', 'emoji ' + FACE + ' ok'],
    // The engine collapses spaces first and drops hidden characters second, so a space that was behind a hidden
    // character at the front is kept. The page does the same, so what it counts is what the engine keeps.
    ['\u200b  abc', ' abc'],
    ['', ''],
    [null, ''],
    [undefined, ''],
    [42, '42'],
  ];
  for (const [raw, want] of cases) same(M.cleanNote(raw), want, JSON.stringify(raw));
});

test('cleanNote knows every space and every hidden character the engine knows, and no others', () => {
  const range = (from, to) => Array.from({ length: to - from + 1 }, (_, n) => from + n);
  const at = (cp) => String.fromCodePoint(cp);
  // is_space_cp (src/util.cpp): these join words like a plain space does, and are trimmed at the ends.
  const spaces = [...range(0x09, 0x0d), ...range(0x1c, 0x20), 0x85, 0xa0, 0x1680, ...range(0x2000, 0x200a), 0x2028,
    0x2029, 0x202f, 0x205f, 0x3000];
  // is_hidden_cp (src/messages.cpp), without the two line separators that count as spaces first: these vanish.
  const hidden = [...range(0x00, 0x08), ...range(0x0e, 0x1b), ...range(0x7f, 0x84), ...range(0x86, 0x9f),
    ...range(0x200b, 0x200f), ...range(0x202a, 0x202e), ...range(0x2066, 0x2069), 0xfeff];
  // Just outside both lists: ordinary characters, kept as they are.
  const plain = [0x21, 0x7e, 0xa1, 0x167f, 0x1681, 0x2010, 0x2027, 0x2030, 0x205e, 0x2060, 0x2065, 0x206a, 0x3001,
    0xfefe, 0xff00];
  assert.equal(spaces.length, 5 + 5 + 1 + 1 + 1 + 11 + 2 + 1 + 1 + 1);
  assert.equal(hidden.length, 9 + 14 + 6 + 26 + 5 + 5 + 4 + 1);
  for (const cp of spaces) {
    const name = 'U+' + cp.toString(16);
    same(M.cleanNote('a' + at(cp) + at(cp) + 'b'), 'a b', name + ' between words');
    same(M.cleanNote(at(cp) + 'a' + at(cp)), 'a', name + ' at the ends');
  }
  for (const cp of hidden) same(M.cleanNote('a' + at(cp) + 'b'), 'ab', 'U+' + cp.toString(16));
  for (const cp of plain) same(M.cleanNote('a' + at(cp) + 'b'), 'a' + at(cp) + 'b', 'U+' + cp.toString(16));
});

test('cleanNote and the starter rules of Companions are one rule: the engine clean_line', () => {
  const alphabet = ['a', ' ', '\n', '\t', '\u00a0', '\u200b', '\u202e', '\ufeff', '\u3000', '\u00e9', FACE, '.', '\u0000',
    '\u001c', '\u0085', '\u2028'];
  let checked = 0;
  const walk = (prefix, depth) => {
    same(M.cleanNote(prefix), C.cleanLine(prefix), JSON.stringify(prefix));
    checked += 1;
    if (depth === 0) return;
    for (const piece of alphabet) walk(prefix + piece, depth - 1);
  };
  walk('', 4);
  assert.equal(checked, 1 + 16 + 256 + 4096 + 65536);
});

test('sizeOf counts characters, not bytes', () => {
  const cases = [['', 0], ['abc', 3], ['\u00e9', 1], [FACE, 1], [FACE + FACE, 2], ['a' + FACE + '\u00e9', 3], [null, 0]];
  for (const [text, want] of cases) assert.equal(M.sizeOf(text), want, JSON.stringify(text));
});

test('hasWords wants a letter, a digit or a character that is not plain ASCII', () => {
  // Both ends of each range are words, and the characters just outside them are not.
  const yes = ['a', 'z', 'A', 'Z', '0', '7', '9', '\u00e9', FACE, '...ok', '  x  ', '\u4e2d'];
  const no = ['', ' ', '...', '!?', '__', '- - -', '\t\n', '@[`{/:', String.fromCharCode(0x7f), null, undefined];
  for (const text of yes) assert.equal(M.hasWords(text), true, JSON.stringify(text));
  for (const text of no) assert.equal(M.hasWords(text), false, JSON.stringify(text));
});

test('sameWords ignores spacing and ASCII capitals, and nothing else', () => {
  assert.equal(M.sameWords('Likes   CATS'), 'likes cats');
  assert.equal(M.sameWords(' likes\ncats '), 'likes cats');
  assert.equal(M.sameWords('AZ  Az aZ az'), 'az az az az', 'the first and the last capital fold too');
  assert.equal(M.sameWords('@[`{'), '@[`{', 'and the characters next to them do not');
  assert.equal(M.sameWords('\u00c9COLE'), '\u00c9cole', 'only ASCII capitals fold, as in the engine');
  assert.notEqual(M.sameWords('\u00c9cole'), M.sameWords('\u00e9cole'));
  assert.equal(M.sameWords(''), '');
});

test('check lets a good note through exactly as the engine will keep it', () => {
  same(M.check('  Likes   cats ', [], -1), { text: 'Likes cats', problem: '' });
  same(M.check('Likes cats', ['Lives in Leeds'], -1), { text: 'Likes cats', problem: '' });
  same(M.check('Likes cats', undefined, undefined), { text: 'Likes cats', problem: '' });
  same(M.check('Likes cats', 'not a list', -1), { text: 'Likes cats', problem: '' });
});

test('check refuses a note with no words in it', () => {
  for (const raw of ['', '   ', '\n\t', '...', '!?', '\u200b', null, undefined]) {
    same(M.check(raw, [], -1).problem, 'A note needs some words in it.', JSON.stringify(raw));
  }
});

test('check never cuts a note: 200 characters fit, 201 are a problem with the whole text kept', () => {
  for (const letter of ['a', '\u00e9', FACE]) {
    same(M.check(letter.repeat(200), [], -1), { text: letter.repeat(200), problem: '' });
    const long = M.check(letter.repeat(201), [], -1);
    assert.equal(long.problem, 'A note can have 200 characters at most. This one has 201.');
    assert.equal(long.text, letter.repeat(201), 'the text is kept whole');
  }
  // The count is of the tidied text: spaces at the end do not count, a run of spaces counts once.
  assert.equal(M.check('b'.repeat(200) + '   \n ', [], -1).problem, '');
  assert.equal(M.check('d'.repeat(100) + '   \t  ' + 'd'.repeat(100), [], -1).problem,
    'A note can have 200 characters at most. This one has 201.');
  assert.equal(M.check('c'.repeat(500), [], -1).problem, 'A note can have 200 characters at most. This one has 500.');
});

test('check refuses a repeat when adding, and tells the same note from another note when editing', () => {
  const notes = ['Likes cats', 'Lives in Leeds'];
  assert.equal(M.check('likes   CATS', notes, -1).problem, 'That note is already there.');
  assert.equal(M.check('Lives in Leeds', notes, -1).problem, 'That note is already there.');
  // A note is not "another note" to itself: the same words, or other capitals, are fine.
  assert.equal(M.check('Likes cats', notes, 0).problem, '');
  assert.equal(M.check('LIKES CATS', notes, 0).problem, '');
  assert.equal(M.check('Likes dogs', notes, 0).problem, '');
  // Words that another note has are not.
  assert.equal(M.check('lives in  LEEDS', notes, 0).problem, 'Another note already says that.');
  assert.equal(M.check('Likes cats', notes, 1).problem, 'Another note already says that.');
  // Capitals outside ASCII are different words, as in the engine.
  assert.equal(M.check('\u00c9cole', ['\u00e9cole'], -1).problem, '');
});

test('check knows when the notes are full, and a full list can still be edited', () => {
  const full = Array.from({ length: 30 }, (_, n) => 'Note ' + n);
  assert.equal(M.check('Note 30', full, -1).problem, 'The notes are full (30 of 30). Delete one first.');
  assert.equal(M.check('Note 30', full.slice(0, 29), -1).problem, '');
  assert.equal(M.check('First note', full, 0).problem, '');
  assert.equal(M.check('Note 1', full, 0).problem, 'Another note already says that.');
});

test('check says what is wrong first in the order the engine does: words, length, room, repeat', () => {
  const full = Array.from({ length: 30 }, (_, n) => 'Note ' + n);
  assert.equal(M.check('   ', full, -1).problem, 'A note needs some words in it.');
  assert.equal(M.check('x'.repeat(201), full, -1).problem, 'A note can have 200 characters at most. This one has 201.');
  assert.equal(M.check('Note 3', full, -1).problem, 'The notes are full (30 of 30). Delete one first.');
  assert.equal(M.check('Note 3', full.slice(0, 29), -1).problem, 'That note is already there.');
});

test('counter shows what the note will have and when it is too much', () => {
  same(M.counter(''), { size: 0, label: '0 / 200', over: false });
  same(M.counter('  a  '), { size: 1, label: '1 / 200', over: false });
  same(M.counter('a'.repeat(200)), { size: 200, label: '200 / 200', over: false });
  same(M.counter('a'.repeat(201)), { size: 201, label: '201 / 200', over: true });
  same(M.counter(FACE.repeat(200)), { size: 200, label: '200 / 200', over: false });
  same(M.counter('a'.repeat(200) + '    '), { size: 200, label: '200 / 200', over: false });
});

test('countLine says how many notes there are', () => {
  const cases = [[0, 'No notes yet'], [1, '1 of 30 notes'], [2, '2 of 30 notes'], [29, '29 of 30 notes'],
    [30, '30 of 30 notes, full'], [31, '31 of 30 notes, full'], [-4, 'No notes yet'], [NaN, 'No notes yet'],
    [undefined, 'No notes yet'], ['7', '7 of 30 notes'], [2.7, '2 of 30 notes'], [0.9, 'No notes yet']];
  for (const [count, want] of cases) assert.equal(M.countLine(count), want, String(count));
});

test('tidyList shows the notes as the bot uses them', () => {
  same(M.tidyList(['  Spaced   out  ', 5, '', null, '...ok', 'Keep', '\u200b', '   ', { a: 1 }, ['x']]),
    ['Spaced out', '...ok', 'Keep']);
  same(M.tidyList('not a list'), []);
  same(M.tidyList(undefined), []);
  same(M.tidyList([]), []);
  // A note longer than 200 characters is cut, as the engine cuts it, and the cut does not leave a space at the end.
  same(M.tidyList(['a'.repeat(250)]), ['a'.repeat(200)]);
  same(M.tidyList(['a'.repeat(199) + ' bbb']), ['a'.repeat(199)]);
  same(M.tidyList([FACE.repeat(250)]), [FACE.repeat(200)]);
  // The bot uses the first 30.
  const many = Array.from({ length: 40 }, (_, n) => 'Note ' + n);
  const kept = M.tidyList(many);
  assert.equal(kept.length, 30);
  assert.equal(kept[29], 'Note 29');
  // Tidying twice changes nothing.
  const messy = [' a  b ', 'c\nd', 7, 'e\u200bf', 'x'.repeat(300)];
  same(M.tidyList(M.tidyList(messy)), M.tidyList(messy));
});

test('the three requests have the shape the engine reads', () => {
  same(M.addBody('Likes cats'), { change: 'add', text: 'Likes cats' });
  same(M.editBody(2, 'Old words', 'New words'), { change: 'edit', index: 2, was: 'Old words', text: 'New words' });
  same(M.removeBody(0, 'Old words'), { change: 'remove', index: 0, was: 'Old words' });
  same(Object.keys(M.editBody(0, 'a', 'b')).sort(), ['change', 'index', 'text', 'was']);
  same(Object.keys(M.removeBody(0, 'a')).sort(), ['change', 'index', 'was']);
  same(Object.keys(M.addBody('a')).sort(), ['change', 'text']);
  // The index goes as a number and the words as text, whatever they were.
  assert.equal(typeof M.addBody(5).text, 'string');
  assert.equal(typeof M.editBody(3, 7, 8).index, 'number');
  assert.equal(M.editBody(3, 7, 8).was, '7');
  assert.equal(M.removeBody(3, 7).was, '7');
});

test('the module has no page in it', () => {
  const code = fs.readFileSync(path.join(ROOT, 'web', 'memory.js'), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.ok(!/document|window|localStorage|fetch\(/.test(code));
});
