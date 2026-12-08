// Tests for the voice helpers in web/voice.js: what Read aloud says for a reply written in markdown, how that is cut into
// pieces, and the Voice settings. Plain Node, no DOM, no speech engine: the page's own use of the speech engine is
// checked by tests/ui_probe.js with a stand-in engine.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const V = require('../web/voice.js');

// ---- the numbers and words

test('the limits and the fixed words', () => {
  assert.equal(V.RATE_MIN, 0.5);
  assert.equal(V.RATE_MAX, 2);
  assert.equal(V.RATE_STEP, 0.25);
  assert.equal(V.RATE_DEFAULT, 1);
  assert.equal(V.MAX_PIECE_CHARS, 200);
  assert.equal(V.MAX_VOICE_NAME, 200);
  assert.equal(V.CODE_NOTE, 'Code block skipped.');
  assert.equal(V.LINK_WORDS, 'a link');
  assert.equal(V.IMAGE_WORDS, 'image');
  assert.equal(V.SAMPLE, 'Hello. This is how I will read your replies.');
});

test('the file has no page in it: it touches no document, window or speech engine', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'web', 'voice.js'), 'utf8');
  const code = source.split('\n').filter((line) => !/^\s*(\/\/|\/?\*)/.test(line)).join('\n');
  assert.ok(!/\bdocument\b|\bwindow\b|speechSynthesis|SpeechSynthesisUtterance|localStorage/.test(code));
});

// ---- spokenText

test('spokenText: marks vanish and the words stay', () => {
  assert.equal(V.spokenText('# Title\n\nSome **bold** and *italic* and `code`.'), 'Title.\n\nSome bold and italic and code.');
  assert.equal(V.spokenText('Use __bold__ or ~~gone~~ words'), 'Use bold or gone words');
  assert.equal(V.spokenText('## Title ##'), 'Title.');
  assert.equal(V.spokenText('## Done!'), 'Done!');
  assert.equal(V.spokenText('a \\* b and \\_c\\_'), 'a * b and _c_');
});

test('spokenText: snake_case words and sums keep their marks', () => {
  assert.equal(V.spokenText('use snake_case_names here and 2 * 3 * 4'), 'use snake_case_names here and 2 * 3 * 4');
  assert.equal(V.spokenText('a *b*c'), 'a bc');
});

test('spokenText: lists become short lines of their own', () => {
  assert.equal(V.spokenText('- one\n- two.\n1. three\n2) four'), 'one.\ntwo.\nthree.\nfour.');
  assert.equal(V.spokenText('  - nested item\n+ plus item'), 'nested item.\nplus item.');
  assert.equal(V.spokenText('- [x] done thing\n- [ ] open thing'), 'done thing.\nopen thing.');
});

test('spokenText: links keep their words, addresses become "a link", pictures keep their description', () => {
  assert.equal(V.spokenText('See [the docs](https://example.com/x) now'), 'See the docs now');
  assert.equal(V.spokenText('See [the docs][1] now'), 'See the docs now');
  assert.equal(V.spokenText('Go to https://example.com/a?b=1 now.'), 'Go to a link now.');
  assert.equal(V.spokenText('Go to <https://example.com/a> now.'), 'Go to a link now.');
  assert.equal(V.spokenText('![A cat](cat.png) and ![](x.png)'), 'A cat and image');
  assert.equal(V.spokenText('- [A](https://a.example) and [B](https://b.example)'), 'A and B.');
});

test('spokenText: a stop after an address stays, and an address with brackets in it is not left in pieces', () => {
  assert.equal(V.spokenText('See https://example.org/page.'), 'See a link.');
  assert.equal(V.spokenText('See https://example.org/a, then https://example.org/b!'), 'See a link, then a link!');
  assert.equal(V.spokenText('Open [Foo](https://en.wikipedia.org/wiki/Foo_(bar)) now'), 'Open Foo now');
  assert.equal(V.spokenText('Try [bad](javascript:alert(1)).'), 'Try bad.');
  assert.equal(V.spokenText('![A cat](https://x.example/c_(1).png) sat'), 'A cat sat');
});

test('spokenText: code is skipped, and one phrase says so', () => {
  assert.equal(V.spokenText('Before\n```js\nlet a = 1;\n```\nAfter'), 'Before\nCode block skipped.\nAfter');
  assert.equal(V.spokenText('Before\n```\ncode forever'), 'Before\nCode block skipped.');
  assert.equal(V.spokenText('```\none\n```\n\n~~~\ntwo\n~~~'), 'Code block skipped.\n\nCode block skipped.');
  assert.equal(V.spokenText('```\n~~~\nstill code\n```\nout'), 'Code block skipped.\nout');
  assert.equal(V.spokenText('````\n```\ninner\n```\n````\nout'), 'Code block skipped.\nout');
  assert.equal(V.spokenText('Run `npm test` now'), 'Run npm test now');
});

