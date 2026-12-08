// A stand-in for the window's speech engine, for the screen probe (tests/ui_probe.js). The probe puts this script in
// every page before the page's own scripts run. The page then finds an engine that makes no sound and keeps a list of
// what it was asked to say, which the probe reads. It is a plain script for the page, not a module.
//
//   window.__speech.heard()      the words given to the engine so far, in order (a list of texts)
//   window.__speech.said()       the same, each with the voice, language and speed asked for
//   window.__speech.log()        everything the engine was asked, including every cancel()
//   window.__speech.clear()      forgets the list
//   window.__speech.finish()     the piece being said ends well (false when nothing is being said)
//   window.__speech.fail(reason) the piece being said fails with that reason, like "synthesis-failed" or "canceled"
//   window.__speech.addVoice(v)  a voice arrives after the page opened, and the engine says so (voiceschanged)
//
// The list lives in sessionStorage, so it survives a reload: that is how the probe sees what a closing page did.
// localStorage "probe.speech" picks the engine: "quiet" is an engine with no voices, "none" is a window with no engine.
(() => {
  let mode = '';
  try {
    mode = window.localStorage.getItem('probe.speech') || '';
  } catch (err) {
    mode = '';
  }

  const LIST = 'probe.speech.log';
  let memory = [];
  const read = () => {
    try {
      return JSON.parse(window.sessionStorage.getItem(LIST) || '[]');
    } catch (err) {
      return memory;
    }
  };
  const write = (all) => {
    memory = all;
    try {
      window.sessionStorage.setItem(LIST, JSON.stringify(all));
    } catch (err) {
      // the in-memory copy is enough
    }
  };
  const keep = (entry) => {
    const all = read();
    all.push(entry);
    write(all);
  };

  const voices = mode === 'quiet' ? [] : [
    { name: 'Probe Voice One', lang: 'en-US', default: true, localService: true, voiceURI: 'probe-one' },
    { name: 'Probe Voice Two', lang: 'en-GB', default: false, localService: true, voiceURI: 'probe-two' },
    { name: 'Probe Voz', lang: 'es-ES', default: false, localService: true, voiceURI: 'probe-voz' },
  ];

  class Utterance {
    constructor(text) {
      this.text = text === undefined ? '' : String(text);
      this.voice = null;
      this.lang = '';
      this.rate = 1;
      this.pitch = 1;
      this.volume = 1;
      this.onend = null;
      this.onerror = null;
    }
  }

  let current = null; // the utterance being said
  const synth = new EventTarget();
  synth.speaking = false;
  synth.pending = false;
  synth.paused = false;
  synth.getVoices = () => voices.slice();
  synth.speak = (utterance) => {
    current = utterance;
    synth.speaking = true;
    keep({
      say: utterance.text,
      voice: utterance.voice ? utterance.voice.name : '',
      lang: utterance.lang || '',
      rate: utterance.rate,
    });
  };
  synth.cancel = () => {
    keep({ cancel: true });
    const was = current;
    current = null;
    synth.speaking = false;
    // A real engine reports its own cancel a moment later, as an error, and it may arrive after the page has started
    // something new. The page must take no notice of it.
    if (was && typeof was.onerror === 'function') setTimeout(() => was.onerror({ error: 'canceled' }), 0);
  };
  synth.pause = () => {
    synth.paused = true;
  };
  synth.resume = () => {
    synth.paused = false;
  };

  const define = (name, value) => Object.defineProperty(window, name, { value, configurable: true, writable: true });
  if (mode === 'none') {
    define('speechSynthesis', undefined);
    define('SpeechSynthesisUtterance', undefined);
  } else {
    define('speechSynthesis', synth);
    define('SpeechSynthesisUtterance', Utterance);
  }

  const said = () => read().filter((entry) => 'say' in entry);
  window.__speech = {
    synth: mode === 'none' ? null : synth,
    voices,
    log: read,
    said,
    heard: () => said().map((entry) => entry.say),
    clear: () => write([]),
    finish() {
      const utterance = current;
      if (!utterance) return false;
      current = null;
      synth.speaking = false;
      if (typeof utterance.onend === 'function') utterance.onend({ type: 'end' });
      return true;
    },
    fail(reason) {
      const utterance = current;
      if (!utterance) return false;
      current = null;
      synth.speaking = false;
      if (typeof utterance.onerror === 'function') utterance.onerror({ type: 'error', error: reason });
      return true;
    },
    addVoice(voice) {
      voices.push(voice);
      synth.dispatchEvent(new Event('voiceschanged'));
      return voices.length;
    },
  };
})();
