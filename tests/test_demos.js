// Tests for web/demos.js: the fixed example conversations on the empty page. Run with: node --test tests/test_demos.js
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');

const D = require('../web/demos.js');
const CO = require('../web/companions.js');

const ROOT = path.join(__dirname, '..');

test('there are exactly three examples, in the order the page shows them', () => {
  assert.deepEqual(D.list().map((demo) => demo.id), ['homework', 'planner', 'game-team']);
});

test('the examples have exact line counts and speakers', () => {
  const lines = Object.fromEntries(D.list().map((demo) => [demo.id, demo.lines.length]));
  assert.deepEqual(lines, { homework: 8, planner: 8, 'game-team': 7 });
  assert.deepEqual(D.speakers(D.byId('game-team')), ['Game Master', 'Art Guide', 'Code Coach']);
  assert.deepEqual(D.speakers(D.byId('homework')), ['Study Buddy']);
});

test('every example passes its own rules with no problems', () => {
  for (const demo of D.list()) {
    assert.deepEqual(D.problems(demo), [], demo.id);
  }
});

test('the first line of each example is the person, and the last is a bot', () => {
  for (const demo of D.list()) {
    assert.equal(demo.lines[0].from, 'you', demo.id);
    assert.equal(demo.lines[demo.lines.length - 1].from, 'bot', demo.id);
  }
});

test('a bot example starts from a ready-made companion, and a team example does not', () => {
  for (const demo of D.list()) {
    if (demo.team) {
      assert.equal(demo.companion, '', demo.id);
    } else {
      assert.ok(CO.byId(demo.companion), demo.id + ' companion ' + demo.companion + ' must exist');
    }
  }
});

test('the name of a bot in an example is the name of its companion', () => {
  const planner = D.byId('planner');
  assert.equal(CO.byId(planner.companion).name, 'Goal Planner');
  assert.ok(planner.lines.filter((line) => line.from === 'bot').every((line) => line.who === 'Goal Planner'));
  const homework = D.byId('homework');
  assert.equal(CO.byId(homework.companion).name, 'Study Buddy');
});

test('byId returns a copy, and an unknown id gives nothing', () => {
  assert.equal(D.byId('nope'), null);
  assert.equal(D.byId(''), null);
  const demo = D.byId('homework');
  demo.lines.length = 0;
  demo.title = 'changed';
  assert.equal(D.byId('homework').lines.length, 8);
  assert.equal(D.byId('homework').title, 'Homework helper');
});

test('list returns copies, so changing one does not change the examples', () => {
  D.list()[0].lines[0].text = 'changed';
  assert.notEqual(D.list()[0].lines[0].text, 'changed');
});

test('problems catches a short example, a bad speaker, an empty line and a long line', () => {
  const good = D.byId('homework');
  assert.deepEqual(D.problems(Object.assign({}, good, { lines: good.lines.slice(0, 5) })), ['line count']);
  const badSpeaker = D.byId('homework');
  badSpeaker.lines[1].from = 'robot';
  assert.deepEqual(D.problems(badSpeaker), ['speaker at 1']);
  const empty = D.byId('homework');
  empty.lines[2].text = '   ';
  assert.deepEqual(D.problems(empty), ['empty line at 2']);
  const long = D.byId('homework');
  long.lines[3].text = 'x'.repeat(D.MAX_LINE + 1);
  assert.deepEqual(D.problems(long), ['long line at 3']);
  const nameless = D.byId('homework');
  delete nameless.lines[1].who;
  assert.deepEqual(D.problems(nameless), ['no name at 1']);
});

test('no example holds placeholder text', () => {
  const words = /lorem|ipsum|todo|fixme|placeholder|xxx|asdf|test string/i;
  for (const demo of D.list()) {
    assert.equal(words.test(JSON.stringify(demo)), false, demo.id);
  }
});

test('the page loads demos.js before app.js', () => {
  const html = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');
  const demos = html.indexOf('/static/demos.js');
  const app = html.indexOf('/static/app.js');
  assert.ok(demos > 0 && app > demos, 'demos.js must come before app.js');
});
