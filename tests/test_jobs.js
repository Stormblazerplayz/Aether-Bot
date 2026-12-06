// Tests for web/jobs.js: how a to-do list stands, the words for it, what Save sends, and unblocking a task.
// Run with: node --test tests/test_jobs.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const J = require('../web/jobs.js');

// What the engine allows for one list, read from its own header, so the two cannot drift apart.
const header = fs.readFileSync(path.join(ROOT, 'src', 'todos.h'), 'utf8');
const number = (name) => Number(new RegExp('inline constexpr size_t ' + name + ' = (\\d+);').exec(header)[1]);

const task = (id, text, done, blocked) => (blocked === undefined ? { id, text, done } : { id, text, done, blocked });
const LIST = [
  task('a', 'Draw the board', true),
  task('b', 'Pick the final logo', false, true),
  task('c', 'Paint it', false),
  task('d', 'Ship it', false),
];

test('the limits here are the limits of the engine', () => {
  assert.equal(J.MAX_TASKS, number('kMaxTodos'));
  assert.equal(J.MAX_CHARS, number('kMaxTodoChars'));
});

test('a task waits only while it is not done', () => {
  assert.equal(J.isWaiting(task('x', 'a', false, true)), true);
  assert.equal(J.isWaiting(task('x', 'a', true, true)), false, 'done wins');
  assert.equal(J.isWaiting(task('x', 'a', false)), false);
  assert.equal(J.isWaiting(task('x', 'a', false, false)), false);
  assert.equal(J.isWaiting(task('x', 'a', false, 'yes')), false, 'only a real true counts');
  assert.equal(J.isWaiting(null), false);
  assert.equal(J.isWaiting(undefined), false);
});

test('how a list stands', () => {
  const s = J.stats(LIST);
  assert.equal(s.total, 4);
  assert.equal(s.done, 1);
  assert.equal(s.waiting, 1);
  assert.equal(s.left, 3, 'not done yet: the waiting one counts');
  assert.equal(s.todo, 2, 'the bot can work on two');
  assert.equal(s.pct, 25);
  assert.equal(s.next.id, 'c', 'the first task the bot can work on');
  assert.equal(s.firstWaiting.id, 'b');
  const empty = J.stats([]);
  assert.deepEqual([empty.total, empty.done, empty.waiting, empty.left, empty.todo, empty.pct], [0, 0, 0, 0, 0, 0]);
  assert.equal(empty.next, null);
  assert.equal(empty.firstWaiting, null);
  // Not a list, or a list with junk in it, is an empty list or a shorter one.
  for (const bad of [null, undefined, 'x', 5, {}]) assert.equal(J.stats(bad).total, 0);
  assert.equal(J.stats([null, 7, 'x', task('a', 'ok', false)]).total, 1);
  // 1 of 3 is 33, 2 of 3 is 67: whole percents.
  assert.equal(J.stats([task('a', 'a', true), task('b', 'b', false), task('c', 'c', false)]).pct, 33);
  assert.equal(J.stats([task('a', 'a', true), task('b', 'b', true), task('c', 'c', false)]).pct, 67);
  // A waiting task that is also marked done is just done.
  const both = J.stats([task('a', 'a', true, true)]);
  assert.deepEqual([both.done, both.waiting, both.left], [1, 0, 0]);
});

test('the line under the heading', () => {
  assert.equal(J.countLine([]), 'No tasks yet');
  assert.equal(J.countLine(LIST), '1 of 4 done · 1 waiting on you');
  assert.equal(J.countLine([task('a', 'a', true), task('b', 'b', false)]), '1 of 2 done');
  assert.equal(J.countLine([task('a', 'a', true), task('b', 'b', true)]), 'All 2 done');
  assert.equal(J.countLine([task('a', 'a', false, true), task('b', 'b', false, true)]), '0 of 2 done · 2 waiting on you');
});

test('the tooltip on the button', () => {
  assert.equal(J.buttonTitle([]), 'To-do list');
  assert.equal(J.buttonTitle(LIST), 'To-do list: 1 of 4 done, 1 waiting on you');
  assert.equal(J.buttonTitle([task('a', 'a', true), task('b', 'b', false)]), 'To-do list: 1 of 2 done');
});

