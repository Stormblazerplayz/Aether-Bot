// Tests for the work-time helpers in web/work.js: the slider's value and label, the request a message carries, the
// time shown under the slider, the ETA and the end-of-run words. Plain Node, no DOM. The numbers mirror
// tests/cpp/test_work.cpp, so the page and the server agree to the second.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../web/work.js');

test('requestFor: Off sends no work field, minutes and Continuous send their own request', () => {
  assert.equal(W.requestFor(0), null);
  assert.deepEqual(W.requestFor(1), { minutes: 1 });
  assert.deepEqual(W.requestFor(480), { minutes: 480 });
  assert.deepEqual(W.requestFor(481), { continuous: true });
  assert.equal(W.requestFor(482), null);
});

test('requestFor: the slider gives strings, which count the same as numbers', () => {
  assert.deepEqual(W.requestFor('45'), { minutes: 45 });
  assert.deepEqual(W.requestFor('481'), { continuous: true });
  assert.equal(W.requestFor('0'), null);
  assert.equal(W.requestFor(''), null);
});

test('requestFor: anything that is not a slider position is Off, never a long run', () => {
  const bad = [undefined, null, '', 'abc', true, false, NaN, Infinity, -1, 1.5, '1.5', '9999', {}, []];
  for (const value of bad) {
    assert.equal(W.requestFor(value), null, 'value ' + String(value));
  }
});

test('sliderValue: a stored value that went wrong shows as Off', () => {
  assert.equal(W.sliderValue('45'), 45);
  assert.equal(W.sliderValue(481), 481);
  assert.equal(W.sliderValue(482), 0);
  assert.equal(W.sliderValue('junk'), 0);
  assert.equal(W.sliderValue(undefined), 0);
});

test('sliderLabel: Off, minutes with the singular for one, and Continuous', () => {
  assert.equal(W.CONTINUOUS, 481);
  assert.equal(W.sliderLabel(0), 'Off');
  assert.equal(W.sliderLabel(1), '1 minute');
  assert.equal(W.sliderLabel('2'), '2 minutes');
  assert.equal(W.sliderLabel(45), '45 minutes');
  assert.equal(W.sliderLabel(480), '480 minutes');
  assert.equal(W.sliderLabel(481), 'Continuous');
  assert.equal(W.sliderLabel(482), 'Off');
});

test('formatSpan: the same words as format_span in src/work.cpp', () => {
  assert.equal(W.formatSpan(45000), '45 s');
  assert.equal(W.formatSpan(4 * 60000 + 12000), '4 min 12 s');
  assert.equal(W.formatSpan(3600000), '1 h');
  assert.equal(W.formatSpan(3900000), '1 h 5 min');
  assert.equal(W.formatSpan(3630000), '1 h');
  assert.equal(W.formatSpan(10800000), '3 h');
  assert.equal(W.formatSpan(120000), '2 min');
  assert.equal(W.formatSpan(59999), '1 min');
  assert.equal(W.formatSpan(500), '1 s');
  assert.equal(W.formatSpan(499), '0 s');
  assert.equal(W.formatSpan(-5), '0 s');
});

test('formatSpan: bad input reads as no time at all', () => {
  assert.equal(W.formatSpan(NaN), '0 s');
  assert.equal(W.formatSpan(undefined), '0 s');
  assert.equal(W.formatSpan('junk'), '0 s');
});

test('etaAt: the same figures as eta_epoch in src/work.cpp', () => {
  assert.equal(W.etaAt(20000, 0, 0, 50), 40000); // half done after 20 s: 20 s more
  assert.equal(W.etaAt(10000, 0, 60000, 25), 40000);
  assert.equal(W.etaAt(10000, 0, 60000, 10), 60000); // a slow estimate is held to the deadline
  assert.equal(W.etaAt(10000, 0, 60000, -1), 60000); // no report yet: the deadline
  assert.equal(W.etaAt(10000, 0, 0, -1), 0); // no report and no deadline: not known
  assert.equal(W.etaAt(5000, 0, 0, 100), 5000);
  assert.equal(W.etaAt(90000, 0, 60000, 100), 60000);
  assert.equal(W.etaAt(0, 0, 0, 50), 0); // nothing has elapsed yet
});

test('etaAt: a run that started later than zero, with its deadline', () => {
  // Started at 1000 ms with a five minute budget of 1000 ms a minute: the deadline is 6000.
  assert.equal(W.etaAt(2000, 1000, 5000, -1), 6000); // no report yet: the deadline
  assert.equal(W.etaAt(2000, 1000, 5000, 50), 3000); // half done after one second: one more second
});

test('etaAt: bad percentages count as no report, and done is never past the deadline', () => {
  assert.equal(W.etaAt(10000, 0, 60000, NaN), 60000);
  assert.equal(W.etaAt(10000, 0, 60000, undefined), 60000);
  assert.equal(W.etaAt(10000, 0, 60000, 150), 10000); // over 100 counts as done: now
  assert.equal(W.etaAt(90000, 0, 60000, 150), 60000);
});

test('endReasonText: the words for a run, and nothing for a reason nobody knows', () => {
  assert.equal(W.endReasonText('finished'), 'The bot says it is finished.');
  assert.equal(W.endReasonText('time'), 'The time was up.');
  assert.equal(W.endReasonText('nonsense'), '');
  assert.equal(W.endReasonText('constructor'), '');
  assert.equal(W.endReasonText(undefined), '');
});
