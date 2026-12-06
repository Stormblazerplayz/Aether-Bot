// Tests for web/prompts.js: the size meter, the default words for the bot editor, and what Save sends.
// Run with: node --test tests/test_prompts.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const P = require('../web/prompts.js');

// What the engine allows, read from its own header, so the two cannot drift apart.
const config = fs.readFileSync(path.join(ROOT, 'src', 'config.h'), 'utf8');
const number = (name) => Number(new RegExp('inline constexpr size_t ' + name + ' = (\\d+);').exec(config)[1]);

// The shape of what the engine sends in state().roles: one entry for each role.
const ROLES = [
  { id: 'helper', label: 'Helper', defaultInstructions: 'You are a helper.\n\nAs a helper\n- Lead with the answer.' },
  { id: 'coder', label: 'Coder', defaultInstructions: 'You are a coder.\n\nAs a coder\n- Test with real numbers.' },
  { id: 'lead', label: 'Team lead', defaultInstructions: 'You are a team lead.' },
  { id: 'plain', label: 'Plain', defaultInstructions: '' },
];
const SHIPPED = 'You are Lightning, a builder.\n\nAs a builder\n- Say what done looks like.';

test('the limit here is the limit of the engine', () => {
  assert.equal(P.MAX_CHARS, number('kMaxInstructionChars'));
  assert.equal(P.MAX_CHARS, 20000);
});

test('the same words: line endings and blank space at the edges do not count', () => {
  assert.equal(P.normalize('  a\r\nb\rc  \n'), 'a\nb\nc');
  assert.equal(P.normalize(null), '');
  assert.equal(P.normalize(undefined), '');
  assert.ok(P.sameText('one\r\ntwo', 'one\ntwo'));
  assert.ok(P.sameText('  one two\n\n', 'one two'));
  assert.ok(P.sameText('', '   \n'));
  assert.ok(!P.sameText('one two', 'one  two'), 'a space inside the words is a difference');
  assert.ok(!P.sameText('One', 'one'), 'capitals are a difference');
  assert.ok(!P.sameText('a', ''));
});

test('characters are counted as letters, not bytes', () => {
  assert.equal(P.countChars(''), 0);
  assert.equal(P.countChars(null), 0);
  assert.equal(P.countChars('abc'), 3);
  assert.equal(P.countChars('a\r\nb'), 3, 'a Windows line break is one character');
  assert.equal(P.countChars('café'), 4);
  assert.equal(P.countChars('😀'), 1, 'an emoji is one character, not two halves');
  assert.equal(P.countChars('üüü'), 3);
});

test('tokens are estimated at one for every four characters, rounded up', () => {
  assert.equal(P.estimateTokens(''), 0);
  assert.equal(P.estimateTokens('a'), 1);
  assert.equal(P.estimateTokens('abcd'), 1);
  assert.equal(P.estimateTokens('abcde'), 2);
  assert.equal(P.estimateTokens('x'.repeat(1000)), 250);
  assert.equal(P.estimateTokens('x'.repeat(1001)), 251);
  assert.equal(P.estimateTokens('x'.repeat(20000)), 5000);
  assert.equal(P.estimateTokens('😀'.repeat(8)), 2, 'eight emoji are eight characters');
});

test('numbers get commas every three digits', () => {
  assert.deepEqual([0, 7, 999, 1000, 12345, 20000, 1234567].map(P.withCommas),
    ['0', '7', '999', '1,000', '12,345', '20,000', '1,234,567']);
});

test('the meter: exact lines and where each warning begins', () => {
  const at = (size) => P.sizeNote('x'.repeat(size));
  assert.deepEqual(P.sizeNote(''), {
    chars: 0, tokens: 0, max: 20000, level: 'empty', tail: '', line: 'About 0 tokens · 0 of 20,000 characters',
  });
  assert.deepEqual(at(1000), {
    chars: 1000, tokens: 250, max: 20000, level: 'ok', tail: '', line: 'About 250 tokens · 1,000 of 20,000 characters',
  });
  assert.equal(at(11999).level, 'ok');
  assert.equal(at(12000).level, 'long');
  assert.equal(at(12000).tokens, 3000);
  assert.equal(at(12000).tail, 'Long words are read again with every message.');
  assert.equal(at(17999).level, 'long');
  assert.equal(at(18000).level, 'near');
  assert.equal(at(18000).tokens, 4500);
  assert.equal(at(18000).tail, 'Close to the limit.');
  assert.equal(at(19999).level, 'near');
  assert.equal(at(20000).level, 'full');
  assert.equal(at(20000).tail, 'That is the limit.');
  assert.equal(at(20000).line, 'About 5,000 tokens · 20,000 of 20,000 characters');
  assert.equal(at(20001).level, 'full', 'over the limit is still full, never a new level');
  assert.equal(P.sizeNote('hello').line, 'About 2 tokens · 5 of 20,000 characters');
});

