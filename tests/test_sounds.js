// Tests for web/sounds.js: the sound effects, the volume and mute, and the saved settings. Plain Node, no browser:
// localStorage and the audio context are fakes, and every test loads a fresh copy of the module.
// Run from the project folder:  node tests/test_sounds.js
'use strict';

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const FILE = path.join(__dirname, '..', 'web', 'sounds.js');
const NAMES = ['click', 'send', 'receive', 'tool', 'work', 'done', 'problem', 'reminder', 'intro', 'toggle', 'tab',
    'notice'];
const GLOBALS = ['localStorage', 'AudioContext', 'webkitAudioContext'];

afterEach(() => {
    for (const key of GLOBALS) {
        delete globalThis[key];
    }
});

// Loads a fresh copy of web/sounds.js that sees the given localStorage (undefined for none).
function load(storage) {
    if (storage === undefined) {
        delete globalThis.localStorage;
    } else {
        Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
    }
    delete require.cache[require.resolve(FILE)];
    return require(FILE);
}

// A stand-in for localStorage. A missing key reads as null, as it does in the browser.
function fakeStorage(entries = {}) {
    const data = new Map(Object.entries(entries));
    return {
        data,
        getItem: (key) => (data.has(key) ? data.get(key) : null),
        setItem: (key, value) => {
            data.set(key, String(value));
        },
    };
}

// The browser refuses some values, and the fakes say so in "problems": a time or a level that is not a number, and an
// exponential ramp to zero or below, which the browser rejects with an error.
class FakeParam {
    constructor(ctx, value) {
        this.ctx = ctx;
        this.value = value;
    }

    check(value, when) {
        if (!Number.isFinite(value) || !Number.isFinite(when)) {
            this.ctx.problems.push(value + ' at ' + when);
        }
    }

    setValueAtTime(value, when) {
        this.check(value, when);
        this.value = value;
        return this;
    }

    exponentialRampToValueAtTime(value, when) {
        this.check(value, when);
        if (!(value > 0)) {
            this.ctx.problems.push('exponential ramp to ' + value);
            throw new RangeError('an exponential ramp needs a value above zero');
        }
        return this;
    }
}

class FakeNode {
    constructor(ctx) {
        this.ctx = ctx;
        this.outputs = [];
    }

    connect(target) {
        this.outputs.push(target);
        return target;
    }
}

class FakeOscillator extends FakeNode {
    constructor(ctx) {
        super(ctx);
        this.type = 'sine';
        this.frequency = new FakeParam(ctx, 440);
        this.started = [];
        this.stopped = [];
    }

    start(when) {
        if (!Number.isFinite(when)) {
            this.ctx.problems.push('start at ' + when);
        }
        this.started.push(when);
    }

    stop(when) {
        if (!Number.isFinite(when)) {
            this.ctx.problems.push('stop at ' + when);
        }
        this.stopped.push(when);
    }
}

class FakeGain extends FakeNode {
    constructor(ctx) {
        super(ctx);
        this.gain = new FakeParam(ctx, 1);
    }
}

class FakeFilter extends FakeNode {
    constructor(ctx) {
        super(ctx);
        this.type = 'lowpass';
        this.frequency = new FakeParam(ctx, 350);
        this.Q = new FakeParam(ctx, 1);
    }
}

// A stand-in for the browser's AudioContext. It keeps every node it makes, so that a test can count them.
class FakeAudioContext {
    constructor() {
        this.state = 'running';
        this.currentTime = 0;
        this.destination = {};
        this.oscillators = [];
        this.gains = [];
        this.problems = [];
        this.resumes = 0;
    }

    createOscillator() {
        const osc = new FakeOscillator(this);
        this.oscillators.push(osc);
        return osc;
    }

    createGain() {
        const gain = new FakeGain(this);
        this.gains.push(gain);
        return gain;
    }

    createBiquadFilter() {
        return new FakeFilter(this);
    }

    resume() {
        this.resumes++;
        this.state = 'running';
        return Promise.resolve();
    }
}

// A context that cannot make an oscillator, as on a machine whose audio has failed.
class BrokenAudioContext extends FakeAudioContext {
    createOscillator() {
        throw new Error('no oscillators here');
    }
}

// The number of oscillators started so far, over every oscillator the context made.
const started = (ctx) => ctx.oscillators.reduce((sum, osc) => sum + osc.started.length, 0);

