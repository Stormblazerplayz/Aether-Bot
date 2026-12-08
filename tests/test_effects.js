// Tests for web/effects.js: the idle motion and the timing of every bot row on the rail, when a wave plays, and that a
// repeat pass over the rail writes nothing (so the observer cannot loop). The timing sums are checked with exact
// numbers. The page parts run against small fakes of the rail, a row, the observer and the reduced-motion setting, so
// no browser is needed.
// Run from the project folder:  node tests/test_effects.js
'use strict';

const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const E = require(path.join(__dirname, '..', 'web', 'effects.js'));

const realNow = Date.now;
const realTimeout = globalThis.setTimeout;
const PAGE_GLOBALS = ['document', 'MutationObserver', 'matchMedia'];
const MOTION = '(prefers-reduced-motion: reduce)';

let timers = []; // the timer callbacks the page asked for, run by hand

afterEach(() => {
    E.stop();
    for (const key of PAGE_GLOBALS) delete globalThis[key];
    globalThis.setTimeout = realTimeout;
    Date.now = realNow;
    timers = [];
});

// ---- the timing: pure sums, exact numbers

test('effectFor: the rows take bob, sway and breathe in turn down the rail', () => {
    assert.deepEqual(E.IDLE, ['bob', 'sway', 'breathe']);
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => E.effectFor(i)),
        ['bob', 'sway', 'breathe', 'bob', 'sway', 'breathe', 'bob', 'sway', 'breathe']);
});

test('effectFor: a bad place counts as the first row, and a text or fraction is read as a whole row', () => {
    for (const bad of [undefined, null, NaN, -1, -3.7, 'x', Infinity, -Infinity]) {
        assert.equal(E.effectFor(bad), 'bob', String(bad));
    }
    assert.equal(E.effectFor('4'), 'sway');
    assert.equal(E.effectFor(4.9), 'sway');
});

test('idlePeriodMs: each motion has its round time, plus 170 ms for each step down in the rail', () => {
    assert.equal(E.idlePeriodMs(0), 2600); // bob 2600 + 0
    assert.equal(E.idlePeriodMs(1), 3570); // sway 3400 + 170
    assert.equal(E.idlePeriodMs(2), 3340); // breathe 3000 + 340
    assert.equal(E.idlePeriodMs(3), 3110); // bob 2600 + 510
    assert.equal(E.idlePeriodMs(4), 3400); // sway 3400 + 0
    assert.equal(E.idlePeriodMs(5), 3170); // breathe 3000 + 170
    assert.equal(E.idlePeriodMs(6), 2940); // bob 2600 + 340
    assert.equal(E.idlePeriodMs(7), 3910); // sway 3400 + 510
    assert.equal(E.idlePeriodMs(8), 3000); // breathe 3000 + 0
    assert.equal(E.idlePeriodMs(-2), 2600); // a bad place is the first row
});

test('idlePeriodMs: rows with the same motion move at different speeds, within a run of twelve rows', () => {
    for (const motion of E.IDLE) {
        const periods = [];
        for (let i = 0; i < 12; i++) {
            if (E.effectFor(i) === motion) periods.push(E.idlePeriodMs(i));
        }
        assert.equal(new Set(periods).size, periods.length, motion + ' ' + periods.join(' '));
    }
});

test('blinkPeriodMs: a blink comes every 3900, 4430, 4960 or 5490 ms, in turn', () => {
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((i) => E.blinkPeriodMs(i)),
        [3900, 4430, 4960, 5490, 3900, 4430, 4960, 5490]);
    assert.equal(E.blinkPeriodMs(-1), 3900);
    assert.equal(E.blinkPeriodMs(undefined), 3900);
});

test('phaseMs: where a row stands in its cycle, from the clock and its place', () => {
    assert.equal(E.phaseMs(1000, 2600, 0), 1000);
    assert.equal(E.phaseMs(1000, 2600, 1), 1379); // 1000 + 379
    assert.equal(E.phaseMs(1000, 2600, 2), 1758); // 1000 + 2 * 379
    assert.equal(E.phaseMs(5200, 2600, 0), 0); // exactly one whole cycle
    assert.equal(E.phaseMs(10000, 3570, 1), 3239); // (10000 + 379) mod 3570
    assert.equal(E.phaseMs(-1, 2600, 0), 2599); // a time before the clock starts still lands inside the cycle
    assert.equal(E.phaseMs(2600.9, 2600, 0), 0); // fractions of a millisecond count as nothing
    assert.equal(E.phaseMs(NaN, 2600, 0), 0);
    assert.equal(E.phaseMs(1000, 0, 0), 0); // a broken period is one millisecond, never a division by zero
});

test('phaseMs: a row drawn later stands where the cycle of an earlier row stands now', () => {
    const drawnAt1000 = E.phaseMs(1000, 2600, 0); // 1000 ms into the cycle when it was drawn
    assert.equal((drawnAt1000 + 4000) % 2600, 2400); // where that row is at 5000 ms
    assert.equal(E.phaseMs(5000, 2600, 0), 2400); // so a row drawn at 5000 ms starts there, with no jump
});

