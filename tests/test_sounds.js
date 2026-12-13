// Tests for web/sounds.js: the sounds Aether makes itself. They check the exact lengths, the levels (no clipping, not too
// quiet), that the edges do not click, that the same input gives the same samples, and that play() stays silent when it
// should. Run from the project folder:  node --test tests/test_sounds.js
// A different copy of the module can be tested with AETHER_SOUNDS_PATH=/path/to/sounds.js (used for the deliberate break).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const S = require(process.env.AETHER_SOUNDS_PATH || path.resolve(__dirname, '..', 'web', 'sounds.js'));

function measure(samples) {
  let peak = 0;
  let sumSquares = 0;
  let clipped = 0;
  let bad = 0;
  for (const v of samples) {
    if (!Number.isFinite(v)) {
      bad += 1;
      continue;
    }
    const a = Math.abs(v);
    if (a > peak) peak = a;
    if (a >= 1) clipped += 1;
    sumSquares += v * v;
  }
  return { peak, rms: Math.sqrt(sumSquares / samples.length), clipped, bad };
}

test('there are exactly the eight sounds the spec asks for', () => {
  assert.deepEqual(S.NAMES, ['welcome', 'send', 'receive', 'timerStart', 'timerStop', 'tool', 'error', 'listen']);
});

test('exact lengths in seconds (last note end + 0.05 s tail)', () => {
  const expected = {
    welcome: 0.54 + 1.2 + 0.05, // 1.79
    send: 0.07 + 0.16 + 0.05, // 0.28
    receive: 0.1 + 0.3 + 0.05, // 0.45
    timerStart: 0.2 + 0.25 + 0.05, // 0.50
    timerStop: 0.2 + 0.3 + 0.05, // 0.55
    tool: 0.05 + 0.05, // 0.10
    error: 0.18 + 0.4 + 0.05, // 0.63
    listen: 0.08 + 0.14 + 0.05, // 0.27
  };
  for (const name of S.NAMES) {
    assert.ok(Math.abs(S.durationSeconds(name) - expected[name]) < 1e-9, name + ' length ' + S.durationSeconds(name));
    const samples = S.synthesize(name, 44100);
    assert.equal(samples.length, Math.ceil(S.durationSeconds(name) * 44100), name + ' sample count is not the length times the rate');
    assert.ok(Math.abs(samples.length / 44100 - expected[name]) < 0.001, name + ' sample count ' + samples.length);
  }
});

test('every sound has a real level: audible, never clipped, no bad numbers', () => {
  for (const name of S.NAMES) {
    const m = measure(S.synthesize(name, 44100));
    assert.equal(m.bad, 0, name + ' has NaN or Infinity');
    assert.equal(m.clipped, 0, name + ' clips');
    assert.ok(m.peak <= 0.6, name + ' peak ' + m.peak + ' is too loud for a soft sound');
    assert.ok(m.peak >= 0.05, name + ' peak ' + m.peak + ' is too quiet to hear');
    assert.ok(m.rms > 0.01, name + ' rms ' + m.rms + ' is too quiet');
  }
});

test('the first and last samples are silent, so no sound clicks at its start or end', () => {
  for (const name of S.NAMES) {
    const x = S.synthesize(name, 44100);
    assert.ok(Math.abs(x[0]) < 1e-6, name + ' starts at ' + x[0]);
    assert.ok(Math.abs(x[x.length - 1]) < 1e-3, name + ' ends at ' + x[x.length - 1]);
  }
});

test('a note fades out before it stops, so the cut at its end is near silent', () => {
  // 'tool' is one note of 0.05 s with no other note on top, so its end is easy to find.
  const x = S.synthesize('tool', 44100);
  const end = Math.round(0.05 * 44100);
  assert.ok(Math.abs(x[end - 1]) < 0.001, 'the note ends at ' + x[end - 1] + ', so it clicks');
});

test('the same sound made twice gives the same samples', () => {
  for (const name of S.NAMES) {
    const a = S.synthesize(name, 44100);
    const b = S.synthesize(name, 44100);
    assert.equal(a.length, b.length);
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) assert.fail(name + ' differs at sample ' + i);
    }
  }
});

test('the sample rate changes the sample count, not the length', () => {
  const a = S.synthesize('send', 22050);
  const b = S.synthesize('send', 48000);
  assert.ok(Math.abs(a.length / 22050 - 0.28) < 0.001);
  assert.ok(Math.abs(b.length / 48000 - 0.28) < 0.001);
});

test('an unknown sound name is an error, not silence', () => {
  assert.throws(() => S.synthesize('nope'), /No sound called nope/);
  assert.throws(() => S.durationSeconds('nope'), /No sound called nope/);
});

test('play() stays silent when quiet mode is on, and when the sound is unknown', () => {
  S.setQuiet(true);
  assert.equal(S.play('send'), false, 'quiet mode must block the sound');
  S.setQuiet(false);
  assert.equal(S.play('nope'), false, 'an unknown name must not play');
});

test('play() has no audio device in Node, so it reports silence instead of failing', () => {
  assert.equal(S.play('send'), false);
});

test('volume maps to gain: 0 is silent, 100 is 0.8, the default 40 is 0.32', () => {
  S.setVolume(0);
  assert.equal(S.volume, 0);
  S.setVolume(100);
  assert.ok(Math.abs(S.volumeGain() - 0.8) < 1e-12);
  S.setVolume(40);
  assert.ok(Math.abs(S.volumeGain() - 0.32) < 1e-12);
  S.setVolume(250);
  assert.equal(S.volume, 100, 'volume is clamped to 100');
  S.setVolume(-5);
  assert.equal(S.volume, 0, 'volume is clamped to 0');
  S.setVolume(40);
});
