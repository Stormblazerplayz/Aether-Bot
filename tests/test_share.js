// Tests for web/share.js: a bot as a file, and a file read back into the bot editor. Run with: node --test tests/test_share.js
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const S = require('../web/share.js');
const CO = require('../web/companions.js');

const COLORS = ['aqua', 'blue', 'violet', 'amber', 'rose', 'green'];
const ROLES = ['helper', 'builder', 'coder', 'researcher', 'writer', 'tutor', 'planner', 'lead', 'plain'];
const LEVELS = ['ask', 'balanced', 'full'];
const ICONS = ['bolt', 'spark', 'robot', 'book', 'pencil', 'code', 'rocket', 'bulb', 'flask', 'maths', 'music', 'palette', 'game', 'globe', 'paw'];

// A bot as the page holds it from /api/state, with things that must never reach a file.
function savedBot(extra) {
  return Object.assign({
    id: 'bot_1', name: 'Homework Hero', color: 'blue', icon: 'book', model: 'claude-opus-5-5',
    instructions: 'You help me learn fractions.', starters: ['Quiz me', 'Explain it'],
    lightning: false, proactive: true,
    apiKey: 'sk-ant-api03-SECRETSECRET', chats: [{ id: 'c1', text: 'a private chat' }],
    memory: ['my address is 1 Road Lane'], notes: ['a note'],
    consoleAgent: { on: true, agentId: 'agent_abc', environmentId: 'env_abc' },
    teams: ['Crew'], teamId: 'team_1', builtin: '',
  }, extra || {});
}

test('a bot exports exactly the fields a file may hold', () => {
  const data = S.exportBot(savedBot());
  assert.deepEqual(Object.keys(data), ['format', 'version', 'bot']);
  assert.equal(data.format, 'aether-bot');
  assert.equal(data.version, 1);
  assert.deepEqual(Object.keys(data.bot).sort(),
    ['color', 'icon', 'instructions', 'lightning', 'model', 'name', 'proactive', 'starters']);
  // a bot that has a role and a level sends those two as well, and nothing else is added
  const more = S.exportBot(savedBot({ role: 'tutor', autonomy: 'full', defaultInstructions: 'the role words' }));
  assert.deepEqual(Object.keys(more.bot).sort(),
    ['autonomy', 'color', 'icon', 'instructions', 'lightning', 'model', 'name', 'proactive', 'role', 'starters']);
  assert.equal(more.bot.role, 'tutor');
  assert.equal(more.bot.autonomy, 'full');
});

test('a bot that follows its default exports those words in full; its own words go as they are', () => {
  const follows = S.exportBot(savedBot({ instructions: null, role: 'tutor', defaultInstructions: 'The tutor words.' }));
  assert.equal(follows.bot.instructions, 'The tutor words.');
  const own = S.exportBot(savedBot({ instructions: 'Mine.', defaultInstructions: 'The tutor words.' }));
  assert.equal(own.bot.instructions, 'Mine.');
  const blank = S.exportBot(savedBot({ instructions: '', defaultInstructions: 'The tutor words.' }));
  assert.equal(blank.bot.instructions, '', 'words that were cleared stay cleared');
  // on Lightning with no words of its own there is nothing to write out, whatever default the view holds
  const built = S.exportBot(savedBot({ instructions: null, lightning: true, defaultInstructions: 'Should not travel.' }));
  assert.equal(built.bot.instructions, '');
  // no default in the view at all: an empty string, as before
  assert.equal(S.exportBot(savedBot({ instructions: null })).bot.instructions, '');
});

test('the file never holds a key, a chat, a memory note, a Console agent or a team', () => {
  const text = S.fileText(savedBot());
  for (const secret of ['sk-ant', 'SECRETSECRET', 'a private chat', 'my address', 'a note', 'agent_abc', 'env_abc', 'Crew', 'team_1', 'consoleAgent', 'memory', 'chats']) {
    assert.equal(text.includes(secret), false, 'file must not hold: ' + secret);
  }
  assert.equal(text.endsWith('\n'), true);
});