test('volume is held between 0 and 1, and a value that is not a number means one half', () => {
    const store = fakeStorage();
    const S = load(store);
    assert.equal(S.volume(), 0.5, 'nothing saved: the default');
    S.setVolume(1.7);
    assert.equal(S.volume(), 1);
    S.setVolume(-2);
    assert.equal(S.volume(), 0);
    S.setVolume(NaN);
    assert.equal(S.volume(), 0.5);
    S.setVolume(Infinity);
    assert.equal(S.volume(), 1);
    S.setVolume(-Infinity);
    assert.equal(S.volume(), 0);
    S.setVolume(0.25);
    assert.equal(S.volume(), 0.25);
    S.setVolume('0.75');
    assert.equal(S.volume(), 0.75, 'numeric text counts as a number');
    for (const junk of [undefined, null, '', '   ', 'loud', true, {}, []]) {
        S.setVolume(junk);
        assert.equal(S.volume(), 0.5, String(junk));
    }
    assert.equal(JSON.parse(store.data.get('aether.sound')).volume, 0.5);
});

test('mute and volume are saved under aether.sound and read back by a fresh load, as after a reload', () => {
    const store = fakeStorage();
    const first = load(store);
    assert.equal(first.muted(), false);
    assert.equal(first.volume(), 0.5);
    first.setMuted(true);
    first.setVolume(0.3);
    assert.deepEqual(JSON.parse(store.data.get('aether.sound')), { muted: true, volume: 0.3 });
    const reloaded = load(store);
    assert.equal(reloaded.muted(), true);
    assert.equal(reloaded.volume(), 0.3);
    reloaded.setMuted(false);
    assert.equal(load(store).muted(), false);
});

test('reload() reads the saved settings again, so settings put back after the page loaded are heard', () => {
    const store = fakeStorage();
    const S = load(store);
    assert.equal(S.muted(), false);
    assert.equal(S.volume(), 0.5);
    store.setItem('aether.sound', JSON.stringify({ muted: true, volume: 0.25 }));
    assert.equal(S.muted(), false, 'nothing changes until reload() is called');
    S.reload();
    assert.equal(S.muted(), true);
    assert.equal(S.volume(), 0.25);
    // broken or missing text goes back to the defaults, as at a first load
    store.setItem('aether.sound', 'not json');
    S.reload();
    assert.equal(S.muted(), false);
    assert.equal(S.volume(), 0.5);
    store.data.delete('aether.sound');
    S.setMuted(true);
    store.data.delete('aether.sound');
    S.reload();
    assert.equal(S.muted(), false, 'a setting forgotten from storage is read as the default');
    // storage the browser blocks leaves the settings of this page as they are, and never throws
    const blocked = load({
        getItem() {
            throw new Error('blocked');
        },
        setItem() {},
    });
    blocked.setVolume(0.2);
    assert.doesNotThrow(() => blocked.reload());
    assert.equal(blocked.volume(), 0.5, 'a blocked store reads as the defaults');
});

test('settings that are missing, broken or of the wrong type are read as the defaults', () => {
    const texts = ['not json', '', 'null', '[1, 2]', '"loud"', '{"muted": "yes", "volume": "loud"}'];
    for (const text of texts) {
        const S = load(fakeStorage({ 'aether.sound': text }));
        assert.equal(S.muted(), false, text);
        assert.equal(S.volume(), 0.5, text);
    }
    assert.equal(load(fakeStorage({ 'aether.sound': '{"volume": 7}' })).volume(), 1);
    const loud = load(fakeStorage({ 'aether.sound': '{"muted": true, "volume": -1}' }));
    assert.equal(loud.muted(), true);
    assert.equal(loud.volume(), 0);
});

test('storage the browser blocks, or does not have, is treated as empty and never throws', () => {
    const blocked = {
        getItem() {
            throw new Error('blocked');
        },
        setItem() {
            throw new Error('blocked');
        },
    };
    const S = load(blocked);
    assert.equal(S.muted(), false);
    assert.equal(S.volume(), 0.5);
    assert.doesNotThrow(() => {
        S.setMuted(true);
        S.setVolume(0.2);
    });
    assert.equal(S.muted(), true, 'the setting holds for this page');
    assert.equal(S.volume(), 0.2);

    const none = load(undefined);
    assert.equal(none.muted(), false);
    assert.doesNotThrow(() => none.setVolume(0.9));

    // reading the storage property itself throws, as it does when the browser blocks cookies
    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get() {
            throw new Error('SecurityError');
        },
    });
    delete require.cache[require.resolve(FILE)];
    const guarded = require(FILE);
    assert.equal(guarded.volume(), 0.5);
    assert.doesNotThrow(() => guarded.setMuted(true));
});

