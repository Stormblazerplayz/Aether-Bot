// Aether's small sounds. Every sound is made here, sample by sample, from sine tones: no sound file is used or copied.
// Each sound is a few soft notes (sine tone with a quiet second harmonic, passed through a gentle low-pass filter, with
// a short fade in and out so nothing clicks). synthesize() is pure: the Node tests run it and measure the result.
// play() sends a made sound to the speakers through Web Audio. It stays silent when the sound is off, when the volume
// is 0, while Aether vibes to music (so the vibe loop never hears these), and while quiet mode is on (set when Aether
// is listening to this PC's own sound, so the tones do not end up in what it hears).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.AetherSounds = api;
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  const RATE = 44100;
  const ATTACK_S = 0.012;
  const RELEASE_S = 0.03;
  const LOWPASS_HZ = 2600;
  const HARMONIC = 0.22;
  const DECAY = 3; // a note has fallen to about 5% of its level by its end
  const KEY_ON = 'aether.sound.on';
  const KEY_VOLUME = 'aether.sound.volume';
  const DEFAULT_VOLUME = 40;

  const F = {
    Fs4: 369.99, A4: 440, C5: 523.25, D4: 293.66, D5: 587.33, E5: 659.25, Cs5: 554.37, G5: 783.99,
    A5: 880, E6: 1318.51,
  };

  // Each note: [start in seconds, frequency in Hz, length in seconds, level 0 to 1].
  const SOUNDS = {
    welcome: [[0, F.A4, 0.9, 0.3], [0.18, F.Cs5, 0.9, 0.3], [0.36, F.E5, 0.9, 0.3], [0.54, F.A5, 1.2, 0.28]],
    send: [[0, F.E5, 0.12, 0.35], [0.07, F.A5, 0.16, 0.3]],
    receive: [[0, F.A5, 0.2, 0.3], [0.1, F.E5, 0.3, 0.28]],
    timerStart: [[0, F.C5, 0.18, 0.35], [0.1, F.E5, 0.18, 0.33], [0.2, F.G5, 0.25, 0.3]],
    timerStop: [[0, F.G5, 0.18, 0.33], [0.1, F.E5, 0.18, 0.3], [0.2, F.C5, 0.3, 0.28]],
    tool: [[0, F.E6, 0.05, 0.2]],
    error: [[0, F.Fs4, 0.25, 0.35], [0.18, F.D4, 0.4, 0.33]],
    listen: [[0, F.D5, 0.09, 0.3], [0.08, F.A5, 0.14, 0.25]],
  };

  const NAMES = Object.keys(SOUNDS);

  // The length in seconds of a sound: its last note's end, plus a little silence so the tail is not cut.
  function durationSeconds(name) {
    const notes = SOUNDS[name];
    if (!notes) throw new Error('No sound called ' + name);
    return Math.max(...notes.map((n) => n[0] + n[2])) + 0.05;
  }

  // Makes the samples of one sound. Returns a Float32Array; the same input always gives the same samples.
  function synthesize(name, rate) {
    const sr = rate || RATE;
    const notes = SOUNDS[name];
    if (!notes) throw new Error('No sound called ' + name);
    const out = new Float32Array(Math.ceil(durationSeconds(name) * sr));
    for (const [at, freq, dur, level] of notes) {
      const start = Math.round(at * sr);
      const len = Math.round(dur * sr);
      const attack = ATTACK_S * sr;
      const release = RELEASE_S * sr;
      for (let i = 0; i < len && start + i < out.length; i += 1) {
        const t = i / sr;
        const rise = Math.min(1, i / attack);
        const fall = Math.min(1, (len - i) / release);
        const env = rise * fall * Math.exp((-DECAY * t) / dur);
        const phase = 2 * Math.PI * freq * t;
        const wave = Math.sin(phase) + HARMONIC * Math.sin(2 * phase);
        out[start + i] += level * env * wave;
      }
    }
    // One-pole low-pass: takes the hard edge off the tones.
    const a = 1 - Math.exp((-2 * Math.PI * LOWPASS_HZ) / sr);
    let y = 0;
    for (let i = 0; i < out.length; i += 1) {
      y += a * (out[i] - y);
      out[i] = y;
    }
    return out;
  }

  // ---- playback (browser only)
  let ctx = null;
  let masterGain = null;
  const buffers = new Map();
  const state = { on: true, volume: DEFAULT_VOLUME, quiet: false };

  function readSettings() {
    try {
      state.on = localStorage.getItem(KEY_ON) !== '0';
      const v = Number(localStorage.getItem(KEY_VOLUME));
      state.volume = localStorage.getItem(KEY_VOLUME) === null ? DEFAULT_VOLUME : clampVolume(v);
    } catch (err) {
      // Storage can be off: the defaults hold for this launch.
    }
  }

  function clampVolume(v) {
    if (!Number.isFinite(v)) return DEFAULT_VOLUME;
    return Math.min(100, Math.max(0, Math.round(v)));
  }

  function audioContext() {
    if (ctx) return ctx;
    const Ctor = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
    if (!Ctor) return null;
    ctx = new Ctor();
    masterGain = ctx.createGain();
    masterGain.connect(ctx.destination);
    return ctx;
  }

  function bufferFor(context, name) {
    const key = name + '@' + context.sampleRate;
    if (!buffers.has(key)) {
      const samples = synthesize(name, context.sampleRate);
      const buf = context.createBuffer(1, samples.length, context.sampleRate);
      buf.copyToChannel(samples, 0);
      buffers.set(key, buf);
    }
    return buffers.get(key);
  }

  function volumeGain() {
    return (state.volume / 100) * 0.8;
  }

  // Plays one sound. Returns true when it started, false when it stayed silent (and why is not needed by callers).
  function play(name) {
    if (!SOUNDS[name]) return false;
    if (!state.on || state.volume === 0 || state.quiet) return false;
    if (typeof document !== 'undefined' && document.body && document.body.classList.contains('vibing')) return false;
    const context = audioContext();
    if (!context) return false;
    if (context.state === 'suspended' && context.resume) context.resume();
    const src = context.createBufferSource();
    src.buffer = bufferFor(context, name);
    const g = context.createGain();
    g.gain.value = volumeGain();
    src.connect(g);
    g.connect(masterGain);
    src.start();
    return true;
  }

  function setOn(on) {
    state.on = !!on;
    try {
      localStorage.setItem(KEY_ON, state.on ? '1' : '0');
    } catch (err) {
      // Storage is off: the choice lasts for this launch.
    }
  }

  function setVolume(v) {
    state.volume = clampVolume(Number(v));
    try {
      localStorage.setItem(KEY_VOLUME, String(state.volume));
    } catch (err) {
      // Storage is off: the choice lasts for this launch.
    }
  }

  function setQuiet(quiet) {
    state.quiet = !!quiet;
  }

  if (typeof window !== 'undefined') readSettings();

  return {
    NAMES, SOUNDS, DEFAULT_VOLUME, RATE,
    durationSeconds, synthesize, play, setOn, setVolume, setQuiet, readSettings,
    get on() { return state.on; },
    get volume() { return state.volume; },
    get quiet() { return state.quiet; },
    volumeGain,
  };
});
