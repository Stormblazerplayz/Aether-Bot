// Tests for web/prefs.js: the page's own choices that have to survive a restart (the words typed and not sent, the
// slider, the switches), and how they are sent to the engine and loaded back. Plain Node, no browser: local storage, the
// engine and the clock are fakes, so every wait here is exact.
// Run from the project folder:  node tests/test_prefs.js
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const P = require(path.join(__dirname, '..', 'web', 'prefs.js'));

const DRAFT = 'aether.draft.v1';
const SLIDER = 'aether.work.v1';
const SOUND = 'aether.sound';
const MAX = P.MAX_VALUE;

const settle = () => new Promise((resolve) => setImmediate(resolve));

// A clock that only moves when the test says so. Timers run in the order of their time; after each one, the promises that
// it started are left to finish.
function clockwork() {
  let now = 1000;
  let nextId = 1;
  const queue = new Map();
  return {
    now: () => now,
    set(fn, ms) {
      const id = nextId++;
      queue.set(id, { fn, at: now + Math.max(0, ms) });
      return id;
    },
    clear(id) {
      queue.delete(id);
    },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        let next = null;
        for (const [id, timer] of queue) {
          if (timer.at <= end && (!next || timer.at < next.timer.at || (timer.at === next.timer.at && id < next.id))) {
            next = { id, timer };
          }
        }
        if (!next) break;
        queue.delete(next.id);
        now = Math.max(now, next.timer.at);
        next.timer.fn();
        await settle();
      }
      now = end;
      await settle();
    },
    waiting: () => queue.size,
  };
}

// A page's local storage, with its table in plain view.
function memory(entries) {
  const data = new Map(Object.entries(entries || {}));
  return {
    data,
    api: {
      get: (name) => (data.has(name) ? data.get(name) : null),
      set: (name, text) => {
        data.set(name, String(text));
      },
      remove: (name) => {
        data.delete(name);
      },
    },
  };
}

// A storage that the browser blocks: every call throws.
function blockedStore() {
  const boom = () => {
    throw new Error('blocked');
  };
  return { data: new Map(), api: { get: boom, set: boom, remove: boom } };
}

// The engine, as the page sees it. loadMode: 'ok', 'down' (an error), 'hang' (no answer) or 'junk' (the answer in
// engine.junk). saveMode: 'ok' or 'down'. refuse: {name: sentence}, a name the engine refuses (all of a change or none of
// it, as the real one does). While engine.holding, a save waits for engine.release().
function fakeEngine(initial) {
  const engine = {
    table: { ...(initial || {}) },
    loads: 0,
    saves: [],
    loadMode: 'ok',
    saveMode: 'ok',
    junk: null,
    refuse: {},
    holding: false,
    waiters: [],
    now: () => 0,
    release() {
      for (const finish of engine.waiters.splice(0)) finish();
    },
  };
  engine.remote = {
    load() {
      engine.loads += 1;
      if (engine.loadMode === 'down') return Promise.reject(new Error('Cannot reach Aether on this PC.'));
      if (engine.loadMode === 'hang') return new Promise(() => {});
      if (engine.loadMode === 'junk') return Promise.resolve(engine.junk);
      return Promise.resolve({ ...engine.table });
    },
    save(changes, options) {
      engine.saves.push({ changes: { ...changes }, keepalive: options.keepalive, at: engine.now() });
      const finish = () => {
        if (engine.saveMode === 'down') throw new Error('Cannot reach Aether on this PC.');
        for (const name of Object.keys(changes)) {
          if (name in engine.refuse) {
            const err = new Error(engine.refuse[name]);
            err.status = 400;
            throw err;
          }
        }
        for (const [name, text] of Object.entries(changes)) {
          if (text === null) delete engine.table[name];
          else engine.table[name] = text;
        }
        return { ok: true };
      };
      if (!engine.holding) return Promise.resolve().then(finish);
      return new Promise((resolve, reject) => {
        engine.waiters.push(() => {
          try {
            resolve(finish());
          } catch (err) {
            reject(err);
          }
        });
      });
    },
  };
  return engine;
}

// options: engine (what the engine holds), local (what this page's storage holds), known, blocked, onProblem.
function rig(options) {
  const opts = options || {};
  const clock = clockwork();
  const local = opts.blocked ? blockedStore() : memory(opts.local);
  const engine = fakeEngine(opts.engine);
  engine.now = clock.now;
  const told = [];
  const prefs = P.create({
    local: local.api,
    remote: engine.remote,
    known: opts.known || [],
    timers: clock,
    now: clock.now,
    onProblem: opts.onProblem || ((text) => told.push(text)),
  });
  return { prefs, local, engine, clock, told };
}