test('what the notch says', () => {
  assert.deepEqual(J.notchLine(LIST), {
    text: 'Paint it',
    meta: '1/4 · 1 waiting',
    detail: 'Next up: Paint it\nWaiting on you: Pick the final logo',
    attention: false,
  });
  // Only waiting tasks are left: the notch asks for the person, and says so with attention.
  const stuck = [task('a', 'Draw', true), task('b', 'Pick the final logo', false, true), task('c', 'Choose a name', false, true)];
  assert.deepEqual(J.notchLine(stuck), {
    text: 'Waiting on you',
    meta: '1/3',
    detail: 'Waiting on you: Pick the final logo (and 1 more)',
    attention: true,
  });
  assert.equal(J.notchLine([task('a', 'Draw', false, true)]).detail, 'Waiting on you: Draw', 'one waiting task: no "and more"');
  // No waiting tasks: the notch says what is next, or that all is done.
  assert.deepEqual(J.notchLine([task('a', 'Draw', true), task('b', 'Paint', false)]), {
    text: 'Paint', meta: '1/2', detail: 'Next up: Paint', attention: false,
  });
  assert.deepEqual(J.notchLine([task('a', 'Draw', true)]), {
    text: 'All tasks done', meta: '1/1', detail: 'Everything on the list is done. Nice work.', attention: false,
  });
});

test('what Save sends: "blocked" only on a waiting task', () => {
  assert.deepEqual(J.toPayload(LIST), [
    { id: 'a', text: 'Draw the board', done: true },
    { id: 'b', text: 'Pick the final logo', done: false, blocked: true },
    { id: 'c', text: 'Paint it', done: false },
    { id: 'd', text: 'Ship it', done: false },
  ]);
  // Extra fields on a task never leave the page, and a done task never carries the flag.
  assert.deepEqual(J.toPayload([{ id: 'z', text: 'x', done: true, blocked: true, secret: 1 }]), [{ id: 'z', text: 'x', done: true }]);
  assert.deepEqual(J.toPayload([]), []);
  assert.deepEqual(J.toPayload(null), []);
});

test('the ticked box finishes a waiting task; Unblock only lets it go on', () => {
  const waiting = task('b', 'Pick the final logo', false, true);
  const ticked = J.toggleDone(waiting);
  assert.deepEqual([ticked.done, ticked.blocked], [true, false], 'done, and no longer waiting');
  const unticked = J.toggleDone(ticked);
  assert.deepEqual([unticked.done, unticked.blocked], [false, false], 'unticking does not bring the wait back');
  assert.equal(J.toggleDone(task('c', 'Paint it', false)).done, true);
  const free = J.unblock(waiting);
  assert.deepEqual([free.done, free.blocked, free.text, free.id], [false, false, 'Pick the final logo', 'b']);
  assert.equal(waiting.blocked, true, 'the original task is not changed');
  assert.equal(J.isWaiting(free), false);
  // Unblocking a task that is not waiting changes nothing else.
  assert.deepEqual(J.unblock(task('c', 'Paint it', false)), { id: 'c', text: 'Paint it', done: false, blocked: false });
});

test('the words on a waiting row', () => {
  assert.equal(J.WAITING_LABEL, 'Waiting on you');
  assert.equal(J.UNBLOCK_LABEL, 'Unblock');
  assert.equal(J.UNBLOCK_TITLE, 'You gave the bot what it asked for, so it can carry on with this task');
});

// ---- "Here's what you got"

const done = (id, text) => task(id, text, true);
const FINISHED = [done('a', 'Draw the board'), done('b', 'Pick a colour'), done('c', 'Read the rules')];
const reply = (extra) => Object.assign({ id: 'm1', role: 'assistant', text: 'All done.', todosChanged: true }, extra || {});

test('the words on the card', () => {
  assert.equal(J.CARD_TITLE, "Here's what you got");
  assert.equal(J.CARD_ASK, 'Is this what you asked for?');
  assert.equal(J.UP_LABEL, 'Yes');
  assert.equal(J.DOWN_LABEL, 'Not quite');
  assert.equal(J.THANKS_UP, 'Glad it helped.');
  assert.equal(J.THANKS_DOWN, 'Thanks for telling the bot. Say what is missing below and it will fix it.');
  assert.equal(J.REDO_START, 'This is not what I asked for. ');
  assert.equal(J.CARD_ROWS, 6);
});

test('a thumb is only "up" or "down"; anything else a saved file holds is no thumb', () => {
  assert.equal(J.ratingOf({ rating: 'up' }), 'up');
  assert.equal(J.ratingOf({ rating: 'down' }), 'down');
  for (const bad of ['', 'UP', 'sideways', 1, true, null, undefined, ['up'], {}]) assert.equal(J.ratingOf({ rating: bad }), '', JSON.stringify(bad));
  for (const bad of [undefined, null, 'up', 5, []]) assert.equal(J.ratingOf(bad), '', JSON.stringify(bad));
});

