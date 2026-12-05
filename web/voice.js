/* Aether voice helpers: what Read aloud says, how that is cut into pieces a speech engine can take, and the Voice
 * settings saved on this PC (which voice, how fast, and whether new replies are read by themselves).
 * Plain browser JavaScript with no page in it; tests/test_voice.js loads this file in Node too.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.AetherVoice = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const RATE_MIN = 0.5; // the slowest speed
  const RATE_MAX = 2; // the fastest speed
  const RATE_STEP = 0.25; // one notch on the speed slider
  const RATE_DEFAULT = 1;
  const MAX_PIECE_CHARS = 200; // the longest piece given to the speech engine at once; long ones stop part way in some engines
  const MAX_VOICE_NAME = 200; // letters of a saved voice name
  const CODE_NOTE = 'Code block skipped.'; // said in place of a block of code
  const LINK_WORDS = 'a link'; // said in place of a web address written out in full
  const IMAGE_WORDS = 'image'; // said for a picture that has no description
  const SAMPLE = 'Hello. This is how I will read your replies.'; // what the Try button says
  const RESTART_MS = 80; // the wait before a new reading starts when another was cut off, so the engine has let go of the old one

  const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ' };

  // A line that ends in a mark that already makes a pause.
  function endsWithPause(line) {
    return /[.!?…:;。！？]["'”’)\]]*$/.test(line);
  }

  // One line of markdown as it is said: no marks, links and pictures as their words.
  function plainLine(raw) {
    let line = raw;
    // (an address may hold one pair of brackets inside its own, like a page whose name ends in "_(film)")
    line = line.replace(/!\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, (all, alt) => alt.trim() || IMAGE_WORDS);
    line = line.replace(/\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, '$1');
    line = line.replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1');
    line = line.replace(/<https?:\/\/[^>\s]*>/gi, LINK_WORDS);
    line = line.replace(/\bhttps?:\/\/[^\s<>)\]]*[^\s<>)\].,;:!?'"”’]/gi, LINK_WORDS); // a stop after the address is not part of it
    line = line.replace(/<[^>\n]*>/g, '');
    line = line.replace(/`([^`\n]+)`/g, '$1');
    line = line.replace(/\*\*(?=\S)([^*\n]*?\S)\*\*/g, '$1');
    line = line.replace(/(^|[\s(])__(?=\S)([^_\n]*?\S)__(?=[\s).,!?:;]|$)/g, '$1$2');
    line = line.replace(/\*(?=\S)([^*\n]*?\S)\*/g, '$1');
    line = line.replace(/(^|[\s(])_(?=\S)([^_\n]*?\S)_(?=[\s).,!?:;]|$)/g, '$1$2');
    line = line.replace(/~~(?=\S)([^~\n]*?\S)~~/g, '$1');
    line = line.replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39);/g, (entity) => ENTITIES[entity]);
    line = line.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1');
    return line.replace(/[ \t ]+/g, ' ').trim();
  }

  // The words of a reply, ready to be said. Code is skipped (one short phrase says so), links and pictures keep only
  // their words, lists and table rows become short lines of their own, and paragraphs stay apart.
  function spokenText(markdown) {
    if (typeof markdown !== 'string' || !markdown) return '';
    const out = [];
    let fence = '';
    for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
      const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (fence) {
        // the block ends at a line of just the same mark, at least as long; one that never ends runs to the end
        if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && /^\s{0,3}(`{3,}|~{3,})\s*$/.test(line)) fence = '';
        continue;
      }
      if (mark) {
        fence = mark[1];
        out.push(CODE_NOTE);
        continue;
      }
      if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) continue; // a rule across the page
      if (/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line) && line.includes('|')) continue; // the line under a table's head
      let text = line;
      const row = /^\s*\|(.*)\|\s*$/.exec(text);
      if (row) {
        text = row[1].split('|').map(plainLine).filter(Boolean).join(', ');
      } else {
        text = text.replace(/^\s{0,3}(?:>\s?)+/, '');
        const heading = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(text);
        const item = /^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(text);
        if (heading) text = plainLine(heading[1]);
        else if (item) text = plainLine(item[1]);
        else text = plainLine(text);
        if ((heading || item) && text && !endsWithPause(text)) text += '.';
        out.push(text);
        continue;
      }
      if (text && !endsWithPause(text)) text += '.';
      out.push(text);
    }
    return out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '').trim();
  }

  // A long run of words with no stop in it is cut at the last comma, dash or space inside the limit, or where it stands.
  function cutLong(text, limit) {
    const parts = [];
    let rest = text;
    while (rest.length > limit) {
      const head = rest.slice(0, limit + 1);
      let at = -1;
      for (const [mark, keep] of [[', ', 1], ['; ', 1], [': ', 1], [' - ', 2]]) {
        const found = head.lastIndexOf(mark);
        if (found > 0 && found + keep > at) at = found + keep; // the mark stays with the words before it
      }
      if (at <= 0) at = head.lastIndexOf(' ');
      if (at <= 0) at = limit;
      parts.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) parts.push(rest);
    return parts;
  }

  // The sentences of one paragraph. A stop followed by a space and a capital letter, a digit or an opening mark ends one.
  function sentencesOf(paragraph) {
    return paragraph.split(/(?<=[.!?…。！？]["'”’)\]]*)\s+(?=[A-Z0-9"'“‘(\[])/).map((s) => s.trim()).filter(Boolean);
  }

  // The text as the pieces the speech engine takes one after the other: each paragraph starts a new piece, sentences of
  // a paragraph share a piece while it stays inside the limit, and a sentence that is longer than the limit is cut.
  function piecesOf(text, max) {
    const limit = Math.max(20, Math.floor(max || MAX_PIECE_CHARS));
    const pieces = [];
    for (const paragraph of String(text || '').split(/\n+/)) {
      let current = '';
      for (const sentence of sentencesOf(paragraph)) {
        if (current && current.length + 1 + sentence.length <= limit) {
          current += ' ' + sentence;
          continue;
        }
        if (current) pieces.push(current);
        if (sentence.length <= limit) {
          current = sentence;
        } else {
          const parts = cutLong(sentence, limit);
          current = parts.pop();
          pieces.push(...parts);
        }
      }
      if (current) pieces.push(current);
    }
    return pieces;
  }

  // ---- the Voice settings

  // A speed made safe: a number from 0.5 to 2 in steps of 0.05, else the usual speed.
  function clampRate(value) {
    if (typeof value !== 'number' || !Number.isFinite(value)) return RATE_DEFAULT;
    return Math.round(Math.min(RATE_MAX, Math.max(RATE_MIN, value)) * 20) / 20;
  }

  // What was saved, made safe: { voice (a name, or '' for the usual one), rate, auto (read new replies by themselves) }.
  function settingsFrom(raw) {
    let data = raw;
    if (typeof raw === 'string') {
      try {
        data = JSON.parse(raw);
      } catch (err) {
        data = null;
      }
    }
    const out = { voice: '', rate: RATE_DEFAULT, auto: false };
    if (!data || typeof data !== 'object') return out;
    if (typeof data.voice === 'string' && data.voice.length <= MAX_VOICE_NAME) out.voice = data.voice.trim();
    out.rate = clampRate(data.rate);
    out.auto = data.auto === true;
    return out;
  }

  function settingsText(settings) {
    const s = settingsFrom(settings);
    return JSON.stringify({ voice: s.voice, rate: s.rate, auto: s.auto });
  }

  // "1×", "1.25×", "0.5×": the speed as the person reads it.
  function rateLabel(rate) {
    return String(clampRate(rate)) + '×';
  }

  // The voice to speak with. The saved one by name; else a voice of the page's language, the engine's own choice first;
  // else the first. voices: what the engine lists ({ name, lang, default }); lang like "en-US". null when there are none.
  function pickVoice(voices, name, lang) {
    const list = Array.isArray(voices) ? voices.filter((v) => v && typeof v.name === 'string') : [];
    if (!list.length) return null;
    const saved = typeof name === 'string' && name ? list.find((v) => v.name === name) : null;
    if (saved) return saved;
    const base = typeof lang === 'string' ? lang.slice(0, 2).toLowerCase() : '';
    const same = base ? list.filter((v) => typeof v.lang === 'string' && v.lang.slice(0, 2).toLowerCase() === base) : [];
    return same.find((v) => v.default === true) || same[0] || list.find((v) => v.default === true) || list[0];
  }

  // How a voice is listed: its name, and its language in brackets unless the name already says it. Windows names, like
  // "Microsoft David - English (United States)", already do; a name like "Samantha" does not.
  function voiceLabel(voice) {
    const name = voice && typeof voice.name === 'string' ? voice.name.trim() : '';
    const lang = voice && typeof voice.lang === 'string' ? voice.lang.trim() : '';
    if (!name) return lang;
    if (!lang || name.toLowerCase().includes(lang.toLowerCase()) || /\s-\s.+\(.+\)$/.test(name)) return name;
    return name + ' (' + lang + ')';
  }

  // ---- the reader: gives the pieces of one reply to the speech engine, one after the other

  // Words for a speech engine's error, or '' when it is only our own stop (the engine reports that as an error too).
  function failureText(reason) {
    switch (reason) {
      case 'canceled':
      case 'interrupted':
        return '';
      case 'not-allowed':
        return 'The reply could not be read aloud just yet. Press Read aloud again.';
      case 'audio-busy':
      case 'audio-hardware':
        return 'The sound for Read aloud could not be played. Check the speakers and try again.';
      case 'language-unavailable':
      case 'voice-unavailable':
        return 'That voice is not available on this PC. Pick another one in Settings, under Sound.';
      default:
        return 'Reading aloud did not work. Pick another voice in Settings, under Sound.';
    }
  }

  // env: { synth, Utterance, lang, later } is the speech engine, its Utterance class, the page's language (like "en-US")
  // and a function that runs another one after some milliseconds (setTimeout). Any of them may be missing; supported()
  // then says false and nothing is read.
  // hooks: { settings(): what Voice settings hold now, change(key): the reading changed (key is '' when none is going),
  //          problem(text): a reading failed }.
  // One reply is read at a time. Starting another stops the first. Words that arrive late from a reading that was
  // stopped are ignored.
  function createReader(env, hooks) {
    const synth = env && env.synth;
    const Utterance = env && env.Utterance;
    const lang = env && typeof env.lang === 'string' ? env.lang : '';
    const later = env && typeof env.later === 'function' ? env.later : (fn, ms) => setTimeout(fn, ms);
    const tell = hooks || {};
    let run = 0; // counts the readings and stops: a call from an older one carries an older number
    let now = null; // { key, pieces, at, utterance }: the reading in progress. It keeps the utterance, since an engine can lose an unreferenced one before it ends.

    function supported() {
      return !!(synth && typeof synth.speak === 'function' && typeof synth.cancel === 'function' && typeof Utterance === 'function');
    }

    function voices() {
      try {
        const list = synth && typeof synth.getVoices === 'function' ? synth.getVoices() : [];
        return Array.from(list || []);
      } catch (err) {
        return [];
      }
    }

    function cancelEngine() {
      try {
        synth.cancel();
      } catch (err) {
        // nothing was being said
      }
    }

    function changed(key) {
      if (typeof tell.change === 'function') tell.change(key);
    }

    function problem(text) {
      if (typeof tell.problem === 'function') tell.problem(text);
    }

    // The reading ends, by itself or by a stop.
    function end(ask) {
      const was = now;
      run += 1;
      now = null;
      if (ask) cancelEngine();
      if (was) changed('');
    }

    // The next piece goes to the engine, with the voice and speed saved at this moment.
    function say(mine) {
      if (mine !== run || !now) return;
      let saved = null;
      try {
        saved = typeof tell.settings === 'function' ? tell.settings() : null;
      } catch (err) {
        saved = null; // the usual voice and speed
      }
      const settings = settingsFrom(saved);
      const utterance = new Utterance(now.pieces[now.at]);
      const voice = pickVoice(voices(), settings.voice, lang);
      if (voice) utterance.voice = voice;
      const spoken = voice && typeof voice.lang === 'string' && voice.lang ? voice.lang : lang;
      if (spoken) utterance.lang = spoken;
      utterance.rate = settings.rate;
      utterance.pitch = 1;
      utterance.volume = 1;
      utterance.onend = () => {
        if (mine !== run || !now) return;
        now.at += 1;
        if (now.at < now.pieces.length) say(mine);
        else end(false);
      };
      utterance.onerror = (event) => {
        if (mine !== run || !now) return;
        const text = failureText(event && event.error);
        if (!text) {
          end(false); // the engine dropped it (another page took the speakers): the button must not stay on "Stop reading"
          return;
        }
        end(true);
        problem(text);
      };
      now.utterance = utterance;
      try {
        synth.speak(utterance);
      } catch (err) {
        end(true);
        problem(failureText(''));
      }
    }

    // Reads text (markdown, as a reply is written) as the reading called key. false when there is nothing to say or no engine;
    // then a reading already going is left alone.
    function read(key, text) {
      if (!supported()) return false;
      const pieces = piecesOf(spokenText(text));
      if (!pieces.length) return false;
      const cutOff = !!now || synth.speaking === true;
      run += 1;
      const mine = run;
      cancelEngine();
      if (synth.paused === true && typeof synth.resume === 'function') {
        try {
          synth.resume(); // some engines stay paused after another page paused them, and then say nothing
        } catch (err) {
          // it was not paused
        }
      }
      now = { key: String(key), pieces, at: 0, utterance: null };
      changed(now.key);
      if (cutOff) later(() => say(mine), RESTART_MS);
      else say(mine);
      return true;
    }

    return {
      supported,
      voices,
      read,
      stop: () => end(true),
      key: () => (now ? now.key : ''),
    };
  }

  return {
    RATE_MIN, RATE_MAX, RATE_STEP, RATE_DEFAULT, MAX_PIECE_CHARS, MAX_VOICE_NAME, CODE_NOTE, LINK_WORDS, IMAGE_WORDS, SAMPLE,
    RESTART_MS,
    spokenText, piecesOf, clampRate, settingsFrom, settingsText, rateLabel, pickVoice, voiceLabel, failureText, createReader,
  };
});