// A rig whose engine's copy is loaded, and whose first send (if any) has gone.
async function started(options) {
  const r = rig(options);
  assert.equal(await r.prefs.hydrate(), true);
  await r.clock.advance(0);
  return r;
}

// ---- the rules

test('the limits are the same as the engine has them in src/prefs.h', () => {
  const header = fs.readFileSync(path.join(__dirname, '..', 'src', 'prefs.h'), 'utf8');
  const number = (name) => {
    const found = new RegExp(name + '\\s*=\\s*([0-9]+)').exec(header);
    assert.ok(found, name + ' is in src/prefs.h');
    return Number(found[1]);
  };
  assert.equal(P.MAX_NAME, number('kPrefNameChars'));
  assert.equal(P.MAX_VALUE, number('kPrefValueBytes'));
  assert.equal(P.MAX_TOTAL, number('kPrefsTotalBytes'));
  assert.equal(P.MAX_PREFS, number('kMaxPrefs'));
});

test('a name starts with "aether.", has up to 40 characters of small letters, digits, dots, dashes and underscores', () => {
  const good = [DRAFT, SLIDER, SOUND, 'aether.x', 'aether.a-b_c.d9', 'aether.' + 'a'.repeat(33)];
  for (const name of good) assert.equal(P.validName(name), true, name);
  const bad = ['aether.', 'aether', 'Aether.draft', 'aether.Draft', 'aether.a b', 'aether.' + 'a'.repeat(34), '', 'other.draft',
    'xaether.a', 'aether.draft\n', 'aether.é', null, undefined, 5, {}, ['aether.a'], P.JOURNAL];
  for (const name of bad) assert.equal(P.validName(name), false, String(name));
});

test('byteLength counts the bytes that the engine counts (UTF-8)', () => {
  assert.equal(P.byteLength(''), 0);
  assert.equal(P.byteLength('abc'), 3);
  assert.equal(P.byteLength('é'), 2);
  assert.equal(P.byteLength('€'), 3);
  assert.equal(P.byteLength('😀'), 4);
  assert.equal(P.byteLength('a€😀'), 8);
});

// ---- reading and writing

test('text is kept and read back at once, here and in local storage; a name or text that cannot be kept changes nothing', () => {
  const r = rig();
  assert.equal(r.prefs.get(DRAFT), null);
  assert.equal(r.prefs.set(DRAFT, 'half a sentence'), true);
  assert.equal(r.prefs.get(DRAFT), 'half a sentence');
  assert.equal(r.local.data.get(DRAFT), 'half a sentence');
  assert.equal(r.prefs.set(DRAFT, ''), true, 'empty text is a value, not a forgotten name');
  assert.equal(r.prefs.get(DRAFT), '');
  assert.equal(r.prefs.set('draft', 'x'), false);
  assert.equal(r.prefs.set(SLIDER, 5), false);
  assert.equal(r.prefs.set(SLIDER, null), false);
  assert.equal(r.prefs.get(SLIDER), null);
  assert.equal(r.prefs.get('draft'), null);
  assert.equal(r.prefs.get(undefined), null);
  assert.equal(r.local.data.has(SLIDER), false);
  assert.deepEqual(r.prefs.waiting(), [DRAFT]);
});

test('one choice can be up to 1,000,000 bytes, counted as the engine counts them', () => {
  const r = rig();
  assert.equal(r.prefs.set('aether.big', 'é'.repeat(MAX / 2)), true);
  assert.equal(r.prefs.set('aether.big', 'é'.repeat(MAX / 2 + 1)), false);
  assert.equal(r.prefs.get('aether.big').length, MAX / 2, 'the text that was too big changed nothing');
  assert.equal(r.prefs.set('aether.huge', 'a'.repeat(MAX + 1)), false);
  assert.equal(r.prefs.get('aether.huge'), null);
});

test('text saved in an earlier visit to this page is read from local storage', () => {
  const r = rig({ local: { [SLIDER]: '45', [DRAFT]: '{"c1":"hello"}' } });
  assert.equal(r.prefs.get(SLIDER), '45');
  assert.equal(r.prefs.get(DRAFT), '{"c1":"hello"}');
  assert.deepEqual(r.prefs.waiting(), []);
});