test('play does not throw when there is no audio support, or when audio fails', () => {
    const S = load(fakeStorage());
    const playAll = () => {
        for (const name of NAMES) {
            S.play(name);
        }
    };
    assert.doesNotThrow(playAll, 'no AudioContext at all, as in Node');
    S._setContext(() => null);
    assert.doesNotThrow(playAll, 'the factory gives nothing');
    S._setContext(() => {
        throw new Error('audio is blocked');
    });
    assert.doesNotThrow(playAll, 'the factory throws');
    S._setContext(() => ({ destination: {} }));
    assert.doesNotThrow(playAll, 'a context with none of the parts a sound needs');
    S._setContext(() => new BrokenAudioContext());
    assert.doesNotThrow(playAll, 'a context whose oscillators fail');
    S._setContext(null);
    assert.doesNotThrow(playAll, 'back to the browser, which has none here');
});

test('the audio context is made by the first sound, once, and not when the page loads', () => {
    let made = 0;
    const S = load(fakeStorage());
    S._setContext(() => {
        made++;
        return new FakeAudioContext();
    });
    assert.equal(made, 0);
    S.play('click');
    S.play('tab');
    S.play('notice');
    assert.equal(made, 1);
});

test('a name that is not one of the twelve sounds does nothing at all', () => {
    let made = 0;
    const S = load(fakeStorage());
    S._setContext(() => {
        made++;
        return new FakeAudioContext();
    });
    const junk = ['nope', 'Send', ' send', 'SEND', '', 'constructor', '__proto__', 'toString', 'hasOwnProperty',
        undefined, null, 7, {}, ['send']];
    for (const name of junk) {
        assert.doesNotThrow(() => S.play(name), String(name));
    }
    assert.equal(made, 0, 'no audio context was made for a name that is not a sound');
});

test('each of the twelve sounds starts oscillators, stops every one of them, and draws no complaint', () => {
    const S = load(fakeStorage());
    for (const name of NAMES) {
        const ctx = new FakeAudioContext();
        S._setContext(() => ctx);
        S.play(name);
        assert.ok(ctx.oscillators.length > 0, name + ' starts no oscillator');
        for (const osc of ctx.oscillators) {
            assert.equal(osc.started.length, 1, name + ': an oscillator is started more than once');
            assert.equal(osc.stopped.length, 1, name + ': an oscillator is never stopped');
            assert.ok(osc.stopped[0] > osc.started[0], name + ': an oscillator stops before it starts');
        }
        assert.deepEqual(ctx.problems, [], name);
    }
});

test('play("send") starts exactly two oscillators, and each play starts two more', () => {
    const S = load(fakeStorage());
    const ctx = new FakeAudioContext();
    S._setContext(() => ctx);
    S.play('send');
    assert.equal(ctx.oscillators.length, 2);
    assert.equal(started(ctx), 2);
    S.play('send');
    assert.equal(started(ctx), 4);
    assert.deepEqual(ctx.gains[0].outputs, [ctx.destination], 'the master level goes to the speakers');
});

test('the volume sets the output level; muted, or at zero, nothing is made or played', () => {
    const S = load(fakeStorage());
    let made = 0;
    const ctx = new FakeAudioContext();
    S._setContext(() => {
        made++;
        return ctx;
    });
    S.setVolume(0.2);
    S.play('click');
    assert.equal(ctx.gains[0].gain.value, 0.2, 'the master level follows the volume');
    S.setMuted(true);
    S.play('send');
    assert.equal(started(ctx), 1, 'muted: nothing new starts');
    S.setMuted(false);
    S.setVolume(0);
    S.play('send');
    assert.equal(started(ctx), 1, 'volume at zero: nothing new starts');
    assert.equal(made, 1);

    const quiet = load(fakeStorage({ 'aether.sound': '{"muted": true, "volume": 0.5}' }));
    let madeQuiet = 0;
    quiet._setContext(() => {
        madeQuiet++;
        return new FakeAudioContext();
    });
    quiet.play('send');
    assert.equal(madeQuiet, 0, 'muted from the start: no context is made');
});

test('a suspended context is resumed when a sound plays, and a resume that is refused is ignored', () => {
    const S = load(fakeStorage());
    const ctx = new FakeAudioContext();
    ctx.state = 'suspended';
    S._setContext(() => ctx);
    S.play('click');
    assert.equal(ctx.resumes, 1);
    assert.equal(ctx.state, 'running');

    const refused = new FakeAudioContext();
    refused.state = 'suspended';
    refused.resume = () => Promise.reject(new Error('needs a click first'));
    S._setContext(() => refused);
    assert.doesNotThrow(() => S.play('click'));
});

test('the browser\'s own AudioContext is used, with the old webkit name as the fallback', () => {
    let made = 0;
    globalThis.AudioContext = function () {
        made++;
        return new FakeAudioContext();
    };
    load(fakeStorage()).play('click');
    assert.equal(made, 1);

    delete globalThis.AudioContext;
    let old = 0;
    globalThis.webkitAudioContext = function () {
        old++;
        return new FakeAudioContext();
    };
    load(fakeStorage()).play('click');
    assert.equal(old, 1);
});
