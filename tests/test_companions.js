// Tests for web/companions.js: the ready-made bots and the rules for starter buttons. Run with: node --test tests/test_companions.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const C = require('../web/companions.js');
const Icons = require('../web/icons.js');

// What the engine allows, read from its own header, so the two cannot drift apart.
const config = fs.readFileSync(path.join(ROOT, 'src', 'config.h'), 'utf8');
const number = (name) => Number(new RegExp('inline constexpr size_t ' + name + ' = (\\d+);').exec(config)[1]);
const list = (name) => {
  const body = new RegExp(name + '\\[\\] = \\{([^}]*)\\}').exec(config)[1];
  return [...body.matchAll(/"([a-z]+)"/g)].map((m) => m[1]);
};

test('the limits here are the limits of the engine', () => {
  assert.equal(C.MAX_NAME, number('kMaxBotNameChars'));
  assert.equal(C.MAX_INSTRUCTIONS, number('kMaxInstructionChars'));
  assert.equal(C.MAX_STARTERS, number('kMaxStarters'));
  assert.equal(C.MAX_STARTER, number('kMaxStarterChars'));
});

// The roles the engine has (src/prompts.cpp), read from its own list so the two cannot drift apart.
const prompts = fs.readFileSync(path.join(ROOT, 'src', 'prompts.cpp'), 'utf8');
const roleIds = () => {
  const body = /const std::vector<Role>& roles\(\) \{([\s\S]*?)\n\}/.exec(prompts)[1];
  return [...body.matchAll(/\{"([a-z]+)", "/g)].map((m) => m[1]);
};

test('every companion has a role the engine has, and fills it into the form', () => {
  const roles = roleIds();
  assert.deepEqual(roles, ['helper', 'builder', 'coder', 'researcher', 'writer', 'tutor', 'planner', 'lead', 'plain']);
  for (const p of C.PRESETS) {
    assert.ok(roles.includes(p.role), p.id + ' has the role "' + p.role + '"');
    assert.notEqual(p.role, 'lead', p.id + ': a companion is not a team lead');
    assert.notEqual(p.role, 'plain', p.id + ': a companion has words of its own, so it is not plain');
    assert.equal(C.fieldsOf(p, []).role, p.role, p.id + ' passes its role to the form');
  }
  // the roles are chosen to fit: a coach that checks code is a coder, a planner plans
  assert.equal(C.byId('code-coach').role, 'coder');
  assert.equal(C.byId('goal-planner').role, 'planner');
  assert.equal(C.byId('story-maker').role, 'writer');
  assert.equal(C.byId('study-buddy').role, 'tutor');
});

test('there are twelve companions, each with its own id and its own name', () => {
  assert.equal(C.PRESETS.length, 12);
  const ids = C.PRESETS.map((p) => p.id);
  assert.equal(new Set(ids).size, 12);
  assert.ok(ids.every((id) => /^[a-z]+(-[a-z]+)*$/.test(id)), ids.join());
  assert.equal(new Set(C.PRESETS.map((p) => p.name.toLowerCase())).size, 12);
});

test('every companion is a bot the engine will accept', () => {
  const icons = list('kBotIcons');
  const colors = list('kBotColors');
  assert.equal(icons.length, 15);
  assert.deepEqual(icons, Icons.NAMES, 'the icons of the engine and of the page agree');
  for (const p of C.PRESETS) {
    const here = p.id + ': ';
    assert.ok(p.name.length > 0 && [...p.name].length <= C.MAX_NAME, here + 'name');
    assert.equal(p.name, p.name.trim(), here + 'name is trimmed');
    assert.ok(icons.includes(p.icon), here + 'icon ' + p.icon);
    assert.ok(colors.includes(p.color), here + 'colour ' + p.color);
    assert.equal(typeof p.lightning, 'boolean', here + 'lightning');
    assert.equal(typeof p.proactive, 'boolean', here + 'proactive');
    assert.ok(typeof p.tagline === 'string' && p.tagline.length >= 20 && p.tagline.length <= 90, here + 'tagline ' + p.tagline.length);
    assert.ok(p.instructions.length >= 350 && [...p.instructions].length <= C.MAX_INSTRUCTIONS, here + 'instructions ' + p.instructions.length);
    assert.ok(!/\r/.test(p.instructions), here + 'unix newlines');
    assert.ok(Array.isArray(p.starters) && p.starters.length >= 3 && p.starters.length <= C.MAX_STARTERS, here + 'starters');
    assert.equal(new Set(p.starters.map((s) => s.toLowerCase())).size, p.starters.length, here + 'starters are different');
    for (const s of p.starters) {
      assert.ok(s.length > 0 && [...s].length <= C.MAX_STARTER, here + 'starter ' + JSON.stringify(s));
      assert.equal(s, C.cleanLine(s), here + 'the engine keeps the starter as it is ' + JSON.stringify(s));
    }
  }
});

test('the companions are told how to work, and read like finished text', () => {
  for (const p of C.PRESETS) {
    assert.ok(p.instructions.startsWith('You are '), p.id + ' starts by saying who it is');
    assert.ok(p.instructions.includes('\nHow you work:\n'), p.id + ' has its rules');
    const rules = p.instructions.split('\nHow you work:\n')[1].split('\n');
    assert.ok(rules.length >= 5 && rules.every((line) => line.startsWith('- ')), p.id + ' has at least five rules, one per line');
    assert.ok(!/TODO|lorem|placeholder|claude|anthropic|grok|gpt/i.test(p.instructions + p.tagline + p.starters.join(' ')), p.id + ' has no leftovers or brand names');
  }
});

test('the faces and colours are spread out, not all the same', () => {
  assert.ok(new Set(C.PRESETS.map((p) => p.icon)).size >= 11);
  assert.equal(new Set(C.PRESETS.map((p) => p.color)).size, 6);
});

test('a companion that waits for you does not carry on without an answer', () => {
  // "Be proactive" tells a bot to go on without waiting. A companion that quizzes, tells a story one scene at a time,
  // runs a game or asks what you play has it off. Ones that plan or explain have it on and give next-step buttons.
  const waiting = ['study-buddy', 'story-maker', 'maths-helper', 'language-partner', 'game-master', 'music-coach', 'art-guide', 'pet-pal'];
  const planning = ['code-coach', 'science-explorer', 'idea-machine', 'goal-planner'];
  assert.equal(waiting.length + planning.length, C.PRESETS.length);
  for (const id of waiting) assert.equal(C.byId(id).proactive, false, id);
  for (const id of planning) assert.equal(C.byId(id).proactive, true, id);
  assert.deepEqual(C.PRESETS.filter((p) => p.lightning).map((p) => p.id), ['code-coach'], 'only Code Coach builds on Lightning');
});

test('a companion that waits for you asks often, and the others use the usual level', () => {
  // The engine's three levels (src/prompts.cpp). A companion that quizzes or tells a story a scene at a time must not be
  // told to decide everything itself, which is what "Big stuff only" and "Full" say; "Ask often" is the one that waits.
  const waiting = ['study-buddy', 'story-maker', 'maths-helper', 'language-partner', 'game-master', 'music-coach', 'art-guide', 'pet-pal'];
  const planning = ['code-coach', 'science-explorer', 'idea-machine', 'goal-planner'];
  for (const id of waiting) {
    assert.equal(C.autonomyOf(C.byId(id)), 'ask', id);
    assert.equal(C.fieldsOf(C.byId(id), []).autonomy, 'ask', id);
  }
  for (const id of planning) {
    assert.equal(C.autonomyOf(C.byId(id)), 'balanced', id);
    assert.equal(C.fieldsOf(C.byId(id), []).autonomy, 'balanced', id);
  }
  assert.equal(waiting.length + planning.length, C.PRESETS.length);
  for (const preset of C.PRESETS) assert.ok(['ask', 'balanced', 'full'].includes(C.fieldsOf(preset, []).autonomy), preset.id);
  // It follows the companion's own switch, not its name: a copy that waits asks, a copy that goes on does not.
  assert.equal(C.autonomyOf({ proactive: false }), 'ask');
  assert.equal(C.autonomyOf({ proactive: true }), 'balanced');
});

test('byId finds a companion and says null for the rest', () => {
  assert.equal(C.byId('study-buddy').name, 'Study Buddy');
  assert.equal(C.byId('pet-pal').icon, 'paw');
  assert.equal(C.byId('nobody'), null);
  assert.equal(C.byId(''), null);
  assert.equal(C.byId(undefined), null);
  assert.equal(C.byId('constructor'), null);
});

test('freeName gives the name, or the name with the next free number', () => {
  assert.equal(C.freeName('Study Buddy', []), 'Study Buddy');
  assert.equal(C.freeName('Study Buddy', ['Lightning', 'Claude']), 'Study Buddy');
  assert.equal(C.freeName('Study Buddy', ['Study Buddy']), 'Study Buddy 2');
  assert.equal(C.freeName('Study Buddy', ['study buddy ']), 'Study Buddy 2');
  assert.equal(C.freeName('Study Buddy', ['Study Buddy', 'Study Buddy 2']), 'Study Buddy 3');
  assert.equal(C.freeName('Study Buddy', ['Study Buddy', 'Study Buddy 3']), 'Study Buddy 2');
  assert.equal(C.freeName('  Study Buddy  ', []), 'Study Buddy');
  assert.equal(C.freeName('Study Buddy', null), 'Study Buddy');
  const long = 'N'.repeat(40);
  const second = C.freeName(long, [long]);
  assert.equal(second, 'N'.repeat(38) + ' 2');
  assert.equal(second.length, 40);
  assert.equal(C.freeName('x'.repeat(60), []), 'x'.repeat(40));
  assert.equal(C.freeName('x'.repeat(37) + ' yyy', ['x'.repeat(37) + ' yy']), 'x'.repeat(37) + ' 2', 'a cut that leaves a space at the end does not leave two before the number');
});

test('fieldsOf gives what the editor fills in, as copies', () => {
  const preset = C.byId('code-coach');
  const fields = C.fieldsOf(preset, ['Code Coach']);
  assert.deepEqual(Object.keys(fields).sort(), ['autonomy', 'color', 'icon', 'instructions', 'lightning', 'name', 'proactive', 'role', 'starters']);
  assert.equal(fields.role, 'coder');
  assert.equal(fields.autonomy, 'balanced', 'a companion that plans or explains uses the usual level');
  assert.equal(fields.name, 'Code Coach 2');
  assert.equal(fields.icon, 'code');
  assert.equal(fields.color, 'aqua');
  assert.equal(fields.lightning, true);
  assert.equal(fields.proactive, true);
  assert.equal(fields.instructions, preset.instructions);
  assert.deepEqual(fields.starters, preset.starters);
  fields.starters.push('changed');
  fields.starters[0] = 'changed too';
  assert.ok(!preset.starters.includes('changed') && preset.starters[0] !== 'changed too', 'the companion itself is not changed');
});

test('cleanLine keeps a line the way the engine does', () => {
  assert.equal(C.cleanLine('  Hello   World  '), 'Hello World');
  assert.equal(C.cleanLine('one\ntwo\r\nthree\tfour'), 'one two three four');
  assert.equal(C.cleanLine('non breaking　and wide'), 'non breaking and wide');
  assert.equal(C.cleanLine('a​b'), 'ab', 'a zero-width character goes');
  assert.equal(C.cleanLine('a‮b⁦c﻿d'), 'abcd', 'text-direction characters and the byte-order mark go');
  assert.equal(C.cleanLine('bell\u0007ring\u007f'), 'bellring', 'control characters go');
  assert.equal(C.cleanLine('a\u001cb'), 'a b', 'a separator control character counts as a space, as in the engine');
  assert.equal(C.cleanLine('a\u0085b'), 'a b');
  assert.equal(C.cleanLine('​ a'), ' a', 'the engine collapses first and drops hidden characters after, so this keeps a leading space');
  assert.equal(C.cleanLine('a ​ b'), 'a  b');
  assert.equal(C.cleanLine('a \u200b'), 'a', 'a space left at the end by a dropped character goes');
  assert.equal(C.cleanLine('naïve café 🚀'), 'naïve café 🚀');
  assert.equal(C.cleanLine(''), '');
  assert.equal(C.cleanLine(null), '');
  assert.equal(C.cleanLine(undefined), '');
  assert.equal(C.cleanLine(42), '42');
});

test('startersFrom turns the lines a person typed into the buttons the engine will keep', () => {
  assert.deepEqual(C.startersFrom(''), { list: [], problem: '' });
  assert.deepEqual(C.startersFrom(null), { list: [], problem: '' });
  assert.deepEqual(C.startersFrom('Quiz me\nTell me a joke'), { list: ['Quiz me', 'Tell me a joke'], problem: '' });
  assert.deepEqual(C.startersFrom('  Quiz   me  \r\n\r\n\n  Tell me a joke  \n'), { list: ['Quiz me', 'Tell me a joke'], problem: '' }, 'spaces, blank lines and Windows line ends');
  assert.deepEqual(C.startersFrom('Quiz me\nquiz   ME\nQUIZ me'), { list: ['Quiz me'], problem: '' }, 'a repeat in any letter case is left out');
  assert.deepEqual(C.startersFrom('...\n"\n?!\nreal one'), { list: ['real one'], problem: '' }, 'a line with no letter or digit is not a button');
  assert.deepEqual(C.startersFrom('7\nÄ'), { list: ['7', 'Ä'], problem: '' }, 'a digit or a letter outside ASCII is enough');
  assert.deepEqual(C.startersFrom('Ä\nä'), { list: ['Ä', 'ä'], problem: '' }, 'only ASCII letters are folded, as in the engine');
  assert.deepEqual(C.startersFrom('Make a list:'), { list: ['Make a list:'], problem: '' });
  assert.deepEqual(C.startersFrom('Quiz me\rTell me a joke'), { list: ['Quiz me', 'Tell me a joke'], problem: '' }, 'a lone carriage return ends a line too');
  assert.deepEqual(C.startersFrom('.'.repeat(100)), { list: [], problem: '' }, 'a long line with no letter or digit is left out, not a problem');
});

test('startersFrom allows four buttons and says so for a fifth', () => {
  assert.deepEqual(C.startersFrom('a1\nb2\nc3\nd4').list, ['a1', 'b2', 'c3', 'd4']);
  assert.equal(C.startersFrom('a1\nb2\nc3\nd4').problem, '');
  const five = C.startersFrom('a1\nb2\nc3\nd4\ne5');
  assert.equal(five.problem, 'A bot can have 4 starter buttons at most.');
  assert.deepEqual(five.list, ['a1', 'b2', 'c3', 'd4'], 'what was fine so far is kept');
  assert.equal(C.startersFrom('a1\nb2\nc3\nd4\n\n...\nD4').problem, '', 'blank, empty and repeated lines are not a fifth button');
});

test('startersFrom allows 80 characters and says so for a longer line', () => {
  const fits = 'x'.repeat(80);
  assert.deepEqual(C.startersFrom(fits), { list: [fits], problem: '' });
  assert.deepEqual(C.startersFrom('é'.repeat(80)).list, ['é'.repeat(80)], 'characters are counted, not bytes');
  assert.deepEqual(C.startersFrom('🚀'.repeat(80)).list, ['🚀'.repeat(80)], 'a character outside the basic plane counts once');
  const tooLong = C.startersFrom('first\n' + 'x'.repeat(81));
  assert.equal(tooLong.problem, 'Line 2 has 81 characters. A starter button can have 80 at most.');
  assert.deepEqual(tooLong.list, ['first']);
  assert.equal(C.startersFrom('x'.repeat(80) + ' more words').problem, 'Line 1 has 91 characters. A starter button can have 80 at most.', 'cut nowhere: the part after the 80th character counts too');
  assert.equal(C.startersFrom('   ' + 'y'.repeat(80) + '   ').problem, '', 'spaces around the words do not count');
});

test('starterText puts a space after a colon so the person can keep typing', () => {
  assert.equal(C.starterText('Review this function for bugs:'), 'Review this function for bugs: ');
  assert.equal(C.starterText('Quiz me on fractions'), 'Quiz me on fractions');
  assert.equal(C.starterText('Why is the sky blue?'), 'Why is the sky blue?');
  assert.equal(C.starterText(''), '');
  assert.equal(C.starterText(null), '');
});

test('every companion starter survives startersFrom unchanged', () => {
  for (const p of C.PRESETS) {
    const typed = C.startersFrom(p.starters.join('\n'));
    assert.equal(typed.problem, '', p.id);
    assert.deepEqual(typed.list, p.starters, p.id);
  }
});

test('the module has no page in it', () => {
  const code = fs.readFileSync(path.join(ROOT, 'web', 'companions.js'), 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
  assert.ok(!/document|window|localStorage|fetch\(/.test(code));
});