test('remove forgets a name here and in local storage, and forgetting what was never kept changes nothing', async () => {
  const r = await started({ local: { [SLIDER]: '45' }, engine: { [SLIDER]: '45' } });
  assert.equal(r.prefs.remove(SLIDER), true);
  assert.equal(r.prefs.get(SLIDER), null);
  assert.equal(r.local.data.has(SLIDER), false);
  assert.deepEqual(r.prefs.waiting(), [SLIDER]);
  assert.equal(r.prefs.remove('aether.never'), true);
  assert.deepEqual(r.prefs.waiting(), [SLIDER]);
  assert.equal(r.prefs.remove('nope'), false);
  await r.clock.advance(400);
  assert.deepEqual(r.engine.saves.map((s) => s.changes), [{ [SLIDER]: null }]);
  assert.equal(SLIDER in r.engine.table, false);
});

test('a change that is the same as the text kept is not a change, and nothing is sent for it', async () => {
  const r = await started({ local: { [SLIDER]: '45' }, engine: { [SLIDER]: '45' } });
  assert.equal(r.prefs.set(SLIDER, '45'), true);
  assert.deepEqual(r.prefs.waiting(), []);
  await r.clock.advance(5000);
  assert.equal(r.engine.saves.length, 0);
});

// ---- sending

test('nothing is sent before the engine\'s copy is loaded; then everything that waits goes in one send', async () => {
  const r = rig();
  r.prefs.set(SLIDER, '30');
  r.prefs.set(DRAFT, '{"c1":"hi"}');
  await r.clock.advance(10000);
  assert.equal(r.engine.saves.length, 0, 'held until the engine has answered');
  assert.equal(r.prefs.isReady(), false);
  assert.equal(await r.prefs.hydrate(), true);
  assert.equal(r.prefs.isReady(), true);
  await r.clock.advance(0);
  assert.equal(r.engine.saves.length, 1);
  assert.deepEqual(r.engine.saves[0].changes, { [SLIDER]: '30', [DRAFT]: '{"c1":"hi"}' });
  assert.deepEqual(r.engine.table, { [SLIDER]: '30', [DRAFT]: '{"c1":"hi"}' });
  assert.deepEqual(r.prefs.waiting(), []);
  assert.equal(r.local.data.has(P.JOURNAL), false, 'nothing waits, so nothing is written down');
});

test('a change is sent 400 ms after the last change, and changes close together go in one send', async () => {
  const r = await started();
  r.prefs.set(SLIDER, '1');
  await r.clock.advance(399);
  assert.equal(r.engine.saves.length, 0);
  r.prefs.set(DRAFT, 'a'); // another change: the wait starts again
  await r.clock.advance(399);
  assert.equal(r.engine.saves.length, 0);
  await r.clock.advance(1);
  assert.equal(r.engine.saves.length, 1);
  assert.deepEqual(r.engine.saves[0].changes, { [SLIDER]: '1', [DRAFT]: 'a' });
  assert.equal(r.engine.saves[0].keepalive, false, 'an ordinary send is not a closing send');
  assert.equal(r.clock.waiting(), 0, 'no timer is left running');
});

test('typing that never pauses is still sent every two seconds or so', async () => {
  const r = await started();
  const start = r.clock.now();
  for (let i = 0; i < 20; i++) {
    r.prefs.set(DRAFT, 'word ' + i);
    await r.clock.advance(300);
  }
  await r.clock.advance(400);
  const times = r.engine.saves.map((s) => s.at - start);
  assert.deepEqual(times, [2000, 4100, 6100]);
  assert.equal(r.engine.table[DRAFT], 'word 19');
});

test('what is sent is the text as it is at that moment', async () => {
  const r = await started();
  r.prefs.set(DRAFT, 'first');
  await r.clock.advance(200);
  r.prefs.set(DRAFT, 'second');
  r.prefs.set(SLIDER, '9');
  r.prefs.set(SLIDER, '10');
  await r.clock.advance(400);
  assert.deepEqual(r.engine.saves.map((s) => s.changes), [{ [DRAFT]: 'second', [SLIDER]: '10' }]);
});