test('spokenText: tables, quotes and rules', () => {
  assert.equal(V.spokenText('| a | b |\n|---|---|\n| 1 | 2 |'), 'a, b.\n1, 2.');
  assert.equal(V.spokenText('| Name | Age |\n|:--|--:|\n| Ann | **9** |'), 'Name, Age.\nAnn, 9.');
  assert.equal(V.spokenText('> quoted line'), 'quoted line');
  assert.equal(V.spokenText('> > deep quote'), 'deep quote');
  assert.equal(V.spokenText('a\n---\nb'), 'a\nb');
  assert.equal(V.spokenText('a\n* * *\nb'), 'a\nb');
});

test('spokenText: markup, entities, line ends and odd input', () => {
  assert.equal(V.spokenText('a &amp; b <b>x</b> &lt;c&gt;'), 'a & b x <c>');
  assert.equal(V.spokenText('one\r\ntwo\r\n\r\nthree'), 'one\ntwo\n\nthree');
  assert.equal(V.spokenText('a\n\n\n\n\nb'), 'a\n\nb');
  assert.equal(V.spokenText('   spaced    out   words  '), 'spaced out words');
  for (const odd of ['', null, undefined, 5, {}, [], true]) assert.equal(V.spokenText(odd), '');
  assert.equal(V.spokenText('\n\n  \n'), '');
});

// ---- piecesOf

test('piecesOf: short text stays in one piece, paragraphs stay apart', () => {
  assert.deepEqual(V.piecesOf(''), []);
  assert.deepEqual(V.piecesOf('  \n \n'), []);
  assert.deepEqual(V.piecesOf(undefined), []);
  assert.deepEqual(V.piecesOf('Hello there. How are you? I am fine.'), ['Hello there. How are you? I am fine.']);
  assert.deepEqual(V.piecesOf('First paragraph.\n\nSecond one. It has two.'), ['First paragraph.', 'Second one. It has two.']);
  assert.deepEqual(V.piecesOf('one.\ntwo.\nthree.'), ['one.', 'two.', 'three.']);
});

test('piecesOf: sentences share a piece while it stays inside the limit', () => {
  const text = 'Alpha beta gamma. Delta epsilon zeta. Eta theta iota. Kappa lambda mu.';
  assert.deepEqual(V.piecesOf(text, 40), ['Alpha beta gamma. Delta epsilon zeta.', 'Eta theta iota. Kappa lambda mu.']);
  assert.deepEqual(V.piecesOf(text, 20), ['Alpha beta gamma.', 'Delta epsilon zeta.', 'Eta theta iota.', 'Kappa lambda mu.']);
  assert.deepEqual(V.piecesOf(text, 200), [text]);
  // two sentences of 17 and 19 letters and a space make exactly 37: they share a piece at 37 and not at 36
  assert.deepEqual(V.piecesOf('Alpha beta gamma. Delta epsilon zeta.', 37), ['Alpha beta gamma. Delta epsilon zeta.']);
  assert.deepEqual(V.piecesOf('Alpha beta gamma. Delta epsilon zeta.', 36), ['Alpha beta gamma.', 'Delta epsilon zeta.']);
});

test('piecesOf: a sentence is not split at a short word with a stop or at a number', () => {
  assert.deepEqual(V.piecesOf('Use e.g. the second one. It costs 3.5 dollars.'), ['Use e.g. the second one. It costs 3.5 dollars.']);
  assert.deepEqual(V.piecesOf('Is it? Yes! "Quote." (Next) Done…', 20), ['Is it? Yes! "Quote."', '(Next) Done…']);
  // a stop before a small letter is not the end of a sentence: the cut falls at the last space inside the limit, not at "e.g."
  assert.deepEqual(V.piecesOf('Pick e.g. the red one.', 20), ['Pick e.g. the red', 'one.']);
});

test('piecesOf: a long sentence is cut at a comma, a semicolon, a colon, a dash, a space, or where it stands', () => {
  assert.deepEqual(V.piecesOf('word word word word word word word word word word, ' + 'x x x x x x x x x x', 30),
    ['word word word word word word', 'word word word word,', 'x x x x x x x x x x']);
  assert.deepEqual(V.piecesOf('aaaa bbbb; cccc dddd eeee ffff gggg hhhh', 25), ['aaaa bbbb;', 'cccc dddd eeee ffff gggg', 'hhhh']);
  assert.deepEqual(V.piecesOf('aaaa bbbb - cccc dddd eeee ffff gggg hhhh', 25), ['aaaa bbbb -', 'cccc dddd eeee ffff gggg', 'hhhh']);
  assert.deepEqual(V.piecesOf('Note: aaaa bbbb cccc dddd eeee ffff gggg', 25), ['Note:', 'aaaa bbbb cccc dddd eeee', 'ffff gggg']);
  assert.deepEqual(V.piecesOf('A'.repeat(450), 200).map((s) => s.length), [200, 200, 50]);
  assert.equal(V.piecesOf('A'.repeat(450)).length, 3);
});

