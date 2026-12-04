'use strict';
/* The bot rail comes alive, a little. Each bot button bobs, sways or breathes in its own rhythm, its eyes blink now
 * and then, it wobbles when it is picked, and a sparkle shows under the pointer (the sparkle and the motion are CSS,
 * see effects.css). Nothing here changes the layout: the motion is transform and opacity only. With reduced motion
 * (the system setting) the rail stays still.
 *
 * AetherEffects.start() watches the rail (.rail-bots) with a MutationObserver and gives every bot row ([data-bot-id]
 * inside the rail) its timing, so rows that are drawn again keep their motion. The timing sums are pure: the place
 * of a row and the time give the same numbers every time, and tests/test_effects.js checks them.
 * Plain browser JavaScript; tests/test_effects.js loads it in Node too.
 */
(function (root) {
    'use strict';

    // The idle motions. A row takes one of them by its place in the rail, so neighbours never move the same way.
    const IDLE = ['bob', 'sway', 'breathe'];
    // How long one round of each motion takes, in milliseconds.
    const IDLE_MS = { bob: 2600, sway: 3400, breathe: 3000 };
    // Rows that share a motion still differ by this much, so they do not move in step.
    const IDLE_STEP_MS = 170;
    // A blink cycle: every row blinks on its own rhythm, between 3.9 s and 5.5 s.
    const BLINK_MS = 3900;
    const BLINK_STEP_MS = 530;
    // Each row starts its cycles at a different point, this many milliseconds further on than the row before.
    const START_STEP_MS = 379;
    // A picked bot wobbles once. The class that shows the wave goes after the wave, plus a short margin.
    const WAVE_MS = 900;
    const WAVE_MARGIN_MS = 60;

    const RAIL = '.rail-bots';
    const ROW = '[data-bot-id]';
    const REDUCED = '(prefers-reduced-motion: reduce)';
    const VARS = ['--ae-period', '--ae-delay', '--ae-blink', '--ae-blink-delay'];

    // A whole number, and 0 for anything that is not a number (NaN, undefined, a word, Infinity).
    function whole(value) {
        const n = Number(value);
        return Number.isFinite(n) ? Math.floor(n) : 0;
    }
    // The place of a row in the rail, counted from 0. A negative or bad place counts as the first row.
    function place(index) {
        return Math.max(0, whole(index));
    }
    // The text of a bot id, so that 7 and "7" are the same bot and nothing picked is the empty text.
    function idText(id) {
        return id === undefined || id === null ? '' : String(id);
    }

    // The idle motion of a row: bob, sway or breathe, in turn down the rail.
    function effectFor(index) {
        return IDLE[place(index) % IDLE.length];
    }
    // How long one round of a row's idle motion takes, in milliseconds.
    function idlePeriodMs(index) {
        const i = place(index);
        return IDLE_MS[effectFor(i)] + IDLE_STEP_MS * (i % 4);
    }
    // How long one blink cycle takes for a row, in milliseconds.
    function blinkPeriodMs(index) {
        return BLINK_MS + BLINK_STEP_MS * (place(index) % 4);
    }
    // Where a row is in a cycle of period milliseconds at the time now (in milliseconds, 0 up to the period).
    // Every row reads the same clock, so a row drawn again picks its cycle up where it is now, with no jump.
    function phaseMs(now, period, index) {
        const span = Math.max(1, whole(period));
        return (((whole(now) + place(index) * START_STEP_MS) % span) + span) % span;
    }
    // A negative delay starts an animation part way through its cycle: -1379ms means it is 1.379 s in already.
    function delayText(ms) {
        return ms === 0 ? '0ms' : '-' + ms + 'ms';
    }
    // Everything a row needs when it is first drawn: its idle motion and the CSS values that time it.
    function rowStyle(index, now) {
        const i = place(index);
        const period = idlePeriodMs(i);
        const blink = blinkPeriodMs(i);
        return {
            fx: effectFor(i),
            vars: {
                '--ae-period': period + 'ms',
                '--ae-delay': delayText(phaseMs(now, period, i)),
                '--ae-blink': blink + 'ms',
                '--ae-blink-delay': delayText(phaseMs(now, blink, i)),
            },
        };
    }
    // A wave plays when the picked bot changes, from one bot to another. The first pick does not wave, so the rail
    // does not wobble when it first shows.
    function shouldWave(previous, selected) {
        const before = idText(previous);
        const after = idText(selected);
        return before !== '' && after !== '' && before !== after;
    }

    // ---- the page: the rail, its observer and the rows

    let rail = null;
    let observer = null;
    let reduced = null; // the reduced-motion query, when the browser has one
    let onMotion = null; // the handler that hears the reduced-motion setting change
    let picked = ''; // the bot picked last time

    function motionAllowed() {
        return !(reduced && reduced.matches);
    }
    // Gives a row its motion. A row that already has its motion for this place is left alone, so a running animation
    // is never restarted by a repeat of the same change.
    function decorate(row, index, now) {
        const slot = String(index);
        if (row.dataset.aeSlot === slot) return;
        const style = rowStyle(index, now);
        row.dataset.aeSlot = slot;
        row.dataset.aeFx = style.fx;
        for (const name of VARS) row.style.setProperty(name, style.vars[name]);
    }
    // Takes the motion away from a row (reduced motion, or stop). Only what is there is removed.
    function clear(row) {
        if (row.dataset.aeSlot !== undefined) {
            delete row.dataset.aeSlot;
            delete row.dataset.aeFx;
        }
        for (const name of VARS) {
            if (row.style.getPropertyValue(name) !== '') row.style.removeProperty(name);
        }
        if (row.classList.contains('ae-wave')) row.classList.remove('ae-wave');
    }
    // Plays the wave on a row once: the class is there for the length of the wave, then the timer takes it away.
    function wave(row) {
        if (!row.classList.contains('ae-wave')) row.classList.add('ae-wave');
        setTimeout(() => {
            if (row.classList.contains('ae-wave')) row.classList.remove('ae-wave');
        }, WAVE_MS + WAVE_MARGIN_MS);
    }
    // Brings every row up to date. Each write happens only when something changes, so the observer that hears these
    // writes finds nothing new to do and the calls stop.
    function refresh() {
        if (!rail) return;
        const rows = Array.from(rail.querySelectorAll(ROW));
        const now = Date.now();
        const allowed = motionAllowed();
        let chosen = null;
        rows.forEach((row, i) => {
            if (allowed) decorate(row, i, now);
            else clear(row);
            if (row.classList.contains('active')) chosen = row;
        });
        if (!chosen) return;
        const id = idText(chosen.dataset.botId);
        if (allowed && shouldWave(picked, id)) wave(chosen);
        picked = id;
    }
    function listenMotion(query, handler) {
        if (query.addEventListener) query.addEventListener('change', handler);
        else if (query.addListener) query.addListener(handler);
    }
    function unlistenMotion(query, handler) {
        if (query.removeEventListener) query.removeEventListener('change', handler);
        else if (query.removeListener) query.removeListener(handler);
    }

    // Starts the effects on the bot rail. Returns true when they run (also when they ran already), and false when
    // there is no page or no rail to decorate.
    function start() {
        if (observer) return true;
        if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return false;
        rail = document.querySelector(RAIL);
        if (!rail) return false;
        reduced = typeof matchMedia === 'function' ? matchMedia(REDUCED) : null;
        observer = new MutationObserver(refresh);
        observer.observe(rail, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
        if (reduced) {
            onMotion = refresh;
            listenMotion(reduced, onMotion);
        }
        refresh();
        return true;
    }
    // Stops the effects and takes them off the rows. Safe to call when they are not running.
    function stop() {
        if (observer) observer.disconnect();
        observer = null;
        if (reduced && onMotion) unlistenMotion(reduced, onMotion);
        if (rail) Array.from(rail.querySelectorAll(ROW)).forEach(clear);
        rail = null;
        reduced = null;
        onMotion = null;
        picked = '';
    }

    const api = {
        IDLE, WAVE_MS, effectFor, idlePeriodMs, blinkPeriodMs, phaseMs, rowStyle, shouldWave, start, stop,
    };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.AetherEffects = api;
})(typeof self !== 'undefined' ? self : this);