test('a change made while a send is on its way is kept for the next send, not lost', async () => {
  const r = await started();
  r.engine.holding = true;
  r.prefs.set(DRAFT, 'one');
  await r.clock.advance(400);
  assert.equal(r.engine.saves.length, 1);
  r.prefs.set(DRAFT, 'two');
  r.engine.holding = false;
  r.engine.release();
  await settle();
  assert.equal(r.engine.table[DRAFT], 'one');
  assert.deepEqual(r.prefs.waiting(), [DRAFT], 'the engine confirmed "one", and "two" still waits');
  await r.clock.advance(400);
  assert.equal(r.engine.table[DRAFT], 'two');
  assert.deepEqual(r.prefs.waiting(), []);
  assert.equal(r.engine.saves.length, 2);
});

test('a name that was changed back while the send was on its way is confirmed for the text it holds now', async () => {
  const r = await started({ engine: { [DRAFT]: 'a' }, local: { [DRAFT]: 'a' } });
  r.engine.holding = true;
  r.prefs.set(DRAFT, 'b');
  await r.clock.advance(400);
  r.prefs.set(DRAFT, 'a');
  r.engine.holding = false;
  r.engine.release();
  await settle();
  assert.equal(r.engine.table[DRAFT], 'b');
  await r.clock.advance(400);
  assert.equal(r.engine.table[DRAFT], 'a', 'the newest text wins');
  assert.deepEqual(r.prefs.waiting(), []);
});

// ---- when the engine does not answer

test('a send that fails is tried again after 2, 5 and 15 seconds, and then every 30; the person is told once', async () => {
  const r = await started();
  r.engine.saveMode = 'down';
  r.prefs.set(DRAFT, 'keep me');
  const attempts = () => r.engine.saves.length;
  await r.clock.advance(400);
  assert.equal(attempts(), 1);
  await r.clock.advance(1999);
  assert.equal(attempts(), 1);
  await r.clock.advance(1);
  assert.equal(attempts(), 2);
  await r.clock.advance(4999);
  assert.equal(attempts(), 2);
  assert.equal(r.told.length, 0, 'not yet');
  await r.clock.advance(1);
  assert.equal(attempts(), 3);
  assert.equal(r.told.length, 1, 'after three failures in a row');
  assert.match(r.told[0], /could not save your settings/);
  await r.clock.advance(14999);
  assert.equal(attempts(), 3);
  await r.clock.advance(1);
  assert.equal(attempts(), 4);
  await r.clock.advance(29999);
  assert.equal(attempts(), 4);
  await r.clock.advance(1);
  assert.equal(attempts(), 5);
  await r.clock.advance(30000);
  assert.equal(attempts(), 6);
  assert.equal(r.told.length, 1, 'told once, not at every try');
  assert.equal(r.prefs.get(DRAFT), 'keep me', 'the page still holds the text');
  assert.deepEqual(r.prefs.waiting(), [DRAFT]);
  // the engine comes back
  r.engine.saveMode = 'ok';
  await r.clock.advance(30000);
  assert.equal(r.engine.table[DRAFT], 'keep me');
  assert.deepEqual(r.prefs.waiting(), []);
  // and a later failure is told again, from the beginning
  r.engine.saveMode = 'down';
  r.prefs.set(DRAFT, 'next');
  await r.clock.advance(400);
  await r.clock.advance(2000);
  await r.clock.advance(5000);
  assert.equal(r.told.length, 2);
});

test('a new change does not hurry a try that is waiting', async () => {
  const r = await started();
  r.engine.saveMode = 'down';
  r.prefs.set(DRAFT, 'one');
  await r.clock.advance(400);
  assert.equal(r.engine.saves.length, 1);
  await r.clock.advance(100);
  r.prefs.set(SLIDER, '3');
  await r.clock.advance(1899);
  assert.equal(r.engine.saves.length, 1, 'the wait of 2 seconds still holds');
  await r.clock.advance(1);
  assert.equal(r.engine.saves.length, 2);
  assert.deepEqual(r.engine.saves[1].changes, { [DRAFT]: 'one', [SLIDER]: '3' }, 'and the new change went with it');
});

test('a send that never gets an answer is given up after 10 seconds and tried again', async () => {
  const r = await started();
  r.engine.holding = true;
  r.prefs.set(DRAFT, 'stuck');
  await r.clock.advance(400);
  assert.equal(r.engine.saves.length, 1);
  await r.clock.advance(9999);
  assert.equal(r.engine.saves.length, 1);
  r.engine.holding = false;
  await r.clock.advance(1); // 10 seconds: given up
  assert.deepEqual(r.prefs.waiting(), [DRAFT]);
  await r.clock.advance(2000);
  assert.equal(r.engine.saves.length, 2, 'tried again');
  assert.equal(r.engine.table[DRAFT], 'stuck');
  assert.deepEqual(r.prefs.waiting(), []);
});

