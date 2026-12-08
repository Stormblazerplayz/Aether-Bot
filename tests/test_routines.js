// Tests for web/routines.js: the rules for routines in the page. Run with: node --test tests/test_routines.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const R = require('../web/routines.js');

// The limits and the sentences are read from the engine's own source, so the page cannot drift from it.
const header = fs.readFileSync(path.join(ROOT, 'src', 'routines.h'), 'utf8');
const cpp = fs.readFileSync(path.join(ROOT, 'src', 'routines.cpp'), 'utf8');
const app = fs.readFileSync(path.join(ROOT, 'src', 'app.cpp'), 'utf8');
const page = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');

const DAY = 'Morning plan';
const OK = { name: DAY, prompt: 'Give me three things.', schedule: { kind: 'daily', at: '07:30' }, botId: 'b1' };

test('the limits match the engine (src/routines.h)', () => {
  assert.equal(R.MAX_ROUTINES, 20);
  assert.equal(R.MAX_NAME, 60);
  assert.equal(R.MAX_PROMPT, 2000);
  assert.equal(R.RUNS_KEPT, 10);
  assert.equal(R.MIN_MINUTES, 15);
  assert.equal(R.MAX_MINUTES, 1440);
  assert.match(header, /kMaxRoutines\s*=\s*20;/);
  assert.match(header, /kRoutineNameChars\s*=\s*60;/);
  assert.match(header, /kRoutinePromptChars\s*=\s*2000;/);
  assert.match(header, /kRoutineRunsKept\s*=\s*10;/);
  assert.match(header, /kRoutineMinutesMin\s*=\s*15;/);
  assert.match(header, /kRoutineMinutesMax\s*=\s*1440;/);
});

test('the sentences match the engine (src/routines.cpp and src/app.cpp)', () => {
  const sentences = [
    'A routine needs a name.',
    'A routine needs a prompt: the words the bot should act on.',
    'The time must be from 00:00 to 23:59.',
    'Choose the bot that runs this routine.',
  ];
  for (const sentence of sentences) {
    assert.ok(cpp.includes('"' + sentence + '"') || app.includes('"' + sentence + '"'), sentence);
  }
  assert.ok(cpp.includes('"A routine\'s name can be up to "'));
  assert.ok(cpp.includes('" characters."'));
  assert.ok(cpp.includes('"A routine\'s prompt can be up to "'));
  assert.ok(cpp.includes('"A routine can run every "'));
  assert.ok(cpp.includes('" to "'));
  assert.ok(cpp.includes('" minutes."'));
  assert.ok(cpp.includes('"There are already "'));
  assert.ok(cpp.includes('" routines. Delete one first."'));
});

test('a name is cleaned the way the engine cleans it: words with single spaces', () => {
  assert.equal(R.cleanName('  Morning   plan  '), 'Morning plan');
  assert.equal(R.cleanName('Morning \t\n  plan'), 'Morning plan');
  assert.equal(R.cleanName(' Morning　plan '), 'Morning plan');
  assert.equal(R.cleanName(null), '');
  // Invisible characters are not spaces to the engine, so the page keeps them too.
  assert.equal(R.cleanName('a​b'), 'a​b');
});

test('a prompt loses only the spaces at its two ends', () => {
  assert.equal(R.cleanPrompt('  line one\n\nline two  '), 'line one\n\nline two');
  assert.equal(R.cleanPrompt('\n\n  x  \n'), 'x');
  assert.equal(R.cleanPrompt(' 　 '), '');
});

test('a time reads as HH:MM from 00:00 to 23:59 and nothing else', () => {
  assert.equal(R.parseClock('00:00'), 0);
  assert.equal(R.parseClock('07:30'), 450);
  assert.equal(R.parseClock('23:59'), 1439);
  for (const bad of ['24:00', '07:60', '7:30', '07:3a', ' 07:30', '07:30:00', '', '0730', '١٢:٠٠', '07-30']) {
    assert.equal(R.parseClock(bad), -1, JSON.stringify(bad));
  }
});

