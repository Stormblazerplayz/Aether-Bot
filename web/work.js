/* Work time for the page: the slider under the send bar says how long a bot may keep working on one message, and the
 * ETA strip shows how far a timed run has got. The sums copy src/work.cpp (format_span and eta_epoch), so the page and
 * the server give the same answer to the second. Plain browser JavaScript; tests/test_work.js loads it in Node too.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.AetherWork = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const OFF = 0; // the slider at Off: no timer, one answer
  const CONTINUOUS = 481; // the last slider position: no time limit (1 to 480 are minutes)

  // The slider position a value stands for, 0 to 481, or -1 for anything else. The slider gives strings, so "45"
  // counts as well.
  function position(value) {
    if (typeof value !== 'number' && typeof value !== 'string') return -1;
    const n = Number(value);
    return Number.isInteger(n) && n >= OFF && n <= CONTINUOUS ? n : -1;
  }

  // The "work" field of a message: null for Off, {minutes: n} for a timed run, {continuous: true} for no time limit.
  // A value that is not a slider position is Off as well, so a stored value that went wrong never starts a long run.
  function requestFor(value) {
    const n = position(value);
    if (n <= OFF) return null;
    return n === CONTINUOUS ? { continuous: true } : { minutes: n };
  }

  // The slider position to show for a value: the value itself when it is a position, Off when it is not.
  function sliderValue(value) {
    const n = position(value);
    return n < 0 ? OFF : n;
  }

  // What the slider says: "Off", "1 minute", "45 minutes" or "Continuous".
  function sliderLabel(value) {
    const n = sliderValue(value);
    if (n === OFF) return 'Off';
    if (n === CONTINUOUS) return 'Continuous';
    return n === 1 ? '1 minute' : n + ' minutes';
  }

  // "45 s", "4 min 12 s", "2 min", "1 h 5 min", "3 h". Milliseconds in, rounded to whole seconds.
  function formatSpan(ms) {
    const value = Number(ms);
    const whole = Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
    const total = Math.floor((whole + 500) / 1000);
    if (total < 60) return total + ' s';
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (hours > 0) return hours + ' h' + (minutes > 0 ? ' ' + minutes + ' min' : '');
    return minutes + ' min' + (seconds > 0 ? ' ' + seconds + ' s' : '');
  }

  // When the job should be finished, in epoch milliseconds, or 0 when that is not known yet. A timed run is never
  // expected after its deadline: budget is the whole time in milliseconds, 0 when there is none. percent is what the
  // bot last reported, -1 when it has not said.
  function etaAt(now, started, budget, percent) {
    const elapsed = now - started;
    const deadline = budget > 0 ? started + budget : 0;
    const done = typeof percent === 'number' ? percent : -1;
    if (done >= 100) return deadline > 0 ? Math.min(now, deadline) : now;
    if (done > 0 && elapsed > 0) {
      const eta = now + Math.floor((elapsed * (100 - done)) / done);
      return deadline > 0 ? Math.min(eta, deadline) : eta;
    }
    return deadline;
  }

  // The same words as end_reason_text in src/work.cpp, for the end-of-run line of a run.
  const END_TEXT = {
    finished: 'The bot says it is finished.',
    time: 'The time was up.',
    tools: 'The bot used its tools as much as one message allows.',
    passes: 'The bot reached the most passes one run allows.',
    idle: 'The bot stopped making progress.',
    stopped: 'You stopped it.',
    error: 'Something went wrong.',
  };

  // Why a run ended, in words for the person. Empty for a reason nobody knows.
  function endReasonText(reason) {
    return Object.prototype.hasOwnProperty.call(END_TEXT, reason) ? END_TEXT[reason] : '';
  }

  return {
    CONTINUOUS,
    requestFor,
    sliderValue,
    sliderLabel,
    formatSpan,
    etaAt,
    endReasonText,
  };
});