// ---- when the engine refuses

test('a refusal is not sent again, is told once for the name, and does not stop later changes', async () => {
  const r = await started();
  r.engine.refuse[DRAFT] = 'That choice is too big to keep.';
  r.prefs.set(DRAFT, 'first');
  await r.clock.advance(400);
  assert.equal(r.engine.saves.length, 1);
  assert.deepEqual(r.prefs.waiting(), [], 'refused for good: sending it again would be refused again');
  assert.deepEqual(r.told, ['That choice is too big to keep.']);
  assert.equal(r.prefs.get(DRAFT), 'first', 'the page still holds it for this visit');
  await r.clock.advance(60000);
  assert.equal(r.engine.saves.length, 1, 'no try again');
  r.prefs.set(DRAFT, 'second'); // new text is a new change: it is sent, and refused, but not told again
  await r.clock.advance(400);
  assert.equal(r.engine.saves.length, 2);
  assert.equal(r.told.length, 1);
  r.prefs.set(SLIDER, '7');
  await r.clock.advance(400);
  assert.equal(r.engine.table[SLIDER], '7');
});

test('a refusal without words is told in the page\'s own words', async () => {
  const r = await started();
  r.engine.refuse[DRAFT] = '  ';
  r.prefs.set(DRAFT, 'x');
  await r.clock.advance(400);
  assert.equal(r.told.length, 1);
  assert.match(r.told[0], /could not keep your latest settings/);
});

test('one name that the engine refuses does not hold back the others in the same send', async () => {
  const r = await started();
  r.engine.refuse['aether.b'] = 'A choice is kept as text.';
  r.prefs.set('aether.a', 'A');
  r.prefs.set('aether.b', 'B');
  r.prefs.set('aether.c', 'C');
  await r.clock.advance(400);
  assert.deepEqual(r.engine.saves.map((s) => Object.keys(s.changes)), [
    ['aether.a', 'aether.b', 'aether.c'],
    ['aether.a'],
    ['aether.b'],
    ['aether.c'],
  ]);
  assert.deepEqual(r.engine.table, { 'aether.a': 'A', 'aether.c': 'C' });
  assert.deepEqual(r.prefs.waiting(), []);
  assert.deepEqual(r.told, ['A choice is kept as text.']);
});

test('when the engine stops answering in the middle of one-by-one sends, the names not yet answered still wait', async () => {
  const r = await started();
  r.engine.refuse['aether.a'] = 'No.';
  r.prefs.set('aether.a', 'A');
  r.prefs.set('aether.b', 'B');
  r.prefs.set('aether.c', 'C');
  const original = r.engine.remote.save;
  let calls = 0;
  r.engine.remote.save = (changes, options) => {
    calls += 1;
    if (calls === 3) return Promise.reject(new Error('Cannot reach Aether on this PC.')); // the send for b
    return original(changes, options);
  };
  await r.clock.advance(400);
  // the whole send was refused, a was refused alone, and b could not be reached
  assert.deepEqual(r.prefs.waiting(), ['aether.b', 'aether.c']);
  assert.equal('aether.a' in r.engine.table, false);
  await r.clock.advance(2000);
  assert.deepEqual(r.engine.table, { 'aether.b': 'B', 'aether.c': 'C' });
  assert.deepEqual(r.prefs.waiting(), []);
});

// ---- the journal

test('names that wait are written down in this page\'s storage, and a page that reloads keeps them over the engine\'s text', async () => {
  const r = rig({ engine: { [DRAFT]: 'older words' } });
  r.prefs.set(DRAFT, 'newer words');
  assert.deepEqual(JSON.parse(r.local.data.get(P.JOURNAL)), [DRAFT]);
  // the page reloads before the change was sent: a new store on the same storage, talking to the same engine
  const again = P.create({ local: r.local.api, remote: r.engine.remote, timers: r.clock, now: r.clock.now });
  assert.deepEqual(again.waiting(), [DRAFT]);
  assert.equal(await again.hydrate(), true);
  assert.equal(again.get(DRAFT), 'newer words', 'the engine\'s older text did not replace it');
  await r.clock.advance(0);
  assert.equal(r.engine.table[DRAFT], 'newer words');
  assert.equal(r.local.data.has(P.JOURNAL), false, 'confirmed, so the note is gone');
});

