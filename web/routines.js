// Routines: a saved prompt a bot runs on a schedule while Aether is open. This file holds the rules the page checks while a
// person types, the words it shows for a schedule, a next run and a run, and the way a routine's time is read. They mirror
// the engine's own rules (src/routines.cpp and src/app.cpp), so the page can say what is wrong before the engine has to
// refuse it. The engine has the last word: it checks everything again. No page references: the same file runs under Node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AetherRoutines = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // The limits (src/routines.h): 20 routines, 60 characters for a name, 2000 for the prompt, 10 runs kept, and an interval
  // of 15 to 1440 minutes (a day).
  const MAX_ROUTINES = 20;
  const MAX_NAME = 60;
  const MAX_PROMPT = 2000;
  const RUNS_KEPT = 10;
  const MIN_MINUTES = 15;
  const MAX_MINUTES = 1440;

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  // The spaces the engine sees (is_space_cp, the same set skills.js uses). Written as escapes on purpose: an invisible
  // character typed into the source can get lost.
  const SPACES = '\\t-\\r\\u001c-\\u0020\\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
  const SPACE_RUN = new RegExp('[' + SPACES + ']+', 'g');
  const EDGE = new RegExp('^[' + SPACES + ']+|[' + SPACES + ']+$', 'g');

  function text(raw) {
    return String(raw == null ? '' : raw);
  }

  function pad(n) {
    return (n < 10 ? '0' : '') + n;
  }

  // Characters, counted as code points, the way the engine counts them.
  function sizeOf(value) {
    return [...text(value)].length;
  }

  // The name as the engine keeps it: words joined by single spaces, with no space at either end.
  function cleanName(raw) {
    return text(raw).replace(SPACE_RUN, ' ').replace(EDGE, '');
  }

  // The prompt as the engine keeps it: the spaces at its two ends taken off, and nothing else changed.
  function cleanPrompt(raw) {
    return text(raw).replace(EDGE, '');
  }

  // "HH:MM" to minutes after midnight, or -1 when it is not exactly that form, from 00:00 to 23:59.
  function parseClock(value) {
    const s = text(value);
    if (!/^[0-9]{2}:[0-9]{2}$/.test(s)) return -1;
    const hour = Number(s.slice(0, 2));
    const minute = Number(s.slice(3, 5));
    if (hour > 23 || minute > 59) return -1;
    return hour * 60 + minute;
  }

  // 450 -> "07:30"
  function clockText(minutes) {
    return pad(Math.floor(minutes / 60)) + ':' + pad(minutes % 60);
  }

  // The schedule the page sends: {kind: 'daily', at: 'HH:MM'} or {kind: 'interval', minutes: N}. '' when it can be kept.
  function scheduleProblem(schedule) {
    const s = schedule || {};
    if (s.kind === 'daily') {
      return parseClock(s.at) < 0 ? 'The time must be from 00:00 to 23:59.' : '';
    }
    const minutes = Number(s.minutes);
    if (!Number.isInteger(minutes) || minutes < MIN_MINUTES || minutes > MAX_MINUTES) {
      return 'A routine can run every ' + MIN_MINUTES + ' to ' + MAX_MINUTES + ' minutes.';
    }
    return '';
  }

  // The reason a routine cannot be kept, worded as the engine words it, or '' when it can. fields holds name, prompt,
  // schedule and botId; the bot is only checked for a new routine, since a routine keeps its bot. routines is the list the
  // page has; editingId is the routine being changed, or '' for a new one.
  function problemWith(fields, routines, editingId) {
    const f = fields || {};
    if (!editingId && !f.botId) return 'Choose the bot that runs this routine.';
    const title = cleanName(f.name);
    if (!title) return 'A routine needs a name.';
    if (sizeOf(title) > MAX_NAME) return "A routine's name can be up to " + MAX_NAME + ' characters.';
    const words = cleanPrompt(f.prompt);
    if (!words) return 'A routine needs a prompt: the words the bot should act on.';
    if (sizeOf(words) > MAX_PROMPT) return "A routine's prompt can be up to " + MAX_PROMPT + ' characters.';
    const when = scheduleProblem(f.schedule);
    if (when) return when;
    if (!editingId && (routines || []).length >= MAX_ROUTINES) {
      return 'There are already ' + MAX_ROUTINES + ' routines. Delete one first.';
    }
    return '';
  }

  // "3 of 20" for the list.
  function countLine(count, limit) {
    return count + ' of ' + limit;
  }

  // The schedule in words: "Every day at 07:30", "Every hour", "Every 2 hours", "Every 90 minutes".
  function scheduleText(schedule) {
    const s = schedule || {};
    if (s.kind === 'daily') return 'Every day at ' + s.at;
    const minutes = Number(s.minutes);
    if (minutes % 60 === 0) {
      const hours = minutes / 60;
      return hours === 1 ? 'Every hour' : 'Every ' + hours + ' hours';
    }
    return 'Every ' + minutes + ' minutes';
  }

  function sameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }

  // When a routine is due next, in words: "Paused", "Due now", "Today at 07:30", "Tomorrow at 07:30" or "Mon 07:30".
  function nextText(routine, nowMs) {
    if (!routine.enabled) return 'Paused';
    if (routine.nextAt <= nowMs) return 'Due now';
    const due = new Date(routine.nextAt);
    const now = new Date(nowMs);
    const clock = pad(due.getHours()) + ':' + pad(due.getMinutes());
    if (sameDay(due, now)) return 'Today at ' + clock;
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    if (sameDay(due, tomorrow)) return 'Tomorrow at ' + clock;
    return DAYS[due.getDay()] + ' ' + clock;
  }

  // A moment in words: "Dec 6, 07:30".
  function stampText(ms) {
    const d = new Date(ms);
    return MONTHS[d.getMonth()] + ' ' + d.getDate() + ', ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  // One run in words: "Finished Dec 6, 07:30" or "Did not finish Dec 6, 07:30".
  function runText(run) {
    return (run.ok ? 'Finished ' : 'Did not finish ') + stampText(run.at);
  }

  // What a row shows under the name: the first line of the prompt, cut to 90 characters.
  function previewOf(prompt) {
    const first = cleanPrompt(prompt).split('\n').find((line) => line.trim() !== '') || '';
    const chars = [...first];
    return chars.length > 90 ? chars.slice(0, 89).join('') + '…' : first;
  }

  return {
    MAX_ROUTINES,
    MAX_NAME,
    MAX_PROMPT,
    RUNS_KEPT,
    MIN_MINUTES,
    MAX_MINUTES,
    cleanName,
    cleanPrompt,
    sizeOf,
    parseClock,
    clockText,
    scheduleProblem,
    problemWith,
    countLine,
    scheduleText,
    nextText,
    stampText,
    runText,
    previewOf,
  };
});