test('piecesOf: the smallest limit is 20, and a bad limit means 200', () => {
  assert.deepEqual(V.piecesOf('A'.repeat(50), 5).map((s) => s.length), [20, 20, 10]);
  assert.deepEqual(V.piecesOf('A'.repeat(450), 0).map((s) => s.length), [200, 200, 50]);
  assert.deepEqual(V.piecesOf('A'.repeat(450), NaN).map((s) => s.length), [200, 200, 50]);
});

test('piecesOf: no letter is lost and no piece is over the limit, for 400 made-up texts', () => {
  let seed = 12345;
  const next = (n) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  const words = ['a', 'bb', 'ccc', 'dddd', 'eeeee', 'ffffff', 'ggggggg', 'The', 'It', 'x1', '3.5', 'e.g.'];
  const stops = ['.', '!', '?', ',', ';', ':', ' -', '…', ''];
  for (let run = 0; run < 400; run++) {
    let text = '';
    const count = 1 + next(120);
    for (let i = 0; i < count; i++) {
      text += words[next(words.length)] + stops[next(stops.length)] + (next(15) === 0 ? '\n' : next(40) === 0 ? '\n\n' : ' ');
    }
    const limit = 20 + next(200);
    const pieces = V.piecesOf(text, limit);
    assert.ok(pieces.every((p) => p.length > 0 && p.length <= limit), `run ${run}: a piece is empty or over ${limit}`);
    assert.equal(pieces.join('').replace(/\s/g, ''), text.replace(/\s/g, ''), `run ${run}: letters were lost or added`);
  }
});

// ---- the Voice settings

test('clampRate: a speed from 0.5 to 2 in steps of 0.05, else the usual speed', () => {
  assert.equal(V.clampRate(1), 1);
  assert.equal(V.clampRate(0.5), 0.5);
  assert.equal(V.clampRate(2), 2);
  assert.equal(V.clampRate(0.1), 0.5);
  assert.equal(V.clampRate(9), 2);
  assert.equal(V.clampRate(-3), 0.5);
  assert.equal(V.clampRate(1.26), 1.25);
  assert.equal(V.clampRate(1.3), 1.3);
  assert.equal(V.clampRate(1.333), 1.35);
  for (const odd of ['1.5', null, undefined, NaN, Infinity, -Infinity, {}, [], true]) assert.equal(V.clampRate(odd), 1);
});

test('settingsFrom: what was saved, made safe', () => {
  const usual = { voice: '', rate: 1, auto: false };
  assert.deepEqual(V.settingsFrom(undefined), usual);
  assert.deepEqual(V.settingsFrom(null), usual);
  assert.deepEqual(V.settingsFrom(''), usual);
  assert.deepEqual(V.settingsFrom('not json'), usual);
  assert.deepEqual(V.settingsFrom('[1,2]'), usual);
  assert.deepEqual(V.settingsFrom('5'), usual);
  assert.deepEqual(V.settingsFrom([]), usual);
  assert.deepEqual(V.settingsFrom('{"voice":"Zira","rate":1.5,"auto":true}'), { voice: 'Zira', rate: 1.5, auto: true });
  assert.deepEqual(V.settingsFrom({ voice: '  Zira  ', rate: 0.75, auto: true }), { voice: 'Zira', rate: 0.75, auto: true });
  assert.deepEqual(V.settingsFrom({ voice: 7, rate: '2', auto: 'yes' }), usual);
  assert.deepEqual(V.settingsFrom({ auto: 1 }), usual);
  assert.deepEqual(V.settingsFrom({ rate: 50 }), { voice: '', rate: 2, auto: false });
  assert.deepEqual(V.settingsFrom({ voice: 'v'.repeat(200) }), { voice: 'v'.repeat(200), rate: 1, auto: false });
  assert.deepEqual(V.settingsFrom({ voice: 'v'.repeat(201) }), usual);
  assert.deepEqual(V.settingsFrom({ voice: 'Zira', extra: 'ignored' }), { voice: 'Zira', rate: 1, auto: false });
});

test('settingsText: saves only the three settings, and reads back the same', () => {
  assert.equal(V.settingsText({ voice: 'Zira', rate: 1.5, auto: true, extra: 1 }), '{"voice":"Zira","rate":1.5,"auto":true}');
  assert.equal(V.settingsText(undefined), '{"voice":"","rate":1,"auto":false}');
  const kept = { voice: 'David', rate: 0.75, auto: true };
  assert.deepEqual(V.settingsFrom(V.settingsText(kept)), kept);
});