test('a forgotten name that was not confirmed is still forgotten after a reload', async () => {
  const r = rig({ local: { [DRAFT]: 'x' }, engine: { [DRAFT]: 'x' } });
  r.prefs.remove(DRAFT);
  const again = P.create({ local: r.local.api, remote: r.engine.remote, timers: r.clock, now: r.clock.now });
  assert.equal(await again.hydrate(), true);
  assert.equal(again.get(DRAFT), null);
  await r.clock.advance(0);
  assert.equal(DRAFT in r.engine.table, false);
});

test('a damaged note of names that wait is ignored, and only valid names count', () => {
  const texts = ['not json', '', '{"a":1}', '"aether.a"', 'null', '5'];
  for (const text of texts) {
    assert.deepEqual(rig({ local: { [P.JOURNAL]: text } }).prefs.waiting(), [], text);
  }
  const mixed = rig({ local: { [P.JOURNAL]: JSON.stringify(['Bad', 'aether.ok', 5, null, P.JOURNAL, 'aether.also']) } });
  assert.deepEqual(mixed.prefs.waiting(), ['aether.ok', 'aether.also']);
  const many = Array.from({ length: 40 }, (_, i) => 'aether.n' + i);
  assert.equal(rig({ local: { [P.JOURNAL]: JSON.stringify(many) } }).prefs.waiting().length, P.MAX_PREFS);
});

// ---- loading the engine's copy

test('the engine\'s text replaces this page\'s for names that do not wait', async () => {
  const r = rig({ local: { [SLIDER]: 'stale', [DRAFT]: 'same' }, engine: { [SLIDER]: 'fresh', [DRAFT]: 'same', [SOUND]: '{"muted":true}' } });
  assert.equal(await r.prefs.hydrate(), true);
  assert.equal(r.prefs.get(SLIDER), 'fresh');
  assert.equal(r.local.data.get(SLIDER), 'fresh', 'local storage is the copy for this visit, so it follows');
  assert.equal(r.prefs.get(DRAFT), 'same');
  assert.equal(r.prefs.get(SOUND), '{"muted":true}');
  assert.equal(r.local.data.get(SOUND), '{"muted":true}');
  await r.clock.advance(5000);
  assert.equal(r.engine.saves.length, 0, 'nothing to send');
});

test('names that are not valid, or not text, in the engine\'s answer are ignored, and the note of waiting names is safe', async () => {
  const r = rig({
    engine: { 'Bad Name': 'x', 'aether.n': 5, 'aether.o': null, [P.JOURNAL]: '["aether.evil"]', 'aether.ok': 'fine', 'aether.empty': '' },
  });
  assert.equal(await r.prefs.hydrate(), true);
  assert.equal(r.prefs.get('aether.ok'), 'fine');
  assert.equal(r.prefs.get('aether.empty'), '', 'empty text is a value');
  assert.equal(r.prefs.get('aether.n'), null);
  assert.equal(r.prefs.get('aether.o'), null);
  assert.equal(r.local.data.has('Bad Name'), false);
  assert.equal(r.local.data.has(P.JOURNAL), false);
  assert.deepEqual(r.prefs.waiting(), []);
});

test('a name that the page has and the engine lacks is sent up; one that the engine has is not', async () => {
  const known = [SLIDER, DRAFT, SOUND, 'aether.never'];
  const r = rig({ known, local: { [SLIDER]: '30', [DRAFT]: 'mine', [SOUND]: 'local sound' }, engine: { [DRAFT]: 'theirs' } });
  assert.equal(await r.prefs.hydrate(), true);
  await r.clock.advance(0);
  assert.deepEqual(r.engine.saves.map((s) => s.changes), [{ [SLIDER]: '30', [SOUND]: 'local sound' }]);
  assert.equal(r.prefs.get(DRAFT), 'theirs');
  assert.deepEqual(r.engine.table, { [DRAFT]: 'theirs', [SLIDER]: '30', [SOUND]: 'local sound' });
});

test('the engine\'s copy is loaded once, and callers at the same time share one load', async () => {
  const r = rig({ engine: { [SLIDER]: '5' } });
  const both = await Promise.all([r.prefs.hydrate(), r.prefs.hydrate()]);
  assert.deepEqual(both, [true, true]);
  assert.equal(await r.prefs.hydrate(), true);
  assert.equal(r.engine.loads, 1);
});