test('every minute of the day writes and reads back the same', () => {
  assert.equal(R.clockText(0), '00:00');
  assert.equal(R.clockText(450), '07:30');
  assert.equal(R.clockText(1439), '23:59');
  for (let m = 0; m < 1440; m += 1) {
    assert.equal(R.parseClock(R.clockText(m)), m);
  }
});

test('a schedule is checked against the engine rules', () => {
  assert.equal(R.scheduleProblem({ kind: 'daily', at: '07:30' }), '');
  assert.equal(R.scheduleProblem({ kind: 'daily', at: '' }), 'The time must be from 00:00 to 23:59.');
  assert.equal(R.scheduleProblem({ kind: 'daily', at: '7:30' }), 'The time must be from 00:00 to 23:59.');
  assert.equal(R.scheduleProblem({ kind: 'interval', minutes: 15 }), '');
  assert.equal(R.scheduleProblem({ kind: 'interval', minutes: 1440 }), '');
  assert.equal(R.scheduleProblem({ kind: 'interval', minutes: '60' }), '');
  const every = 'A routine can run every 15 to 1440 minutes.';
  assert.equal(R.scheduleProblem({ kind: 'interval', minutes: 14 }), every);
  assert.equal(R.scheduleProblem({ kind: 'interval', minutes: 1441 }), every);
  assert.equal(R.scheduleProblem({ kind: 'interval', minutes: 60.5 }), every);
  assert.equal(R.scheduleProblem({ kind: 'interval', minutes: '' }), every);
  assert.equal(R.scheduleProblem({ kind: 'interval' }), every);
});

test('a routine is refused with the engine sentence, and the first problem wins', () => {
  assert.equal(R.problemWith(OK, [], ''), '');
  assert.equal(R.problemWith({ ...OK, botId: '' }, [], ''), 'Choose the bot that runs this routine.');
  assert.equal(R.problemWith({ ...OK, name: '   ' }, [], ''), 'A routine needs a name.');
  assert.equal(R.problemWith({ ...OK, prompt: '  \n ' }, [], ''), 'A routine needs a prompt: the words the bot should act on.');
  assert.equal(R.problemWith({ ...OK, schedule: { kind: 'daily', at: '25:00' } }, [], ''),
    'The time must be from 00:00 to 23:59.');
  // The bot is checked before the name, as the engine checks it first.
  assert.equal(R.problemWith({ ...OK, botId: '', name: '' }, [], ''), 'Choose the bot that runs this routine.');
});

test('a name counts characters, not UTF-16 units, the way the engine counts them', () => {
  assert.equal(R.problemWith({ ...OK, name: '\u{1F600}'.repeat(60) }, [], ''), '');
  assert.equal(R.problemWith({ ...OK, name: '\u{1F600}'.repeat(61) }, [], ''),
    "A routine's name can be up to 60 characters.");
  assert.equal(R.problemWith({ ...OK, name: 'x'.repeat(61) }, [], ''), "A routine's name can be up to 60 characters.");
});

test('a prompt is limited to 2000 characters', () => {
  assert.equal(R.problemWith({ ...OK, prompt: 'x'.repeat(2000) }, [], ''), '');
  assert.equal(R.problemWith({ ...OK, prompt: 'x'.repeat(2001) }, [], ''),
    "A routine's prompt can be up to 2000 characters.");
  assert.equal(R.problemWith({ ...OK, prompt: '\u{1F600}'.repeat(2000) }, [], ''), '');
  assert.equal(R.problemWith({ ...OK, prompt: '\u{1F600}'.repeat(2001) }, [], ''),
    "A routine's prompt can be up to 2000 characters.");
});

test('a 21st routine is refused, and an edit of a full list is still allowed', () => {
  const full = Array.from({ length: 20 }, (_, i) => ({ id: 'r' + i }));
  assert.equal(R.problemWith(OK, full.slice(0, 19), ''), '');
  assert.equal(R.problemWith(OK, full, ''), 'There are already 20 routines. Delete one first.');
  assert.equal(R.problemWith(OK, full, 'r3'), '');
});

test('an edit does not ask for the bot, since a routine keeps its bot', () => {
  assert.equal(R.problemWith({ ...OK, botId: '' }, [], 'r1'), '');
});

test('the list count reads "3 of 20"', () => {
  assert.equal(R.countLine(3, 20), '3 of 20');
  assert.equal(R.countLine(0, 20), '0 of 20');
});