test('rateLabel: the speed as it is read', () => {
  assert.equal(V.rateLabel(1), '1×');
  assert.equal(V.rateLabel(1.25), '1.25×');
  assert.equal(V.rateLabel(0.5), '0.5×');
  assert.equal(V.rateLabel(2), '2×');
  assert.equal(V.rateLabel(0.75), '0.75×');
  assert.equal(V.rateLabel(99), '2×');
  assert.equal(V.rateLabel('x'), '1×');
});

// ---- pickVoice

test('pickVoice: the saved voice, else the page language (the engine\'s own choice first), else the first', () => {
  const voices = [
    { name: 'Hans', lang: 'de-DE', default: false },
    { name: 'Zira', lang: 'en-US', default: false },
    { name: 'David', lang: 'en-US', default: true },
    { name: 'Hazel', lang: 'en-GB', default: false },
  ];
  assert.equal(V.pickVoice(voices, 'Hazel', 'en-US').name, 'Hazel');
  assert.equal(V.pickVoice(voices, 'Gone', 'en-GB').name, 'David');
  assert.equal(V.pickVoice(voices, '', 'en-US').name, 'David');
  assert.equal(V.pickVoice(voices, '', 'de').name, 'Hans');
  assert.equal(V.pickVoice(voices, '', 'fr-FR').name, 'David');
  assert.equal(V.pickVoice(voices, '', '').name, 'David');
  assert.equal(V.pickVoice(voices, undefined, undefined).name, 'David');
  const plain = [{ name: 'One', lang: 'fr-FR' }, { name: 'Two', lang: 'en-US' }];
  assert.equal(V.pickVoice(plain, '', 'en-US').name, 'Two');
  assert.equal(V.pickVoice(plain, '', 'xx').name, 'One');
  assert.equal(V.pickVoice([], 'x', 'en'), null);
  assert.equal(V.pickVoice(null, 'x', 'en'), null);
  assert.equal(V.pickVoice([null, {}, { name: 5 }], '', 'en'), null);
});

// ---- voiceLabel

test('voiceLabel: the language is added in brackets unless the name already says it', () => {
  // names with no language in them get it
  assert.equal(V.voiceLabel({ name: 'Samantha', lang: 'en-US' }), 'Samantha (en-US)');
  assert.equal(V.voiceLabel({ name: 'Google UK English Female', lang: 'en-GB' }), 'Google UK English Female (en-GB)');
  assert.equal(V.voiceLabel({ name: 'Alex (Enhanced)', lang: 'en-US' }), 'Alex (Enhanced) (en-US)');
  assert.equal(V.voiceLabel({ name: '  Zira  ', lang: ' en-US ' }), 'Zira (en-US)');
  // Windows names already end with the language, so it is not said twice
  assert.equal(V.voiceLabel({ name: 'Microsoft David - English (United States)', lang: 'en-US' }), 'Microsoft David - English (United States)');
  assert.equal(
    V.voiceLabel({ name: 'Microsoft Aria Online (Natural) - English (United States)', lang: 'en-US' }),
    'Microsoft Aria Online (Natural) - English (United States)',
  );
  assert.equal(V.voiceLabel({ name: 'Microsoft Hazel - English (Great Britain)', lang: 'en-GB' }), 'Microsoft Hazel - English (Great Britain)');
  // a name that holds the code (any letter case) is left alone
  assert.equal(V.voiceLabel({ name: 'Voice en-US 2', lang: 'en-US' }), 'Voice en-US 2');
  assert.equal(V.voiceLabel({ name: 'voice EN-us', lang: 'en-US' }), 'voice EN-us');
  // no language, no name, or no voice at all
  assert.equal(V.voiceLabel({ name: 'Alex', lang: '' }), 'Alex');
  assert.equal(V.voiceLabel({ name: 'Alex' }), 'Alex');
  assert.equal(V.voiceLabel({ name: '', lang: 'fr-FR' }), 'fr-FR');
  assert.equal(V.voiceLabel({ name: 5, lang: 'fr-FR' }), 'fr-FR');
  assert.equal(V.voiceLabel({}), '');
  assert.equal(V.voiceLabel(null), '');
  assert.equal(V.voiceLabel(undefined), '');
});

// ---- failureText

test('failureText: our own stop says nothing, every other error has words that say what to do', () => {
  assert.equal(V.failureText('canceled'), '');
  assert.equal(V.failureText('interrupted'), '');
  assert.equal(V.failureText('not-allowed'), 'The reply could not be read aloud just yet. Press Read aloud again.');
  const sound = 'The sound for Read aloud could not be played. Check the speakers and try again.';
  assert.equal(V.failureText('audio-busy'), sound);
  assert.equal(V.failureText('audio-hardware'), sound);
  const voice = 'That voice is not available on this PC. Pick another one in Settings, under Sound.';
  assert.equal(V.failureText('language-unavailable'), voice);
  assert.equal(V.failureText('voice-unavailable'), voice);
  const other = 'Reading aloud did not work. Pick another voice in Settings, under Sound.';
  for (const reason of ['synthesis-failed', 'synthesis-unavailable', 'text-too-long', 'invalid-argument', 'network', '', undefined, null, 5, {}]) {
    assert.equal(V.failureText(reason), other, String(reason));
  }
});