test('an engine that does not answer leaves the page working from its own storage, and the load is tried again', async () => {
  const r = rig({ local: { [SLIDER]: '20' }, engine: { [SLIDER]: '99' } });
  r.engine.loadMode = 'down';
  assert.equal(await r.prefs.hydrate(), false);
  assert.equal(r.prefs.isReady(), false);
  assert.equal(r.prefs.get(SLIDER), '20', 'what the page had is still there');
  r.prefs.set(DRAFT, 'typed');
  await r.clock.advance(1999);
  assert.equal(r.engine.loads, 1);
  await r.clock.advance(1);
  assert.equal(r.engine.loads, 2, 'tried again after 2 seconds');
  assert.equal(r.told.length, 0);
  await r.clock.advance(5000);
  assert.equal(r.engine.loads, 3);
  assert.equal(r.told.length, 1, 'told after three tries');
  assert.match(r.told[0], /could not read your saved settings/);
  assert.equal(r.engine.saves.length, 0, 'nothing is sent while the engine\'s copy is not known');
  r.engine.loadMode = 'ok';
  await r.clock.advance(15000);
  assert.equal(r.engine.loads, 4);
  assert.equal(r.prefs.isReady(), true);
  assert.equal(r.prefs.get(SLIDER), '99', 'the engine\'s text replaced the old copy');
  assert.equal(r.prefs.get(DRAFT), 'typed', 'text typed in the meantime was kept, and goes up');
  await r.clock.advance(0);
  assert.equal(r.engine.table[DRAFT], 'typed');
  assert.equal(r.told.length, 1);
});

test('an engine that waits for ever is given up on after 4 seconds', async () => {
  const r = rig({ local: { [SLIDER]: '20' } });
  r.engine.loadMode = 'hang';
  let answer = 'no answer yet';
  r.prefs.hydrate().then((value) => {
    answer = value;
  });
  await r.clock.advance(3999);
  assert.equal(r.prefs.isReady(), false);
  assert.equal(answer, 'no answer yet', 'still waiting a moment before 4 seconds');
  await r.clock.advance(1);
  assert.equal(answer, false, 'given up at 4 seconds');
  assert.equal(r.prefs.get(SLIDER), '20');
});

test('an answer that is not a table counts as no answer', async () => {
  for (const junk of [null, [], 'text', 5, true]) {
    const r = rig({ local: { [SLIDER]: '20' } });
    r.engine.loadMode = 'junk';
    r.engine.junk = junk;
    assert.equal(await r.prefs.hydrate(), false, JSON.stringify(junk));
    assert.equal(r.prefs.get(SLIDER), '20');
    assert.equal(r.prefs.isReady(), false);
  }
});

// ---- closing

test('flush sends what waits at once, asks the browser to keep the request going, and stops the timer', async () => {
  const r = await started();
  r.prefs.set(DRAFT, 'last words');
  await r.prefs.flush();
  assert.equal(r.engine.saves.length, 1);
  assert.equal(r.engine.saves[0].keepalive, true);
  assert.equal(r.engine.table[DRAFT], 'last words');
  await r.clock.advance(10000);
  assert.equal(r.engine.saves.length, 1, 'the timer was stopped, and nothing is left to send');
  await r.prefs.flush();
  assert.equal(r.engine.saves.length, 1, 'with nothing waiting, flush sends nothing');
});

test('a send while closing that is too big for the browser\'s limit is not marked to be kept going', async () => {
  const r = await started();
  r.prefs.set(DRAFT, 'x'.repeat(P.CLOSING_BYTES));
  await r.prefs.flush();
  assert.equal(r.engine.saves[0].keepalive, false);
  r.prefs.set(DRAFT, 'x'.repeat(P.CLOSING_BYTES - 100));
  await r.prefs.flush();
  assert.equal(r.engine.saves[1].keepalive, true, 'just under the limit');
  // the request is measured as it goes over the wire: every quote in the text is written out with a backslash
  r.prefs.set(DRAFT, '"'.repeat(P.CLOSING_BYTES / 2 + 100));
  await r.prefs.flush();
  assert.equal(r.engine.saves[2].keepalive, false, 'half the size in text, but over the limit once written out');
  // names count too
  r.prefs.set(DRAFT, 'x');
  await r.prefs.flush();
  assert.equal(r.engine.saves[3].keepalive, true);
});