test('a built-in bot is not exported, and a model on this PC does not travel', () => {
  assert.equal(S.exportBot(savedBot({ builtin: 'lightning' })), null);
  assert.equal(S.fileText(savedBot({ builtin: 'claude' })), '');
  const local = S.exportBot(savedBot({ model: 'local:qwen3:4b' }));
  assert.equal('model' in local.bot, false);
});

test('export keeps at most four starters', () => {
  const data = S.exportBot(savedBot({ starters: ['a', 'b', 'c', 'd', 'e'] }));
  assert.equal(data.bot.starters.length, 4);
});

test('a file read back gives the same bot, with the name checked against the bots here', () => {
  const data = S.exportBot(savedBot());
  const read = S.importText(JSON.stringify(data), COLORS, ICONS, []);
  assert.equal(read.ok, true);
  assert.equal(read.fields.name, 'Homework Hero');
  assert.equal(read.fields.color, 'blue');
  assert.equal(read.fields.icon, 'book');
  assert.equal(read.fields.instructions, 'You help me learn fractions.');
  assert.deepEqual(read.fields.starters, ['Quiz me', 'Explain it']);
  assert.equal(read.fields.proactive, true);
  assert.equal(read.fields.lightning, false);
  assert.equal(read.fields.model, 'claude-opus-5-5');
});

test('the role and the level travel in a file and come back for the editor', () => {
  const data = S.exportBot(savedBot({ role: 'tutor', autonomy: 'full' }));
  const read = S.importText(JSON.stringify(data), COLORS, ICONS, [], ROLES, LEVELS);
  assert.equal(read.ok, true);
  assert.equal(read.fields.role, 'tutor');
  assert.equal(read.fields.autonomy, 'full');
  // an old file has neither, and still imports: the editor keeps what it has
  const old = S.exportBot(savedBot());
  const oldRead = S.importText(JSON.stringify(old), COLORS, ICONS, [], ROLES, LEVELS);
  assert.equal(oldRead.ok, true);
  assert.equal('role' in oldRead.fields, false);
  assert.equal('autonomy' in oldRead.fields, false);
  // without the lists the two are left out, never passed on unchecked
  const noLists = S.importText(JSON.stringify(data), COLORS, ICONS, []);
  assert.equal(noLists.ok, true);
  assert.equal('role' in noLists.fields, false);
  assert.equal('autonomy' in noLists.fields, false);
});

test('a role or a level Aether does not have is refused with its name', () => {
  const check = (edit, reason) => {
    const data = S.exportBot(savedBot({ role: 'tutor', autonomy: 'full' }));
    edit(data.bot);
    assert.deepEqual(S.importText(JSON.stringify(data), COLORS, ICONS, [], ROLES, LEVELS), { ok: false, problem: reason });
  };
  check((b) => { b.role = 'wizard'; }, 'The role "wizard" is not one Aether has.');
  check((b) => { b.role = 5; }, 'The role "5" is not one Aether has.');
  check((b) => { b.autonomy = 'reckless'; }, 'The autonomy level "reckless" is not one Aether has.');
  check((b) => { b.autonomy = ''; }, 'The autonomy level "" is not one Aether has.');
});

test('a name already used gets a number, as a companion does', () => {
  const data = S.exportBot(savedBot({ name: 'Study Buddy' }));
  const read = S.importText(JSON.stringify(data), COLORS, ICONS, ['Study Buddy']);
  assert.equal(read.fields.name, 'Study Buddy 2');
});

test('keys, chats and other extra fields in a file are dropped, never copied in', () => {
  const data = S.exportBot(savedBot());
  data.bot.apiKey = 'sk-ant-api03-EVIL';
  data.bot.chats = [{ text: 'x' }];
  data.chats = [{ text: 'y' }];
  data.bot.memory = ['z'];
  const read = S.importText(JSON.stringify(data), COLORS, ICONS, []);
  assert.equal(read.ok, true);
  for (const key of Object.keys(read.fields)) {
    assert.equal(['apiKey', 'chats', 'memory', 'consoleAgent', 'teams', 'id'].includes(key), false, key);
  }
  assert.equal(JSON.stringify(read.fields).includes('EVIL'), false);
});