// ---- the reader, with a stand-in speech engine

// The stand-in keeps what it is given in a queue, like a real engine, and the test ends or breaks each piece by hand.
// With dropOnCancel on it also does what Chrome does: it reports an "interrupted" error for every piece it drops, a moment later.
function makeEngine(options = {}) {
  const log = [];
  const synth = {
    speaking: false,
    paused: options.paused === true,
    queue: [],
    voices: options.voices || [],
    speak(utterance) {
      if (options.speakThrows) throw new Error('no engine');
      log.push('speak:' + utterance.text);
      synth.queue.push(utterance);
      synth.speaking = true;
    },
    cancel() {
      log.push('cancel');
      const dropped = synth.queue;
      synth.queue = [];
      synth.speaking = false;
      if (options.dropOnCancel) {
        queueMicrotask(() => dropped.forEach((u) => u.onerror && u.onerror({ error: 'interrupted' })));
      }
    },
    resume() {
      log.push('resume');
      synth.paused = false;
    },
    getVoices() {
      if (options.voicesThrow) throw new Error('no list');
      return synth.voices;
    },
  };
  if (options.noVoiceList) delete synth.getVoices;
  class Utterance {
    constructor(text) {
      this.text = text;
    }
  }
  return {
    synth,
    Utterance,
    log,
    spoken: () => synth.queue[0],
    // the engine finishes the piece it is saying
    finish() {
      const utterance = synth.queue.shift();
      synth.speaking = synth.queue.length > 0;
      utterance.onend({});
      return utterance;
    },
    // the engine fails on the piece it is saying
    fail(reason) {
      const utterance = synth.queue.shift();
      synth.speaking = synth.queue.length > 0;
      utterance.onerror({ error: reason });
      return utterance;
    },
  };
}

