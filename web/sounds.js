/* Sci-fi sound effects for the whole app, made with Web Audio: oscillators with envelopes and filters, and no audio
 * files. AetherSounds.play(name) plays one of twelve sounds, and a name it does not know does nothing. Mute and volume
 * are saved in localStorage under "aether.sound" (web/prefs.js keeps a copy in the engine, and reload() reads the
 * settings again after that copy has been put back). The audio context is made by the first sound, not when the page
 * loads. A browser without audio, or one that blocks it, stays silent and never throws.
 * _setContext(factory) is a test hook for tests/test_sounds.js only: the page never calls it.
 * Plain browser JavaScript; tests/test_sounds.js loads it in Node too.
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    } else {
        root.AetherSounds = api;
    }
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const KEY = 'aether.sound';
    const DEFAULT_VOLUME = 0.5;
    const ATTACK = 0.01; // seconds for a sound to rise to its level, so that it does not click
    const TAIL = 0.02; // seconds an oscillator runs on after its sound has faded away
    const SILENT = 0.0001; // an exponential ramp cannot reach zero, so this is the quietest level

    // A low-pass filter, which may glide its cut-off frequency from freq to "to".
    const LOW = (freq, to) => ({ type: 'lowpass', freq, to });

    // A voice is one oscillator: its wave, its pitch (from, and to when it glides), when it starts (at, in seconds
    // from the start of the sound), how long it lasts, how loud it is (level), and an optional filter.
    const SOUNDS = {
        // A soft tick for a press.
        click: [
            { wave: 'triangle', from: 1400, to: 700, at: 0, length: 0.035, level: 0.22, filter: LOW(2600) },
        ],
        // A rising whoosh when a message leaves.
        send: [
            { wave: 'sine', from: 440, to: 880, at: 0, length: 0.12, level: 0.2, filter: LOW(1800, 4200) },
            { wave: 'triangle', from: 660, to: 1320, at: 0.05, length: 0.13, level: 0.12, filter: LOW(2400, 5200) },
        ],
        // Two chimes when a reply arrives.
        receive: [
            { wave: 'sine', from: 988, at: 0, length: 0.16, level: 0.18 },
            { wave: 'sine', from: 1319, at: 0.08, length: 0.22, level: 0.16 },
        ],
        // A blip and a blip when a tool runs.
        tool: [
            { wave: 'square', from: 392, at: 0, length: 0.05, level: 0.08, filter: LOW(1600) },
            { wave: 'square', from: 587, at: 0.05, length: 0.06, level: 0.08, filter: LOW(1600) },
        ],
        // A rising hum when a bot starts working on a message.
        work: [
            { wave: 'sawtooth', from: 110, to: 330, at: 0, length: 0.6, level: 0.1,
                filter: { type: 'lowpass', freq: 500, to: 2000, q: 4 } },
            { wave: 'sine', from: 165, to: 495, at: 0, length: 0.6, level: 0.12 },
        ],
        // A rising arpeggio when a run is finished.
        done: [
            { wave: 'triangle', from: 523, at: 0, length: 0.14, level: 0.18 },
            { wave: 'triangle', from: 659, at: 0.1, length: 0.14, level: 0.18 },
            { wave: 'triangle', from: 784, at: 0.2, length: 0.14, level: 0.18 },
            { wave: 'triangle', from: 1047, at: 0.3, length: 0.34, level: 0.2 },
        ],
        // A falling pair of tones when something goes wrong.
        problem: [
            { wave: 'sawtooth', from: 330, to: 220, at: 0, length: 0.28, level: 0.12, filter: LOW(1200) },
            { wave: 'sawtooth', from: 277, to: 165, at: 0.14, length: 0.3, level: 0.12, filter: LOW(1000) },
        ],
        // A bell, struck twice, for a reminder that is due.
        reminder: [
            { wave: 'sine', from: 1568, at: 0, length: 0.5, level: 0.2 },
            { wave: 'sine', from: 3136, at: 0, length: 0.25, level: 0.05 },
            { wave: 'sine', from: 1568, at: 0.42, length: 0.5, level: 0.2 },
            { wave: 'sine', from: 3136, at: 0.42, length: 0.25, level: 0.05 },
        ],
        // A power-up sweep when a new bot introduces itself.
        intro: [
            { wave: 'sine', from: 220, to: 880, at: 0, length: 0.7, level: 0.16 },
            { wave: 'triangle', from: 330, to: 1320, at: 0.05, length: 0.7, level: 0.1, filter: LOW(900, 5000) },
            { wave: 'sine', from: 660, at: 0.5, length: 0.3, level: 0.12 },
        ],
        // Two quick ticks for a switch.
        toggle: [
            { wave: 'square', from: 880, at: 0, length: 0.03, level: 0.07, filter: LOW(2000) },
            { wave: 'square', from: 660, at: 0.03, length: 0.03, level: 0.07, filter: LOW(2000) },
        ],
        // A short swish when a tab changes.
        tab: [
            { wave: 'triangle', from: 1100, to: 1600, at: 0, length: 0.07, level: 0.12,
                filter: { type: 'bandpass', freq: 1400, q: 2 } },
        ],
        // A soft ding for a notice.
        notice: [
            { wave: 'sine', from: 1319, at: 0, length: 0.2, level: 0.16 },
            { wave: 'sine', from: 2637, at: 0, length: 0.1, level: 0.03 },
        ],
    };

    const has = (table, key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(table, key);

    // A volume from anything: numbers and numeric text count, and anything else is "not a number", which means the
    // default. Numbers outside 0 to 1 are held to the nearest end.
    function clampVolume(value) {
        const text = typeof value === 'string' && value.trim() !== '';
        const n = typeof value === 'number' ? value : text ? Number(value) : NaN;
        if (Number.isNaN(n)) {
            return DEFAULT_VOLUME;
        }
        return Math.min(1, Math.max(0, n));
    }

    // The saved settings, or the defaults for whatever is missing, broken or of the wrong type.
    function storage() {
        try {
            return typeof localStorage === 'undefined' || !localStorage ? null : localStorage;
        } catch (err) {
            return null; // the browser can block storage, and reading it then throws
        }
    }

    function loadPrefs() {
        const store = storage();
        let saved = null;
        if (store) {
            try {
                saved = JSON.parse(store.getItem(KEY));
            } catch (err) {
                saved = null; // missing, or not JSON
            }
        }
        const found = saved && typeof saved === 'object' ? saved : {};
        return { muted: found.muted === true, volume: clampVolume(found.volume) };
    }

    const prefs = loadPrefs();

    function savePrefs() {
        const store = storage();
        if (!store) {
            return;
        }
        try {
            store.setItem(KEY, JSON.stringify({ muted: prefs.muted, volume: prefs.volume }));
        } catch (err) {
            // Full or blocked storage: the setting still holds until the page is closed.
        }
    }

    // The browser's own audio context, or null where the page has none.
    function browserContext() {
        const Make = typeof AudioContext === 'function' ? AudioContext
            : typeof webkitAudioContext === 'function' ? webkitAudioContext : null;
        return Make ? new Make() : null;
    }

    let makeContext = browserContext;
    // { ctx, out } once the audio context is made. out is the master level that every sound goes through.
    let current = null;
    // Set after the first attempt, so that a page without audio does not try again on every sound.
    let tried = false;

    function audio() {
        if (!tried) {
            tried = true;
            try {
                const ctx = makeContext();
                if (ctx) {
                    const out = ctx.createGain();
                    out.connect(ctx.destination);
                    current = { ctx, out };
                }
            } catch (err) {
                current = null; // no audio here: every sound stays silent
            }
        }
        return current;
    }

    // Starts one voice: an oscillator, shaped by its envelope and filter, into the master level.
    function voice(ctx, out, spec, now) {
        const start = now + spec.at;
        const end = start + spec.length;
        const osc = ctx.createOscillator();
        const amp = ctx.createGain();
        osc.type = spec.wave;
        osc.frequency.setValueAtTime(spec.from, start);
        if (spec.to) {
            osc.frequency.exponentialRampToValueAtTime(spec.to, end);
        }
        amp.gain.setValueAtTime(SILENT, start);
        amp.gain.exponentialRampToValueAtTime(spec.level, start + ATTACK);
        amp.gain.exponentialRampToValueAtTime(SILENT, end);
        let source = osc;
        if (spec.filter) {
            const filter = ctx.createBiquadFilter();
            filter.type = spec.filter.type;
            filter.Q.value = spec.filter.q || 1;
            filter.frequency.setValueAtTime(spec.filter.freq, start);
            if (spec.filter.to) {
                filter.frequency.exponentialRampToValueAtTime(spec.filter.to, end);
            }
            source.connect(filter);
            source = filter;
        }
        source.connect(amp);
        amp.connect(out);
        osc.start(start);
        osc.stop(end + TAIL);
    }

    function play(name) {
        if (!has(SOUNDS, name) || prefs.muted || prefs.volume <= 0) {
            return;
        }
        try {
            const chain = audio();
            if (!chain) {
                return;
            }
            const { ctx, out } = chain;
            if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
                // Browsers hold audio until the person has clicked; a refused resume just means silence.
                const waiting = ctx.resume();
                if (waiting && typeof waiting.catch === 'function') {
                    waiting.catch(() => {});
                }
            }
            out.gain.value = prefs.volume;
            const now = Number(ctx.currentTime) || 0;
            for (const spec of SOUNDS[name]) {
                voice(ctx, out, spec, now);
            }
        } catch (err) {
            // Sound is an extra: a browser that cannot make it, or a sound that fails, must not break the page.
        }
    }

    function setMuted(value) {
        prefs.muted = value === true;
        savePrefs();
    }

    function muted() {
        return prefs.muted;
    }

    function setVolume(value) {
        prefs.volume = clampVolume(value);
        savePrefs();
    }

    function volume() {
        return prefs.volume;
    }

    // Reads the saved settings again. The page calls it once the engine's copy of them has been put into local storage
    // (web/prefs.js), which is after this file has loaded and read its own.
    function reload() {
        const fresh = loadPrefs();
        prefs.muted = fresh.muted;
        prefs.volume = fresh.volume;
    }

    // Test hook (tests/test_sounds.js only). factory() makes the audio context in place of the browser's; null goes
    // back to the browser's own. The next sound makes a new context with it.
    function setContext(factory) {
        makeContext = typeof factory === 'function' ? factory : browserContext;
        current = null;
        tried = false;
    }

    return { play, setMuted, muted, setVolume, volume, reload, _setContext: setContext };
});