test('the default for the form as it stands', () => {
  const plain = (form) => P.defaultFor(form, ROLES, SHIPPED);
  assert.equal(plain({ builtin: '', lightning: false, role: 'helper' }), ROLES[0].defaultInstructions);
  assert.equal(plain({ builtin: '', lightning: false, role: 'coder' }), ROLES[1].defaultInstructions);
  assert.equal(plain({ builtin: '', lightning: false, role: 'lead' }), 'You are a team lead.');
  assert.equal(plain({ builtin: '', lightning: false, role: 'plain' }), '');
  assert.equal(plain({ builtin: '', lightning: false, role: 'astronaut' }), ROLES[0].defaultInstructions, 'an unknown role gets the helper');
  assert.equal(plain({ builtin: '', lightning: false }), ROLES[0].defaultInstructions, 'no role gets the helper');
  assert.equal(plain({ builtin: '', lightning: true, role: 'coder' }), '', 'a bot built on Lightning has none of its own');
  assert.equal(plain({ builtin: 'lightning', lightning: false, role: 'builder' }), SHIPPED, 'Lightning follows what ships with Aether');
  assert.equal(plain({ builtin: 'lightning', lightning: true, role: 'coder' }), SHIPPED, 'and nothing changes that');
  assert.equal(plain({ builtin: 'claude', lightning: false, role: 'plain' }), '');
  assert.equal(plain({ builtin: 'claude', lightning: false, role: 'coder' }), ROLES[1].defaultInstructions);
  assert.equal(plain(null), ROLES[0].defaultInstructions);
  assert.equal(P.defaultFor({ role: 'coder' }, [], SHIPPED), '', 'no roles from the engine: nothing');
  assert.equal(P.defaultFor({ role: 'coder' }, undefined, SHIPPED), '');
  assert.equal(P.defaultFor({ role: 'coder' }, [{ id: 'coder' }], SHIPPED), '', 'a role without words');
  assert.equal(P.defaultFor({ builtin: 'lightning' }, ROLES, undefined), '');
});

test('changing the role or the Lightning switch: the old default makes way, the person\'s words stay', () => {
  const helper = ROLES[0].defaultInstructions;
  const coder = ROLES[1].defaultInstructions;
  assert.equal(P.swapBox(helper, helper, coder), coder, 'an unchanged box takes the new default');
  assert.equal(P.swapBox(helper.replace(/\n/g, '\r\n'), helper, coder), coder, 'line endings do not matter');
  assert.equal(P.swapBox('  ' + helper + '\n\n', helper, coder), coder, 'blank space at the edges does not matter');
  assert.equal(P.swapBox('Always rhyme.', helper, coder), 'Always rhyme.', 'the person\'s own words stay');
  assert.equal(P.swapBox(helper + ' Be brief.', helper, coder), helper + ' Be brief.', 'an edit stays');
  assert.equal(P.swapBox('', helper, coder), '', 'a box the person emptied stays empty');
  assert.equal(P.swapBox('', '', helper), helper, 'Lightning off: an empty box that was the default gets the role words');
  assert.equal(P.swapBox(helper, helper, ''), '', 'Lightning on: the role words go, there is nothing of its own');
  assert.equal(P.swapBox('Always rhyme.', '', helper), 'Always rhyme.', 'words on top of Lightning stay');
  assert.equal(P.swapBox(null, '', helper), helper);
  assert.equal(P.swapBox(helper, helper, null), '');
});

test('what Save sends: null for the default, the words for anything else', () => {
  const helper = ROLES[0].defaultInstructions;
  assert.equal(P.toSaved(helper, helper), null);
  assert.equal(P.toSaved(helper.replace(/\n/g, '\r\n'), helper), null, 'line endings do not matter');
  assert.equal(P.toSaved('  ' + helper + ' \n', helper), null);
  assert.equal(P.toSaved(helper + ' More.', helper), helper + ' More.');
  assert.equal(P.toSaved('Always rhyme.', helper), 'Always rhyme.');
  assert.equal(P.toSaved('  Always rhyme.\n', helper), '  Always rhyme.\n', 'the words are sent as typed');
  assert.equal(P.toSaved('', helper), '', 'emptied on purpose: no words of its own');
  assert.equal(P.toSaved('  \n  ', helper), '', 'only blank space is the same as nothing');
  assert.equal(P.toSaved('', ''), null, 'nothing, where nothing is the default');
  assert.equal(P.toSaved('   ', ''), null);
  assert.equal(P.toSaved('Extra words', ''), 'Extra words');
  assert.equal(P.toSaved(undefined, ''), null);
});