test('phaseMs: always inside its cycle, whatever the clock and the place', () => {
    for (const now of [-5000, 0, 1, 2599, 2600, 123456789]) {
        for (let i = 0; i < 12; i++) {
            for (const period of [2600, 3570, 4960]) {
                const p = E.phaseMs(now, period, i);
                assert.ok(p >= 0 && p < period, now + ' ' + period + ' ' + i + ' -> ' + p);
            }
        }
    }
});

test('rowStyle: the first row bobs at 2600 ms with no delay at 5200 ms', () => {
    assert.deepEqual(E.rowStyle(0, 5200), {
        fx: 'bob',
        vars: {
            '--ae-period': '2600ms',
            '--ae-delay': '0ms',
            '--ae-blink': '3900ms',
            '--ae-blink-delay': '-1300ms',
        },
    });
});

test('rowStyle: the second row sways, and its delays are negative: it starts part way through', () => {
    assert.deepEqual(E.rowStyle(1, 1000), {
        fx: 'sway',
        vars: {
            '--ae-period': '3570ms',
            '--ae-delay': '-1379ms',
            '--ae-blink': '4430ms',
            '--ae-blink-delay': '-1379ms',
        },
    });
});

test('rowStyle: the third row breathes, and a bad place or a text place gives the same values', () => {
    assert.deepEqual(E.rowStyle(2, 0).vars, {
        '--ae-period': '3340ms',
        '--ae-delay': '-758ms',
        '--ae-blink': '4960ms',
        '--ae-blink-delay': '-758ms',
    });
    assert.equal(E.rowStyle(2, 0).fx, 'breathe');
    assert.deepEqual(E.rowStyle(-5, 0), E.rowStyle(0, 0));
    assert.deepEqual(E.rowStyle('3', 100).vars, {
        '--ae-period': '3110ms',
        '--ae-delay': '-1237ms',
        '--ae-blink': '5490ms',
        '--ae-blink-delay': '-1237ms',
    });
});

test('shouldWave: a wave is for a change of picked bot, not for the first pick or a repeat', () => {
    assert.equal(E.shouldWave('a', 'b'), true);
    assert.equal(E.shouldWave('a', 'a'), false);
    assert.equal(E.shouldWave('', 'b'), false); // the first pick
    assert.equal(E.shouldWave(undefined, 'b'), false);
    assert.equal(E.shouldWave(null, null), false);
    assert.equal(E.shouldWave('a', ''), false); // nothing picked is not a pick
    assert.equal(E.shouldWave('a', undefined), false);
    assert.equal(E.shouldWave(7, '7'), false); // the same bot, whether its id is a number or text
    assert.equal(E.shouldWave(2, 'x'), true);
});

test('WAVE_MS: the wave lasts 900 ms', () => {
    assert.equal(E.WAVE_MS, 900);
});

// ---- the page: fakes of the rail, its rows, the observer, the reduced-motion setting and the timers

class FakeObserver {
    constructor(callback) {
        this.callback = callback;
        this.options = null;
        this.disconnected = false;
        FakeObserver.instances.push(this);
    }
    observe(target, options) {
        this.target = target;
        this.options = options;
    }
    disconnect() {
        this.disconnected = true;
    }
}
FakeObserver.instances = [];

// A bot row as the page draws it. Every write goes into the log, so a test can tell whether a pass changed anything.
function makeRow(id, active, log) {
    const classes = new Set(active ? ['bot-btn', 'active'] : ['bot-btn']);
    const values = {};
    const dataset = new Proxy({ botId: id }, {
        set(target, key, value) {
            log.push('data ' + key);
            target[key] = value;
            return true;
        },
        deleteProperty(target, key) {
            if (key in target) log.push('undata ' + key);
            delete target[key];
            return true;
        },
    });
    return {
        classes,
        values,
        dataset,
        classList: {
            contains: (name) => classes.has(name),
            add: (name) => {
                log.push('add ' + name);
                classes.add(name);
            },
            remove: (name) => {
                log.push('remove ' + name);
                classes.delete(name);
            },
        },
        style: {
            setProperty: (name, value) => {
                log.push('style ' + name);
                values[name] = value;
            },
            getPropertyValue: (name) => values[name] || '',
            removeProperty: (name) => {
                log.push('unstyle ' + name);
                delete values[name];
            },
        },
    };
}

// Puts a fake page around the rows: a rail with them, the observer, the reduced-motion setting and a clock of now.
function fakePage(rows, { reduce = false, now = 1000, rail = true } = {}) {
    const railNode = { querySelectorAll: (selector) => (selector === '[data-bot-id]' ? rows : []) };
    globalThis.document = { querySelector: (selector) => (rail && selector === '.rail-bots' ? railNode : null) };
    globalThis.MutationObserver = FakeObserver;
    globalThis.matchMedia = (query) => ({
        matches: reduce && query === MOTION,
        addEventListener() {},
        removeEventListener() {},
    });
    globalThis.setTimeout = (fn) => {
        timers.push(fn);
        return timers.length;
    };
    Date.now = () => now;
    FakeObserver.instances = [];
    return {
        observer: () => FakeObserver.instances[FakeObserver.instances.length - 1],
    };
}