test('a job ends with the reply that ticked the last task, or with a run that says it is finished', () => {
  assert.equal(J.endsJob({ todos: FINISHED }, reply()), true);
  // The same list, but this reply did not change it: an answer to a later question, not the end of a job.
  assert.equal(J.endsJob({ todos: FINISHED }, reply({ todosChanged: undefined })), false);
  assert.equal(J.endsJob({ todos: FINISHED }, reply({ todosChanged: false })), false);
  // Tasks still open: not finished, however the reply sounds.
  assert.equal(J.endsJob({ todos: LIST }, reply()), false);
  assert.equal(J.endsJob({ todos: [] }, reply()), false);
  assert.equal(J.endsJob({}, reply()), false);
  assert.equal(J.endsJob(null, reply()), false);
  // A timed run that ended because the bot said it is finished is a finished job, list or no list.
  assert.equal(J.endsJob({ todos: [] }, reply({ todosChanged: undefined, ended: { reason: 'finished', text: 'x', timed: true } })), true);
  for (const reason of ['time', 'tools', 'passes', 'idle', 'stopped', 'error', '', undefined]) {
    assert.equal(J.endsJob({ todos: [] }, reply({ todosChanged: undefined, ended: { reason, timed: true } })), false, String(reason));
  }
  assert.equal(J.endsJob({ todos: [] }, reply({ todosChanged: undefined, ended: 'finished' })), false);
  assert.equal(J.endsJob({ todos: [] }, reply({ todosChanged: undefined, ended: { reason: 'finished', timed: 'yes' } })), false);
});

test('a plain answer that says "finished" is not a job: only a timed run ends one that way', () => {
  // An ordinary reply in a chat where the bot may use tools says it finished; that is what every answer is.
  for (const timed of [false, undefined, 0, 1, 'true', null]) {
    assert.equal(J.endsJob({ todos: [] }, reply({ todosChanged: undefined, ended: { reason: 'finished', timed } })), false, String(timed));
  }
  assert.equal(J.endsJob({ todos: [] }, reply({ todosChanged: undefined, ended: { reason: 'finished' } })), false);
  // It still ends a job when it is also the reply that ticked the last task.
  assert.equal(J.endsJob({ todos: FINISHED }, reply({ ended: { reason: 'finished' } })), true);
  // And a plain answer never gets a card, even the newest one.
  assert.equal(J.cardFor({ todos: [] }, reply({ todosChanged: undefined, ended: { reason: 'finished' } }), true), null);
});

test('a reply that failed, was stopped, is hidden, belongs to a teammate or is not the bot\'s ends no job', () => {
  const chat = { todos: FINISHED };
  assert.equal(J.endsJob(chat, reply({ error: 'The key was refused.' })), false);
  assert.equal(J.endsJob(chat, reply({ stopped: true })), false);
  assert.equal(J.endsJob(chat, reply({ hidden: true })), false);
  assert.equal(J.endsJob(chat, reply({ from: 'a-teammate' })), false);
  assert.equal(J.endsJob(chat, reply({ role: 'user' })), false);
  for (const bad of [undefined, null, 'x', 5, []]) assert.equal(J.endsJob(chat, bad), false, JSON.stringify(bad));
});

test('the card: the newest reply that ended a job shows the list as it stands', () => {
  const card = J.cardFor({ todos: FINISHED }, reply(), true);
  assert.deepEqual(card, {
    title: "Here's what you got",
    rows: [
      { text: 'Draw the board', done: true, waiting: false },
      { text: 'Pick a colour', done: true, waiting: false },
      { text: 'Read the rules', done: true, waiting: false },
    ],
    more: 0,
    line: 'All 3 done',
    ask: 'Is this what you asked for?',
    thanks: '',
    rating: '',
  });
});

test('the card is honest about tasks that are not done', () => {
  // The run said it was finished, but a task is still open and one waits on the person.
  const list = [done('a', 'Write it'), task('b', 'Test it', false), task('c', 'Pick a name', false, true)];
  const card = J.cardFor({ todos: list }, reply({ todosChanged: undefined, ended: { reason: 'finished', timed: true } }), true);
  assert.deepEqual(card.rows, [
    { text: 'Write it', done: true, waiting: false },
    { text: 'Test it', done: false, waiting: false },
    { text: 'Pick a name', done: false, waiting: true },
  ]);
  assert.equal(card.line, '1 of 3 done · 1 waiting on you');
});

test('the card shows the list the reply ended with, not the list as it stands later', () => {
  // The reply ticked the last of three tasks and saved that list. The person then added a fourth task.
  const later = FINISHED.concat([task('d', 'Add a score board', false)]);
  const mine = reply({ todoAfter: FINISHED });
  assert.equal(J.endsJob({ todos: later }, mine), true); // the live list has a task open, but this reply still ended its job
  const card = J.cardFor({ todos: later }, mine, true);
  assert.equal(card.rows.length, 3);
  assert.deepEqual(card.rows.map((row) => row.text), ['Draw the board', 'Pick a colour', 'Read the rules']);
  assert.equal(card.line, 'All 3 done');
  assert.equal(card.more, 0);
  // A thumb stays on the old card as it was given, with the old list.
  const rated = J.cardFor({ todos: later }, reply({ todoAfter: FINISHED, rating: 'up' }), false);
  assert.equal(rated.rows.length, 3);
  assert.equal(rated.line, 'All 3 done');
  assert.equal(rated.thanks, 'Glad it helped.');
});