test('a schedule is said in words', () => {
  assert.equal(R.scheduleText({ kind: 'daily', at: '07:30' }), 'Every day at 07:30');
  assert.equal(R.scheduleText({ kind: 'interval', minutes: 15 }), 'Every 15 minutes');
  assert.equal(R.scheduleText({ kind: 'interval', minutes: 60 }), 'Every hour');
  assert.equal(R.scheduleText({ kind: 'interval', minutes: 90 }), 'Every 90 minutes');
  assert.equal(R.scheduleText({ kind: 'interval', minutes: 120 }), 'Every 2 hours');
  assert.equal(R.scheduleText({ kind: 'interval', minutes: 1440 }), 'Every 24 hours');
});

test('the next run is said as today, tomorrow, a weekday, paused or due now', () => {
  const now = new Date(2026, 11, 6, 8, 0).getTime(); // Sunday, 6 December 2026, 08:00 local
  const at = (y, mo, d, h, mi) => new Date(y, mo, d, h, mi).getTime();
  assert.equal(R.nextText({ enabled: true, nextAt: at(2026, 11, 6, 9, 5) }, now), 'Today at 09:05');
  assert.equal(R.nextText({ enabled: true, nextAt: at(2026, 11, 7, 7, 30) }, now), 'Tomorrow at 07:30');
  assert.equal(R.nextText({ enabled: true, nextAt: at(2026, 11, 12, 7, 30) }, now), 'Sat 07:30');
  assert.equal(R.nextText({ enabled: false, nextAt: 0 }, now), 'Paused');
  assert.equal(R.nextText({ enabled: false, nextAt: at(2026, 11, 7, 7, 30) }, now), 'Paused');
  assert.equal(R.nextText({ enabled: true, nextAt: now }, now), 'Due now');
  assert.equal(R.nextText({ enabled: true, nextAt: now - 60000 }, now), 'Due now');
  const late = at(2026, 11, 6, 23, 59);
  assert.equal(R.nextText({ enabled: true, nextAt: at(2026, 11, 7, 0, 1) }, late), 'Tomorrow at 00:01');
});

test('a run is said with its date and time, and whether it finished', () => {
  const at = new Date(2026, 11, 6, 7, 30).getTime();
  assert.equal(R.stampText(at), 'Dec 6, 07:30');
  assert.equal(R.runText({ at, ok: true, note: 'x' }), 'Finished Dec 6, 07:30');
  assert.equal(R.runText({ at, ok: false, note: '' }), 'Did not finish Dec 6, 07:30');
});

test('a row shows the first line of the prompt, cut to 90 characters', () => {
  assert.equal(R.previewOf('\n\n  Give me three things.\nSecond line'), 'Give me three things.');
  assert.equal(R.previewOf(''), '');
  const exact = 'a'.repeat(90);
  assert.equal(R.previewOf(exact), exact);
  const long = R.previewOf('a'.repeat(91));
  assert.equal([...long].length, 90);
  assert.equal(long, 'a'.repeat(89) + '…');
});

test('the page and the engine use the same routes', () => {
  for (const route of ['/api/routines', '/update', '/delete', '/run']) {
    assert.ok(page.includes(route), 'page has ' + route);
  }
  assert.ok(app.includes('"/api/routines"'));
  assert.ok(app.includes('{"update", "delete", "run"}'));
  assert.ok(app.includes('"/api/routines/"'));
});

test('every routine id the page reads is in the markup, once', () => {
  const used = new Set(page.match(/#routine-[\w-]+/g) || []);
  assert.ok(used.size >= 12, 'the page reads the routine form');
  for (const sel of used) {
    const id = sel.slice(1);
    const count = (html.match(new RegExp('id="' + id + '"', 'g')) || []).length;
    assert.equal(count, 1, id + ' appears once in web/index.html');
  }
});

test('the module is loaded by the page and built into the exe', () => {
  assert.ok(html.includes('<script src="/static/routines.js"></script>'));
  assert.ok(fs.readFileSync(path.join(ROOT, 'res', 'aether.rc'), 'utf8').includes('"../web/routines.js"'));
});