// A reader wired to a stand-in engine, with a clock the test turns by hand and a record of what the page would be told.
function makeReader(options = {}) {
  const engine = makeEngine(options);
  const timers = [];
  const told = { changes: [], problems: [] };
  const state = { settings: options.settings || { voice: '', rate: 1, auto: false } };
  const hooks = {
    settings: () => {
      if (options.settingsThrow) throw new Error('no storage');
      return state.settings;
    },
    change: (key) => told.changes.push(key),
    problem: (text) => told.problems.push(text),
  };
  const env = { synth: engine.synth, Utterance: engine.Utterance, lang: options.lang === undefined ? 'en-US' : options.lang };
  if (!options.realTimer) env.later = (fn, ms) => timers.push({ fn, ms });
  const reader = V.createReader(env, options.noHooks ? undefined : hooks);
  return { reader, engine, told, timers, state, tick: () => timers.splice(0).forEach((t) => t.fn()) };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('createReader: with no engine, no class or half an engine it says it is not supported and reads nothing', () => {
  for (const env of [undefined, null, {}, { synth: {} }, { synth: { speak() {}, cancel() {} } }, { Utterance: class {} },
    { synth: { speak() {} }, Utterance: class {} }, { synth: { cancel() {} }, Utterance: class {} },
    { synth: { speak() {}, cancel() {} }, Utterance: 5 }]) {
    const reader = V.createReader(env, {});
    assert.equal(reader.supported(), false);
    assert.equal(reader.read('k', 'Hello there.'), false);
    assert.equal(reader.key(), '');
    assert.deepEqual(reader.voices(), []);
    assert.doesNotThrow(() => reader.stop());
  }
  assert.doesNotThrow(() => V.createReader().stop());
});

test('createReader: one reply is said piece by piece, in order, each after the one before ended', () => {
  const r = makeReader();
  assert.equal(r.reader.supported(), true);
  assert.equal(r.reader.read('m1', '# Title\n\nSome **bold** text. Run `ls`.\n```\ncode\n```'), true);
  assert.equal(r.reader.key(), 'm1');
  assert.deepEqual(r.told.changes, ['m1']);
  assert.deepEqual(r.engine.log, ['cancel', 'speak:Title.']);
  assert.equal(r.engine.synth.queue.length, 1);
  r.engine.finish();
  assert.deepEqual(r.engine.log, ['cancel', 'speak:Title.', 'speak:Some bold text. Run ls.']);
  assert.equal(r.reader.key(), 'm1');
  r.engine.finish();
  assert.deepEqual(r.engine.log, ['cancel', 'speak:Title.', 'speak:Some bold text. Run ls.', 'speak:Code block skipped.']);
  assert.deepEqual(r.told.changes, ['m1']);
  r.engine.finish();
  assert.equal(r.reader.key(), '');
  assert.deepEqual(r.told.changes, ['m1', '']);
  assert.deepEqual(r.told.problems, []);
  assert.equal(r.engine.log.filter((entry) => entry === 'cancel').length, 1); // only the clean start: the end of a reading does not cut anything off
  assert.equal(r.timers.length, 0);
});

test('createReader: a piece carries the saved voice, the speed, the language and full pitch and volume', () => {
  const voices = [{ name: 'Hans', lang: 'de-DE' }, { name: 'Zira', lang: 'en-US' }, { name: 'David', lang: 'en-US', default: true }];
  const r = makeReader({ voices, settings: { voice: 'Zira', rate: 1.5, auto: false } });
  r.reader.read('k', 'Hello there.');
  const u = r.engine.spoken();
  assert.equal(u.text, 'Hello there.');
  assert.equal(u.voice.name, 'Zira');
  assert.equal(u.lang, 'en-US');
  assert.equal(u.rate, 1.5);
  assert.equal(u.pitch, 1);
  assert.equal(u.volume, 1);
});

test('createReader: with no saved voice the page language picks one, and a voice of another language sets its own language', () => {
  const voices = [{ name: 'Hans', lang: 'de-DE' }, { name: 'David', lang: 'en-US', default: true }];
  const r = makeReader({ voices });
  r.reader.read('k', 'Hello there.');
  assert.equal(r.engine.spoken().voice.name, 'David');
  const g = makeReader({ voices, settings: { voice: 'Hans', rate: 1, auto: false } });
  g.reader.read('k', 'Hallo.');
  assert.equal(g.engine.spoken().voice.name, 'Hans');
  assert.equal(g.engine.spoken().lang, 'de-DE');
});

test('createReader: with no voices at all it still speaks, with no voice set and the page language', () => {
  for (const options of [{}, { noVoiceList: true }, { voicesThrow: true }]) {
    const r = makeReader(options);
    assert.equal(r.reader.read('k', 'Hello there.'), true);
    const u = r.engine.spoken();
    assert.equal(u.voice, undefined);
    assert.equal(u.lang, 'en-US');
    assert.equal(u.rate, 1);
    assert.deepEqual(r.reader.voices(), []);
  }
  const none = makeReader({ lang: '' });
  none.reader.read('k', 'Hello there.');
  assert.equal(none.engine.spoken().lang, undefined);
});

test('createReader: reader.voices() lists what the engine has, as a copy', () => {
  const voices = [{ name: 'A', lang: 'en-US' }, { name: 'B', lang: 'en-GB' }];
  const r = makeReader({ voices });
  const list = r.reader.voices();
  assert.deepEqual(list.map((v) => v.name), ['A', 'B']);
  list.pop();
  assert.equal(r.reader.voices().length, 2);
});

test('createReader: the voice and speed are read again for each piece', () => {
  const voices = [{ name: 'Zira', lang: 'en-US' }, { name: 'David', lang: 'en-US', default: true }];
  const r = makeReader({ voices });
  r.reader.read('k', 'One.\nTwo.\nThree.');
  assert.equal(r.engine.spoken().rate, 1);
  assert.equal(r.engine.spoken().voice.name, 'David');
  r.state.settings = { voice: 'Zira', rate: 2, auto: false };
  r.engine.finish();
  assert.equal(r.engine.spoken().text, 'Two.');
  assert.equal(r.engine.spoken().rate, 2);
  assert.equal(r.engine.spoken().voice.name, 'Zira');
  r.state.settings = { voice: 'Zira', rate: 0.5, auto: false };
  r.engine.finish();
  assert.equal(r.engine.spoken().rate, 0.5);
});

test('createReader: settings that cannot be read or are broken mean the usual voice and speed', () => {
  const broke = makeReader({ settingsThrow: true });
  assert.equal(broke.reader.read('k', 'One.\nTwo.'), true);
  assert.equal(broke.engine.spoken().rate, 1);
  broke.engine.finish();
  assert.equal(broke.engine.spoken().text, 'Two.');
  const odd = makeReader({ settings: { voice: 5, rate: 'fast', auto: 'yes' } });
  odd.reader.read('k', 'Hello there.');
  assert.equal(odd.engine.spoken().rate, 1);
  const bare = makeReader({ noHooks: true });
  assert.equal(bare.reader.read('k', 'Hello there.'), true);
  assert.equal(bare.engine.spoken().rate, 1);
  assert.doesNotThrow(() => bare.engine.finish());
  assert.equal(bare.reader.key(), '');
});

test('createReader: nothing to say (no words, only code marks or a rule) leaves a reading in progress alone', () => {
  const r = makeReader();
  assert.equal(r.reader.read('a', 'First reply.'), true);
  const before = r.engine.log.slice();
  for (const empty of ['', '   ', '---', '| --- | --- |', null, undefined, 5]) assert.equal(r.reader.read('b', empty), false);
  assert.equal(r.reader.key(), 'a');
  assert.deepEqual(r.engine.log, before);
  assert.deepEqual(r.told.changes, ['a']);
  assert.equal(r.engine.synth.queue.length, 1);
});

test('createReader: starting a second reading cuts the first off, waits RESTART_MS, then says the new one from its start', () => {
  const r = makeReader();
  r.reader.read('a', 'Alpha one.\nAlpha two.');
  r.engine.finish();
  assert.equal(r.engine.spoken().text, 'Alpha two.');
  assert.equal(r.reader.read('b', 'Beta one.\nBeta two.'), true);
  assert.equal(r.reader.key(), 'b');
  assert.deepEqual(r.told.changes, ['a', 'b']);
  assert.equal(r.timers.length, 1);
  assert.equal(r.timers[0].ms, V.RESTART_MS);
  assert.equal(V.RESTART_MS, 80);
  assert.equal(r.engine.synth.queue.length, 0); // the old piece was cut and the new one has not started
  r.tick();
  assert.equal(r.engine.spoken().text, 'Beta one.');
  r.engine.finish();
  assert.equal(r.engine.spoken().text, 'Beta two.');
  r.engine.finish();
  assert.equal(r.reader.key(), '');
  assert.deepEqual(r.told.changes, ['a', 'b', '']);
  assert.deepEqual(r.engine.log, ['cancel', 'speak:Alpha one.', 'speak:Alpha two.', 'cancel', 'speak:Beta one.', 'speak:Beta two.']);
});

test('createReader: reading the same reply again starts it over from its first piece', () => {
  const r = makeReader();
  r.reader.read('a', 'One.\nTwo.');
  r.engine.finish();
  r.reader.read('a', 'One.\nTwo.');
  r.tick();
  assert.equal(r.engine.spoken().text, 'One.');
  assert.deepEqual(r.told.changes, ['a', 'a']);
});

test('createReader: callbacks from a reading that was cut off are ignored (no skipped piece, no stop, no message)', async () => {
  const r = makeReader({ dropOnCancel: true });
  r.reader.read('a', 'Alpha one.\nAlpha two.');
  const old = r.engine.spoken();
  r.reader.read('b', 'Beta one.\nBeta two.');
  r.tick();
  assert.equal(r.engine.spoken().text, 'Beta one.');
  old.onend({}); // the old piece reports it ended, late
  old.onerror({ error: 'not-allowed' }); // and an error, late
  await tick(); // the engine's own "interrupted" for the dropped piece arrives
  assert.equal(r.reader.key(), 'b');
  assert.equal(r.engine.spoken().text, 'Beta one.');
  assert.equal(r.engine.synth.queue.length, 1);
  assert.deepEqual(r.told.changes, ['a', 'b']);
  assert.deepEqual(r.told.problems, []);
  r.engine.finish();
  assert.equal(r.engine.spoken().text, 'Beta two.');
});

test('createReader: a timer from a reading that was stopped before it fired does nothing', () => {
  const r = makeReader();
  r.reader.read('a', 'Alpha.');
  r.reader.read('b', 'Beta.');
  assert.equal(r.timers.length, 1);
  r.reader.stop();
  r.tick();
  assert.equal(r.engine.synth.queue.length, 0);
  assert.equal(r.reader.key(), '');
  r.reader.read('c', 'Gamma.');
  r.reader.read('d', 'Delta.');
  r.reader.read('e', 'Epsilon.');
  assert.equal(r.timers.length, 2);
  r.tick(); // both timers fire: of the cut-off readings only the last one may speak (Gamma started at once, on a quiet engine)
  assert.deepEqual(r.engine.log.filter((entry) => entry.startsWith('speak:')), ['speak:Alpha.', 'speak:Gamma.', 'speak:Epsilon.']);
  assert.equal(r.reader.key(), 'e');
});

test('createReader: stop cuts the engine off, tells the page once, and late callbacks do nothing', () => {
  const r = makeReader();
  r.reader.read('a', 'One.\nTwo.');
  const old = r.engine.spoken();
  r.reader.stop();
  assert.equal(r.reader.key(), '');
  assert.deepEqual(r.told.changes, ['a', '']);
  assert.equal(r.engine.synth.queue.length, 0);
  old.onend({});
  old.onerror({ error: 'interrupted' });
  assert.deepEqual(r.told.changes, ['a', '']);
  assert.equal(r.engine.synth.queue.length, 0);
  r.reader.stop();
  assert.deepEqual(r.told.changes, ['a', '']); // nothing was going, so nothing to tell
  assert.deepEqual(r.told.problems, []);
});

test('createReader: stop with nothing going still tells the engine to be quiet', () => {
  const r = makeReader();
  r.reader.stop();
  assert.deepEqual(r.engine.log, ['cancel']);
  assert.deepEqual(r.told.changes, []);
});

test('createReader: an engine already talking (from before) is cut off and the new reading waits for it', () => {
  const r = makeReader();
  r.engine.synth.speaking = true; // another reading this reader does not know about
  r.reader.read('a', 'Alpha.');
  assert.equal(r.timers.length, 1);
  assert.equal(r.engine.synth.queue.length, 0);
  r.tick();
  assert.equal(r.engine.spoken().text, 'Alpha.');
});

test('createReader: an idle engine starts at once, with no wait', () => {
  const r = makeReader();
  r.reader.read('a', 'Alpha.');
  assert.equal(r.timers.length, 0);
  assert.equal(r.engine.spoken().text, 'Alpha.');
});

test('createReader: an engine left paused is let go before a reading', () => {
  const r = makeReader({ paused: true });
  r.reader.read('a', 'Alpha.');
  assert.deepEqual(r.engine.log, ['cancel', 'resume', 'speak:Alpha.']);
  assert.equal(r.engine.synth.paused, false);
  const free = makeReader();
  free.reader.read('a', 'Alpha.');
  assert.ok(!free.engine.log.includes('resume'));
});

test('createReader: an error from the engine ends the reading, cuts it off and tells the page what to do', () => {
  const cases = [
    ['not-allowed', 'The reply could not be read aloud just yet. Press Read aloud again.'],
    ['audio-busy', 'The sound for Read aloud could not be played. Check the speakers and try again.'],
    ['voice-unavailable', 'That voice is not available on this PC. Pick another one in Settings, under Sound.'],
    ['synthesis-failed', 'Reading aloud did not work. Pick another voice in Settings, under Sound.'],
  ];
  for (const [reason, words] of cases) {
    const r = makeReader();
    r.reader.read('a', 'One.\nTwo.');
    r.engine.fail(reason);
    assert.equal(r.reader.key(), '', reason);
    assert.deepEqual(r.told.changes, ['a', ''], reason);
    assert.deepEqual(r.told.problems, [words], reason);
    assert.equal(r.engine.log[r.engine.log.length - 1], 'cancel', reason);
    assert.equal(r.engine.synth.queue.length, 0, reason);
  }
});

test('createReader: an error part way through a reply stops the rest of it', () => {
  const r = makeReader();
  r.reader.read('a', 'One.\nTwo.\nThree.');
  r.engine.finish();
  r.engine.fail('synthesis-failed');
  assert.deepEqual(r.engine.log.filter((entry) => entry.startsWith('speak:')), ['speak:One.', 'speak:Two.']);
  assert.equal(r.told.problems.length, 1);
});

test('createReader: a stop the engine reports that we did not ask for ends the reading quietly', () => {
  for (const reason of ['interrupted', 'canceled']) {
    const r = makeReader();
    r.reader.read('a', 'One.\nTwo.');
    r.engine.fail(reason);
    assert.equal(r.reader.key(), '', reason);
    assert.deepEqual(r.told.changes, ['a', ''], reason);
    assert.deepEqual(r.told.problems, [], reason);
  }
});

test('createReader: an error with no reason, or no event at all, still ends the reading with the usual words', () => {
  const r = makeReader();
  r.reader.read('a', 'One.');
  r.engine.spoken().onerror();
  assert.equal(r.reader.key(), '');
  assert.deepEqual(r.told.problems, ['Reading aloud did not work. Pick another voice in Settings, under Sound.']);
});

test('createReader: an engine that throws when given a piece ends the reading with the usual words', () => {
  const r = makeReader({ speakThrows: true });
  assert.equal(r.reader.read('a', 'Hello there.'), true);
  assert.equal(r.reader.key(), '');
  assert.deepEqual(r.told.changes, ['a', '']);
  assert.deepEqual(r.told.problems, ['Reading aloud did not work. Pick another voice in Settings, under Sound.']);
});

test('createReader: a failed reading does not stop the next one from working', () => {
  const r = makeReader();
  r.reader.read('a', 'One.');
  r.engine.fail('not-allowed');
  assert.equal(r.reader.read('b', 'Two.'), true);
  assert.equal(r.timers.length, 0); // the engine was cut off already, so nothing is running
  assert.equal(r.engine.spoken().text, 'Two.');
  assert.equal(r.reader.key(), 'b');
});

test('createReader: without a timer given it waits with setTimeout and then speaks', async () => {
  const r = makeReader({ realTimer: true });
  r.reader.read('a', 'Alpha.');
  r.reader.read('b', 'Beta.');
  assert.equal(r.engine.synth.queue.length, 0);
  await new Promise((resolve) => setTimeout(resolve, V.RESTART_MS + 120));
  assert.equal(r.engine.spoken().text, 'Beta.');
});

test('createReader: the key is kept as text', () => {
  const r = makeReader();
  r.reader.read(42, 'Hello there.');
  assert.equal(r.reader.key(), '42');
  assert.deepEqual(r.told.changes, ['42']);
});