test('a file of the wrong kind, or of another version, is refused with the reason', () => {
  const good = S.exportBot(savedBot());
  const cases = [
    ['', 'The file is empty.'],
    ['   ', 'The file is empty.'],
    ['{not json', 'This file is not a bot file: it is not readable JSON.'],
    [JSON.stringify(Object.assign({}, good, { format: 'other' })), 'This is not an Aether bot file.'],
    [JSON.stringify(Object.assign({}, good, { version: 2 })), 'This bot file is from another version of Aether.'],
    [JSON.stringify({ format: 'aether-bot', version: 1 }), 'The bot file has no bot in it.'],
  ];
  for (const [text, reason] of cases) {
    assert.deepEqual(S.importText(text, COLORS, ICONS, []), { ok: false, problem: reason }, text.slice(0, 30));
  }
});

test('each field is checked, with the exact limit in the message', () => {
  const base = () => S.exportBot(savedBot());
  const check = (edit, reason) => {
    const data = base();
    edit(data.bot);
    assert.deepEqual(S.importText(JSON.stringify(data), COLORS, ICONS, []), { ok: false, problem: reason });
  };
  check((b) => { b.name = '   '; }, 'The bot file has no name.');
  check((b) => { b.name = 'x'.repeat(CO.MAX_NAME + 1); }, 'The bot name is longer than 40 characters.');
  check((b) => { b.instructions = 'x'.repeat(CO.MAX_INSTRUCTIONS + 1); }, 'The instructions are longer than 20000 characters.');
  check((b) => { b.starters = ['a', 'b', 'c', 'd', 'e']; }, 'A bot has at most 4 starter buttons.');
  check((b) => { b.starters = ['x'.repeat(CO.MAX_STARTER + 1)]; }, 'A starter button is longer than 80 characters.');
  check((b) => { b.starters = ['  ']; }, 'A starter button is empty.');
  check((b) => { b.color = 'pink'; }, 'The colour "pink" is not one Aether has.');
  check((b) => { b.icon = 'skull'; }, 'The icon "skull" is not one Aether has.');
  check((b) => { b.proactive = 'yes'; }, 'The proactive switch must be on or off.');
  check((b) => { b.lightning = 1; }, 'The Lightning switch must be on or off.');
});

test('a file too big to be a bot is refused before it is read', () => {
  const big = ' '.repeat(S.MAX_FILE + 1);
  assert.deepEqual(S.importText(big, COLORS, ICONS, []), { ok: false, problem: 'This file is too big to be a bot.' });
});

test('a file with the name at its limit and instructions at theirs is accepted', () => {
  const data = S.exportBot(savedBot({ name: 'n'.repeat(CO.MAX_NAME), instructions: 'i'.repeat(CO.MAX_INSTRUCTIONS) }));
  const read = S.importText(JSON.stringify(data), COLORS, ICONS, []);
  assert.equal(read.ok, true);
  assert.equal(read.fields.name.length, CO.MAX_NAME);
  assert.equal(read.fields.instructions.length, CO.MAX_INSTRUCTIONS);
});

test('a model that is not a Claude model is left out of an import', () => {
  const data = S.exportBot(savedBot());
  data.bot.model = 'local:qwen3:4b';
  const read = S.importText(JSON.stringify(data), COLORS, ICONS, []);
  assert.equal(read.ok, true);
  assert.equal('model' in read.fields, false);
});

test('the share module is listed for the page, and the page loads it before app.js', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
  assert.ok(html.indexOf('/static/share.js') > 0 && html.indexOf('/static/share.js') < html.indexOf('/static/app.js'));
});