test('a reply whose own list was not finished did not end the job, whatever the list says now', () => {
  assert.equal(J.endsJob({ todos: FINISHED }, reply({ todoAfter: LIST })), false);
  assert.equal(J.cardFor({ todos: FINISHED }, reply({ todoAfter: LIST }), true), null);
  // A reply that cleared the list ended nothing either.
  assert.equal(J.endsJob({ todos: FINISHED }, reply({ todoAfter: [] })), false);
  // The list a reply saved that is not a list (a file edited by hand) is ignored: the list as it stands is used.
  for (const bad of ['x', 5, null, {}, true]) assert.equal(J.endsJob({ todos: FINISHED }, reply({ todoAfter: bad })), true, JSON.stringify(bad));
  assert.equal(J.cardFor({ todos: FINISHED }, reply({ todoAfter: 'x' }), true).rows.length, 3);
});

test('a timed run that finished without changing the list shows the list as it stands', () => {
  const run = reply({ todosChanged: undefined, ended: { reason: 'finished', timed: true } });
  const card = J.cardFor({ todos: FINISHED }, run, true);
  assert.equal(card.rows.length, 3);
  assert.equal(card.line, 'All 3 done');
});

test('the card has no rows for a job without a list, and counts the rows it leaves out', () => {
  const bare = J.cardFor({ todos: [] }, reply({ todosChanged: undefined, ended: { reason: 'finished', timed: true } }), true);
  assert.deepEqual([bare.rows, bare.more, bare.line], [[], 0, '']);
  const many = Array.from({ length: 9 }, (_, i) => done('t' + i, 'Task ' + i));
  const card = J.cardFor({ todos: many }, reply(), true);
  assert.equal(card.rows.length, 6);
  assert.equal(card.rows[5].text, 'Task 5');
  assert.equal(card.more, 3);
  assert.equal(card.line, 'All 9 done');
  assert.equal(J.cardFor({ todos: many.slice(0, 6) }, reply(), true).more, 0);
  assert.equal(J.cardFor({ todos: many.slice(0, 7) }, reply(), true).more, 1);
});

test('a reply that is not the newest has a card only while it holds a thumb', () => {
  const chat = { todos: FINISHED };
  assert.equal(J.cardFor(chat, reply(), false), null);
  const rated = J.cardFor(chat, reply({ rating: 'up' }), false);
  assert.equal(rated.rating, 'up');
  assert.equal(rated.thanks, 'Glad it helped.');
  assert.equal(J.cardFor(chat, reply({ rating: 'down' }), true).thanks, 'Thanks for telling the bot. Say what is missing below and it will fix it.');
  // A thumb on a reply that did not end a job is not shown: the card is for a finished job.
  assert.equal(J.cardFor({ todos: LIST }, reply({ rating: 'up' }), true), null);
  assert.equal(J.cardFor(chat, reply({ rating: 'sideways' }), false), null);
});

test('the same thumb again takes it back, the other one changes it', () => {
  assert.equal(J.nextRating('', 'up'), 'up');
  assert.equal(J.nextRating('', 'down'), 'down');
  assert.equal(J.nextRating('up', 'up'), '');
  assert.equal(J.nextRating('down', 'down'), '');
  assert.equal(J.nextRating('up', 'down'), 'down');
  assert.equal(J.nextRating('down', 'up'), 'up');
  // Anything else pressed changes nothing.
  assert.equal(J.nextRating('up', 'maybe'), 'up');
  assert.equal(J.nextRating('', 'maybe'), '');
  assert.equal(J.nextRating('weird', 'maybe'), '');
});

test('a thumb down starts the next message for the person; a thumb up does not', () => {
  assert.equal(J.composerFor('down'), 'This is not what I asked for. ');
  assert.equal(J.composerFor('up'), '');
  assert.equal(J.composerFor(''), '');
  assert.equal(J.composerFor(undefined), '');
});

test('this file never touches the page, so it runs the same here and in the app', () => {
  const source = fs.readFileSync(path.join(ROOT, 'web', 'jobs.js'), 'utf8');
  assert.ok(!/\b(document|window|localStorage|fetch)\b/.test(source.replace(/\/\/.*$/gm, '')), 'no page references');
});