test('flush before the engine\'s copy is loaded sends nothing, and the text is kept for the next visit to this page', async () => {
  const r = rig();
  r.prefs.set(DRAFT, 'x');
  await r.prefs.flush();
  assert.equal(r.engine.saves.length, 0);
  assert.deepEqual(JSON.parse(r.local.data.get(P.JOURNAL)), [DRAFT]);
});

test('flush while a send is on its way is followed by a send of what is left', async () => {
  const r = await started();
  r.engine.holding = true;
  r.prefs.set(DRAFT, 'one');
  await r.clock.advance(400);
  r.prefs.set(DRAFT, 'two');
  await r.prefs.flush();
  assert.equal(r.engine.saves.length, 1, 'the send on its way is not doubled');
  r.engine.holding = false;
  r.engine.release();
  await settle();
  assert.equal(r.engine.saves.length, 2);
  assert.deepEqual(r.engine.saves[1].changes, { [DRAFT]: 'two' });
  assert.equal(r.engine.saves[1].keepalive, true);
  assert.equal(r.engine.table[DRAFT], 'two');
  assert.deepEqual(r.prefs.waiting(), []);
});

test('flush after a failed try tries again at once, without waiting out the pause', async () => {
  const r = await started();
  r.engine.saveMode = 'down';
  r.prefs.set(DRAFT, 'x');
  await r.clock.advance(400);
  assert.equal(r.engine.saves.length, 1);
  r.engine.saveMode = 'ok';
  await r.prefs.flush();
  assert.equal(r.engine.saves.length, 2);
  assert.equal(r.engine.table[DRAFT], 'x');
});

// ---- settings that another part of the page writes itself

test('touch takes the text that another writer left in local storage and sends it', async () => {
  const r = await started({ known: [SOUND] });
  r.local.data.set(SOUND, '{"muted":true,"volume":0.2}');
  assert.equal(r.prefs.touch(SOUND), true);
  assert.equal(r.prefs.get(SOUND), '{"muted":true,"volume":0.2}');
  await r.clock.advance(400);
  assert.deepEqual(r.engine.saves.map((s) => s.changes), [{ [SOUND]: '{"muted":true,"volume":0.2}' }]);
  // and again, after the text was read before
  r.local.data.set(SOUND, '{"muted":false,"volume":0.9}');
  r.prefs.touch(SOUND);
  await r.clock.advance(400);
  assert.equal(r.engine.table[SOUND], '{"muted":false,"volume":0.9}');
  // the other writer forgot it
  r.local.data.delete(SOUND);
  r.prefs.touch(SOUND);
  await r.clock.advance(400);
  assert.equal(SOUND in r.engine.table, false);
  assert.equal(r.prefs.touch('nope'), false);
});

// ---- trouble in the page itself

test('a storage that the browser blocks never breaks the page: text is held in memory and still sent', async () => {
  const r = rig({ blocked: true });
  assert.equal(r.prefs.get(SLIDER), null);
  assert.equal(r.prefs.set(SLIDER, '12'), true);
  assert.equal(r.prefs.get(SLIDER), '12');
  assert.equal(await r.prefs.hydrate(), true);
  r.prefs.set(DRAFT, 'typed');
  r.prefs.remove(SLIDER);
  await r.clock.advance(400);
  assert.equal(r.engine.table[DRAFT], 'typed');
  assert.equal(SLIDER in r.engine.table, false);
  assert.deepEqual(r.prefs.waiting(), []);
});

test('a handler that throws when told of a problem does not stop the sending', async () => {
  const r = await started({
    onProblem: () => {
      throw new Error('boom');
    },
  });
  r.engine.saveMode = 'down';
  r.prefs.set(DRAFT, 'x');
  await r.clock.advance(400 + 2000 + 5000);
  assert.equal(r.engine.saves.length, 3);
  r.engine.saveMode = 'ok';
  await r.clock.advance(15000);
  assert.equal(r.engine.table[DRAFT], 'x');
});

test('a page made without anything to talk to still reads and writes, and sends nothing', async () => {
  const prefs = P.create({});
  assert.equal(prefs.set(SLIDER, '3'), true);
  assert.equal(prefs.get(SLIDER), '3');
  assert.equal(prefs.remove(SLIDER), true);
  assert.equal(prefs.touch(SOUND), true);
  assert.equal(prefs.isReady(), false);
});
