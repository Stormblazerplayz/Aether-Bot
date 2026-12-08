// A bot's job as the page shows it: how the to-do list stands (done, still to do, waiting on the person), the words for
// that, what Save sends, and the one step that lets a waiting task go on. This file holds only those rules; the page
// (app.js) shows them and the engine (src/todos.cpp) reads, keeps and writes the list. No page references: the same
// file runs under Node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AetherJobs = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // What the engine allows for one list (src/todos.h).
  const MAX_TASKS = 40;
  const MAX_CHARS = 160;

  const WAITING = 'Waiting on you';
  const DOT = ' · ';

  const tasksOf = (list) => (Array.isArray(list) ? list.filter((task) => task && typeof task === 'object') : []);

  // A task is waiting on the person only while it is not done: a done task is never waiting.
  const isWaiting = (task) => !!task && !task.done && task.blocked === true;

  // How a list stands. left counts every task not done yet (waiting ones too); todo counts the ones the bot can work on.
  function stats(list) {
    const tasks = tasksOf(list);
    let done = 0;
    let waiting = 0;
    let next = null;
    let firstWaiting = null;
    for (const task of tasks) {
      if (task.done) {
        done += 1;
      } else if (isWaiting(task)) {
        waiting += 1;
        if (!firstWaiting) firstWaiting = task;
      } else if (!next) {
        next = task;
      }
    }
    const total = tasks.length;
    return {
      total, done, waiting, left: total - done, todo: total - done - waiting,
      pct: total ? Math.round((done * 100) / total) : 0, next, firstWaiting,
    };
  }

  // The line under the panel's heading.
  function countLine(list) {
    const s = stats(list);
    if (!s.total) return 'No tasks yet';
    if (s.done === s.total) return 'All ' + s.total + ' done';
    return s.done + ' of ' + s.total + ' done' + (s.waiting ? DOT + s.waiting + ' waiting on you' : '');
  }

  // The tooltip on the to-do button.
  function buttonTitle(list) {
    const s = stats(list);
    if (!s.total) return 'To-do list';
    return 'To-do list: ' + s.done + ' of ' + s.total + ' done' + (s.waiting ? ', ' + s.waiting + ' waiting on you' : '');
  }

  // What the notch says about a list that has tasks. attention: nothing is left for the bot to do but wait for the person.
  function notchLine(list) {
    const s = stats(list);
    const base = s.done + '/' + s.total;
    if (s.next) {
      return {
        text: s.next.text,
        meta: base + (s.waiting ? DOT + s.waiting + ' waiting' : ''),
        detail: 'Next up: ' + s.next.text + (s.firstWaiting ? '\n' + WAITING + ': ' + s.firstWaiting.text : ''),
        attention: false,
      };
    }
    if (s.firstWaiting) {
      const more = s.waiting > 1 ? ' (and ' + (s.waiting - 1) + ' more)' : '';
      return { text: WAITING, meta: base, detail: WAITING + ': ' + s.firstWaiting.text + more, attention: true };
    }
    return { text: 'All tasks done', meta: base, detail: 'Everything on the list is done. Nice work.', attention: false };
  }

  // The tasks as the page saves them: id, text and done, and "blocked": true on a task that is waiting, and only then.
  function toPayload(list) {
    return tasksOf(list).map((task) => {
      const row = { id: task.id, text: task.text, done: !!task.done };
      if (isWaiting(task)) row.blocked = true;
      return row;
    });
  }

  // The ticked box: done and waiting never go together, so ticking a waiting task finishes it.
  function toggleDone(task) {
    return Object.assign({}, task, { done: !task.done, blocked: false });
  }

  // "Unblock": the person has given the bot what it asked for, so the task is an ordinary task again.
  function unblock(task) {
    return Object.assign({}, task, { blocked: false });
  }

  // The words on a waiting task's row and its button.
  const WAITING_LABEL = WAITING;
  const UNBLOCK_LABEL = 'Unblock';
  const UNBLOCK_TITLE = 'You gave the bot what it asked for, so it can carry on with this task';

  // ---- "Here's what you got": the card under the reply a job ended with, and the thumb the person gives it
  const CARD_TITLE = "Here's what you got";
  const CARD_ASK = 'Is this what you asked for?';
  const THANKS_UP = 'Glad it helped.';
  const THANKS_DOWN = 'Thanks for telling the bot. Say what is missing below and it will fix it.';
  const REDO_START = 'This is not what I asked for. ';
  const UP_LABEL = 'Yes';
  const DOWN_LABEL = 'Not quite';
  const CARD_ROWS = 6; // task rows on the card; the rest are counted

  // The thumb saved on a reply: 'up', 'down', or '' (none, or anything else a hand-edited file holds).
  const ratingOf = (message) => (message && (message.rating === 'up' || message.rating === 'down') ? message.rating : '');

  // The list a reply ended with. A reply that changed the list saved a copy of it (todoAfter), so an older reply keeps the
  // list it ended with while the live list moves on. A reply that did not change the list shows the list as it stands.
  const listFor = (chat, message) => (message && Array.isArray(message.todoAfter) ? message.todoAfter : chat && chat.todos);

  // Did this reply end a job? A timed run that ended with "the bot says it is finished", or the reply that ticked the
  // last task of a list. A plain answer is not a job, so an `ended` note that is not from a timed run never counts. A
  // stopped or failed reply, a teammate's answer and a reply with nothing to show are not the end of a job. A reply that
  // did not change the list does not end one either, even when the list is all done from before.
  function endsJob(chat, message) {
    if (!message || typeof message !== 'object' || message.role !== 'assistant') return false;
    if (message.error || message.stopped || message.hidden || message.from) return false;
    const ended = message.ended && typeof message.ended === 'object' ? message.ended : null;
    if (ended && ended.reason === 'finished' && ended.timed === true) return true;
    const s = stats(listFor(chat, message));
    return message.todosChanged === true && s.total > 0 && s.done === s.total;
  }

  // The card for a reply, or null when it has none. The newest reply of the chat that ended a job gets one (isEnd, and
  // not while the bot is writing); so does any reply the person rated, so a thumb stays visible. The card shows the list
  // the reply ended with.
  // rows: the tasks, at most CARD_ROWS, each { text, done, waiting }; more: how many are left out.
  function cardFor(chat, message, isEnd) {
    if (!endsJob(chat, message)) return null;
    const rating = ratingOf(message);
    if (!rating && !isEnd) return null;
    const tasks = tasksOf(listFor(chat, message));
    const rows = tasks.slice(0, CARD_ROWS).map((task) => ({ text: String(task.text || ''), done: !!task.done, waiting: isWaiting(task) }));
    return {
      title: CARD_TITLE,
      rows,
      more: Math.max(0, tasks.length - CARD_ROWS),
      line: tasks.length ? countLine(tasks) : '',
      ask: CARD_ASK,
      thanks: rating === 'up' ? THANKS_UP : rating === 'down' ? THANKS_DOWN : '',
      rating,
    };
  }

  // The thumb to save when one is pressed: the same thumb again takes it back.
  function nextRating(current, pressed) {
    if (pressed !== 'up' && pressed !== 'down') return current === 'up' || current === 'down' ? current : '';
    return current === pressed ? '' : pressed;
  }

  // What goes into the empty message box after a thumb down, so the person only has to say what is missing.
  const composerFor = (rating) => (rating === 'down' ? REDO_START : '');

  return {
    MAX_TASKS, MAX_CHARS, WAITING_LABEL, UNBLOCK_LABEL, UNBLOCK_TITLE,
    CARD_TITLE, CARD_ASK, THANKS_UP, THANKS_DOWN, REDO_START, UP_LABEL, DOWN_LABEL, CARD_ROWS,
    isWaiting, stats, countLine, buttonTitle, notchLine, toPayload, toggleDone, unblock,
    ratingOf, endsJob, cardFor, nextRating, composerFor,
  };
});
