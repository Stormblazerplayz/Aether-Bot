// Tests for web/skills.js: the rules for skills in the page. Run with: node --test tests/test_skills.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const S = require('../web/skills.js');

// The limits and the sentences are read from the engine's own source, so the page cannot drift from it.
const cpp = fs.readFileSync(path.join(ROOT, 'src', 'skills.cpp'), 'utf8');
const header = fs.readFileSync(path.join(ROOT, 'src', 'skills.h'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'src', 'app.cpp'), 'utf8');

test('the limits match the engine (src/skills.h)', () => {
  assert.equal(S.MAX_SKILLS, 30);
  assert.equal(S.MAX_NAME, 40);
  assert.equal(S.MAX_TEXT, 2000);
  assert.equal(S.MAX_CHAT, 3);
  assert.equal(S.MAX_BOT, 6);
  assert.match(header, /kMaxSkills\s*=\s*30/);
  assert.match(header, /kSkillNameChars\s*=\s*40/);
  assert.match(header, /kSkillTextChars\s*=\s*2000/);
  assert.match(header, /kMaxChatSkills\s*=\s*3/);
  assert.match(header, /kMaxBotSkills\s*=\s*6/);
});

test('the sentences match the engine', () => {
  assert.ok(cpp.includes('"Give the skill a name."'));
  assert.ok(cpp.includes('"Write what the bot should do when it uses this skill."'));
  assert.ok(cpp.includes('"There is already a skill called \\"'));
  assert.ok(app.includes('"A bot can have up to "'));
  assert.ok(app.includes('"A chat can have up to "'));
  assert.ok(app.includes('"One of those skills is not in the library."'));
});

test('a name is one line with single spaces, at most 40 characters', () => {
  assert.equal(S.cleanName('  Quiz   me  '), 'Quiz me');
  assert.equal(S.cleanName('a\tb​c'), 'a bc');
  assert.equal(S.cleanName('x'.repeat(41)).length, 40);
  assert.equal(S.cleanName('y'.repeat(39) + ' z'), 'y'.repeat(39));
  assert.equal(S.cleanName('   '), '');
});

test('steps keep line breaks, drop hidden characters, and make blank runs one blank line', () => {
  assert.equal(S.cleanText('a  \r\n\r\n\r\nb  '), 'a\n\nb');
  assert.equal(S.cleanText('   x'), 'x');
  assert.equal(S.cleanText('a\u0001b'), 'ab');
  assert.equal(S.cleanText('a\tb'), 'a\tb');
  assert.equal(S.cleanText('   \n  '), '');
  assert.equal(S.cleanText('one\ntwo'), 'one\ntwo');
  assert.equal(S.cleanText('\n\nfirst\n\n\n\nsecond\n\n'), 'first\n\nsecond');
});

test('the length of steps counts characters, not bytes', () => {
  assert.equal(S.sizeOf('x'.repeat(2000)), 2000);
  assert.equal(S.sizeOf('é'.repeat(5)), 5);
  assert.equal(S.sizeOf('😀😀'), 2);
});

test('a new skill is refused with the engine\'s words', () => {
  const library = [{ id: 'a', name: 'Quiz me' }];
  assert.equal(S.problemWith('   ', 'Steps.', library, ''), 'Give the skill a name.');
  assert.equal(S.problemWith('Blank', ' \n ', library, ''), 'Write what the bot should do when it uses this skill.');
  assert.equal(S.problemWith('Long', 'x'.repeat(2001), library, ''),
    'What the bot should do can be up to 2000 characters.');
  assert.equal(S.problemWith('  quiz   ME ', 'Other.', library, ''), 'There is already a skill called "Quiz me".');
  assert.equal(S.problemWith('Fresh', 'Steps.', library, ''), '');
  assert.equal(S.problemWith('x'.repeat(2000), 'y'.repeat(2000), [], ''), '');
});

test('the library is full at 30 skills, and a skill may keep its own name when edited', () => {
  const full = Array.from({ length: 30 }, (_, i) => ({ id: 'id' + i, name: 'Skill ' + (i + 1) }));
  assert.equal(S.problemWith('Skill 31', 'Steps.', full, ''),
    'The library has 30 skills, which is the most. Delete one first.');
  assert.equal(S.problemWith('Skill 1', 'New steps.', full, 'id0'), '');
  assert.equal(S.problemWith('skill 2', 'New steps.', full, 'id0'), 'There is already a skill called "Skill 2".');
});

test('turning a skill on stops at 6 for a bot and 3 for a chat, and off always works', () => {
  let bot = [];
  for (let i = 1; i <= 6; i++) bot = S.toggle(bot, 's' + i, true, 'bot').ids;
  assert.equal(bot.length, 6);
  const refused = S.toggle(bot, 's7', true, 'bot');
  assert.equal(refused.problem, 'A bot can have up to 6 skills turned on.');
  assert.deepEqual(refused.ids, bot);
  assert.deepEqual(S.toggle(bot, 's3', false, 'bot').ids, ['s1', 's2', 's4', 's5', 's6']);

  const chat = S.toggle(S.toggle(S.toggle([], 'a', true, 'chat').ids, 'b', true, 'chat').ids, 'c', true, 'chat');
  assert.deepEqual(chat.ids, ['a', 'b', 'c']);
  assert.equal(S.toggle(chat.ids, 'd', true, 'chat').problem, 'A chat can have up to 3 skills turned on.');
  assert.equal(S.toggle(['a', 'b', 'c'], 'a', true, 'chat').problem, '');
});