// Moves the picked bot to the row at index: the page does this when a bot is clicked and the rail is drawn again.
function pick(rows, index) {
    rows.forEach((row, i) => {
        if (i === index) row.classes.add('active');
        else row.classes.delete('active');
    });
}

test('start: the rail is watched for rows and class changes, and each row gets its motion', () => {
    const log = [];
    const rows = [makeRow('a', true, log), makeRow('b', false, log), makeRow('c', false, log)];
    const page = fakePage(rows);
    assert.equal(E.start(), true);
    assert.deepEqual(page.observer().options, {
        childList: true, subtree: true, attributes: true, attributeFilter: ['class'],
    });
    assert.equal(rows[0].dataset.aeFx, 'bob');
    assert.equal(rows[1].dataset.aeFx, 'sway');
    assert.equal(rows[2].dataset.aeFx, 'breathe');
    assert.equal(rows[1].values['--ae-period'], '3570ms');
    assert.equal(rows[1].values['--ae-delay'], '-1379ms');
    assert.equal(rows[1].values['--ae-blink-delay'], '-1379ms');
});

test('start: a second pass over the same rows writes nothing, so the observer cannot loop', () => {
    const log = [];
    const rows = [makeRow('a', true, log), makeRow('b', false, log)];
    const page = fakePage(rows);
    E.start();
    log.length = 0;
    page.observer().callback();
    page.observer().callback();
    assert.deepEqual(log, []);
});

test('start: the first pick does not wave, and a pick of another bot waves once', () => {
    const log = [];
    const rows = [makeRow('a', true, log), makeRow('b', false, log)];
    const page = fakePage(rows);
    E.start();
    assert.equal(rows[0].classes.has('ae-wave'), false);
    pick(rows, 1);
    page.observer().callback();
    assert.equal(rows[1].classes.has('ae-wave'), true);
    assert.equal(timers.length, 1);
    page.observer().callback(); // the same pick, drawn again
    assert.equal(timers.length, 1, 'a repeat pass started another wave');
    timers[0]();
    assert.equal(rows[1].classes.has('ae-wave'), false);
});

test('start: a row that is drawn again gets the same motion for its place', () => {
    const log = [];
    const rows = [makeRow('a', true, log), makeRow('b', false, log)];
    const page = fakePage(rows);
    E.start();
    const first = rows[1].values;
    // The page draws the rail again: fresh elements with no motion yet, in the same places.
    rows.splice(0, rows.length, makeRow('a', true, log), makeRow('b', false, log));
    page.observer().callback();
    assert.equal(rows[1].dataset.aeFx, 'sway');
    assert.deepEqual(rows[1].values, first);
});

test('reduced motion: the rows get no motion and a pick does not wave', () => {
    const log = [];
    const rows = [makeRow('a', true, log), makeRow('b', false, log)];
    const page = fakePage(rows, { reduce: true });
    assert.equal(E.start(), true);
    assert.equal(rows[0].dataset.aeFx, undefined);
    assert.deepEqual(rows[0].values, {});
    pick(rows, 1);
    page.observer().callback();
    assert.equal(rows[1].classes.has('ae-wave'), false);
    assert.equal(timers.length, 0);
    assert.equal(rows[1].dataset.aeFx, undefined);
});

test('stop: the observer is disconnected and the rows are left as they were drawn', () => {
    const log = [];
    const rows = [makeRow('a', true, log), makeRow('b', false, log)];
    const page = fakePage(rows);
    E.start();
    pick(rows, 1);
    page.observer().callback();
    E.stop();
    assert.equal(page.observer().disconnected, true);
    assert.equal(rows[0].dataset.aeFx, undefined);
    assert.deepEqual(rows[0].values, {});
    assert.equal(rows[1].classes.has('ae-wave'), false);
    E.stop(); // a second stop does nothing
});

test('start: twice is the same as once, with one observer', () => {
    const rows = [makeRow('a', true, [])];
    fakePage(rows);
    assert.equal(E.start(), true);
    assert.equal(E.start(), true);
    assert.equal(FakeObserver.instances.length, 1);
});

test('start: without a page, or without a rail, it does nothing and says so', () => {
    assert.equal(E.start(), false); // no document at all: a Node run
    E.stop();
    fakePage([], { rail: false });
    assert.equal(E.start(), false);
    assert.equal(FakeObserver.instances.length, 0);
});

test('start: a rail with no rows yet is fine, and rows that come later are given their motion', () => {
    const rows = [];
    const page = fakePage(rows);
    assert.equal(E.start(), true);
    rows.push(makeRow('a', true, []));
    rows.push(makeRow('b', false, []));
    page.observer().callback();
    assert.equal(rows[0].dataset.aeFx, 'bob');
    assert.equal(rows[1].dataset.aeFx, 'sway');
});