test('what the box holds for a saved bot', () => {
  assert.equal(P.toBox(null, 'the default'), 'the default', 'null follows the default');
  assert.equal(P.toBox('Always rhyme.', 'the default'), 'Always rhyme.');
  assert.equal(P.toBox('', 'the default'), '', 'empty on purpose stays empty');
  assert.equal(P.toBox(undefined, 'the default'), 'the default');
  assert.equal(P.toBox(null, undefined), '');
  assert.equal(P.toBox(5, 'the default'), 'the default', 'anything that is not text follows the default');
});

test('saving and opening again gives back the same box (nothing is lost on the way)', () => {
  const helper = ROLES[0].defaultInstructions;
  for (const box of [helper, 'Always rhyme.', '', helper + ' More.', '  spaced out  ']) {
    const sent = P.toSaved(box, helper);
    const reopened = P.toBox(sent, helper);
    assert.ok(P.sameText(reopened, box), JSON.stringify(box) + ' came back as ' + JSON.stringify(reopened));
  }
});

test('the line under the box, for every kind of bot', () => {
  const helper = ROLES[0].defaultInstructions;
  const back = ' Reset to default puts back the default for the Helper role.';
  const rules = 'No words of its own, only the rules every bot follows.';
  const row = { builtin: '', lightning: false, role: 'helper' };
  assert.deepEqual(P.status(row, helper, helper, 'Helper'),
    { kind: 'default', line: 'The default for the Helper role. It gets better when Aether does.' });
  assert.deepEqual(P.status(row, 'Always rhyme.', helper, 'Helper'), { kind: 'own', line: 'Your own words.' + back });
  assert.deepEqual(P.status(row, '', helper, 'Helper'), { kind: 'empty', line: rules + back });
  assert.deepEqual(P.status({ builtin: '', lightning: false, role: 'lead' }, 'x', 'You are a team lead.', 'Team lead'),
    { kind: 'own', line: 'Your own words. Reset to default puts back the default for the Team lead role.' });
  // plain: there is no default to put back
  const plain = { builtin: '', lightning: false, role: 'plain' };
  assert.deepEqual(P.status(plain, '', '', 'Plain'), { kind: 'empty', line: 'Plain Claude, plus the rules every bot follows.' });
  assert.deepEqual(P.status(plain, 'Be kind.', '', 'Plain'), { kind: 'own', line: 'Your own words.' });
  // built on Lightning
  const on = { builtin: '', lightning: true, role: 'helper' };
  assert.deepEqual(P.status(on, '', '', 'Helper'), { kind: 'empty', line: "Just Lightning's way of working, nothing added." });
  assert.deepEqual(P.status(on, '  \n', '', 'Helper'), { kind: 'empty', line: "Just Lightning's way of working, nothing added." });
  assert.deepEqual(P.status(on, 'Be kind.', '', 'Helper'),
    { kind: 'own', line: "Added after Lightning's way of working. Where they differ, these words win." });
  // Lightning itself
  const own = { builtin: 'lightning', lightning: false, role: 'builder' };
  assert.deepEqual(P.status(own, SHIPPED, SHIPPED, 'Builder'),
    { kind: 'default', line: 'These are the instructions that come with Aether. They get better when Aether does.' });
  assert.deepEqual(P.status(own, SHIPPED.replace(/\n/g, '\r\n'), SHIPPED, 'Builder').kind, 'default');
  assert.deepEqual(P.status(own, 'Short.', SHIPPED, 'Builder'),
    { kind: 'own', line: 'Your own words. Reset to default puts back the ones that come with Aether.' });
  assert.deepEqual(P.status(own, '', SHIPPED, 'Builder'), {
    kind: 'empty',
    line: 'No words of its own, only the rules every bot follows. Reset to default puts back the ones that come with Aether.',
  });
  assert.equal(P.status(row, helper, helper).line, 'The default for the Helper role. It gets better when Aether does.', 'no label: Helper');
});

test('this file never touches the page, so it runs the same here and in the app', () => {
  const source = fs.readFileSync(path.join(ROOT, 'web', 'prompts.js'), 'utf8');
  assert.ok(!/\b(document|window|localStorage|fetch)\b/.test(source.replace(/\/\/.*$/gm, '')), 'no page references');
});