test('ids that are not in the library, and repeats, are left out in order', () => {
  const library = [{ id: 'a' }, { id: 'b' }];
  assert.deepEqual(S.onlyKnown(['b', 'x', 'a', 'b'], library), ['b', 'a']);
  assert.deepEqual(S.onlyKnown(undefined, library), []);
});

test('a library row shows the first line of its steps, cut at 90 characters', () => {
  assert.equal(S.previewOf('\n\nAsk one question.\nWait.'), 'Ask one question.');
  assert.equal(S.previewOf('z'.repeat(200)).length, 90);
  assert.equal(S.previewOf('z'.repeat(200)).slice(-1), '…');
  assert.equal(S.countLine(2, 6), '2 of 6');
});

// ---- the "/" menu, and a reply kept as a skill
test('slashWord: the word after a slash, an empty word for a lone slash, and nothing for any other text', () => {
  assert.equal(S.slashWord('/'), '');
  assert.equal(S.slashWord('/wee'), 'wee');
  assert.equal(S.slashWord('/Weekly-report'), 'Weekly-report');
  assert.equal(S.slashWord('/quiz_me'), 'quiz_me');
  // A space, a second slash, a line break or anything before the slash means it is not asking for the menu.
  for (const plain of ['', 'hello', 'hi /quiz', '/ ', '/quiz me', '/usr/bin', '//', ' /quiz', '/quiz\n', '/a\nb', null, undefined, 5]) {
    assert.equal(S.slashWord(plain), null, JSON.stringify(plain));
  }
});

test('matching: names that hold the word, whatever the capitals, spaces and hyphens, in the order of the library', () => {
  const library = [
    { id: 'a', name: 'Weekly report' }, { id: 'b', name: 'Quiz me' }, { id: 'c', name: 'Report card' }, { id: 'd', name: 'Quiz-Me Harder' },
  ];
  const ids = (word) => S.matching(library, word).map((skill) => skill.id);
  assert.deepEqual(ids(''), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids('REPORT'), ['a', 'c']);
  assert.deepEqual(ids('weekly-rep'), ['a']);
  assert.deepEqual(ids('quizme'), ['b', 'd']);
  assert.deepEqual(ids('quiz_me'), ['b', 'd']);
  assert.deepEqual(ids('zzz'), []);
  assert.equal(S.matching(library, 'quiz')[0], library[1], 'the skills themselves come back, not copies');
  assert.deepEqual(S.matching(undefined, 'a'), []);
  assert.deepEqual(S.matching(null, ''), []);
});

test('nameFromReply: the chat title, made different from the names in the library, or "Saved reply"', () => {
  const library = [{ name: 'Weekly report' }, { name: 'Weekly report 2' }];
  assert.equal(S.nameFromReply('Trip plan', library), 'Trip plan');
  assert.equal(S.nameFromReply('weekly  REPORT', library), 'weekly REPORT 3');
  assert.equal(S.nameFromReply('', []), 'Saved reply');
  assert.equal(S.nameFromReply('   ', []), 'Saved reply');
  assert.equal(S.nameFromReply(undefined, [{ name: 'Saved reply' }]), 'Saved reply 2');
  assert.equal(S.nameFromReply('Trip plan', undefined), 'Trip plan');
});

test('nameFromReply: a long title is cut to 40 characters, also when the number has to fit, and the library accepts it', () => {
  const long = 'x'.repeat(60);
  assert.equal(S.nameFromReply(long, []), 'x'.repeat(40));
  const taken = S.nameFromReply(long, [{ id: 'q', name: 'x'.repeat(40) }]);
  assert.equal(taken, 'x'.repeat(38) + ' 2');
  assert.equal(S.problemWith(taken, 'Steps.', [{ id: 'q', name: 'x'.repeat(40) }], ''), '');
  // Letters outside the basic range count as one character each, never half.
  const faces = S.nameFromReply('😀'.repeat(45), [{ name: '😀'.repeat(40) }]);
  assert.equal([...faces].length, 40);
  assert.equal(faces, '😀'.repeat(38) + ' 2');
});

test('stepsFromReply: a reply is kept as the library keeps text, and says whether any of it was left off', () => {
  assert.deepEqual(S.stepsFromReply('Short\r\n\r\n\r\nreply  '), { text: 'Short\n\nreply', cut: false });
  assert.deepEqual(S.stepsFromReply(''), { text: '', cut: false });
  assert.deepEqual(S.stepsFromReply(undefined), { text: '', cut: false });
  const exact = 'x'.repeat(2000);
  assert.deepEqual(S.stepsFromReply(exact), { text: exact, cut: false });
});

test('stepsFromReply: 2000 characters at most, cut at a space when one is near, and the result is always accepted', () => {
  const noSpace = S.stepsFromReply('x'.repeat(2500));
  assert.equal(noSpace.cut, true);
  assert.equal(noSpace.text.length, 2000);
  const words = S.stepsFromReply('word '.repeat(600));
  assert.equal(words.cut, true);
  assert.equal(words.text.length, 1999);
  assert.ok(words.text.endsWith('word'), 'a word is not split');
  const lines = S.stepsFromReply(('line of text\n').repeat(300));
  assert.equal(lines.cut, true);
  assert.ok(lines.text.length <= 2000 && !/\s$/.test(lines.text), 'nothing is left hanging at the end');
  assert.ok(['line', 'of', 'text'].includes(lines.text.split(/\s+/).pop()), 'a word is not split');
  const wide = S.stepsFromReply('😀'.repeat(2500));
  assert.equal(S.sizeOf(wide.text), 2000);
  for (const made of [noSpace, words, lines, wide]) assert.equal(S.problemWith('A name', made.text, [], ''), '');
});
