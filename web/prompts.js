// The words a bot is told, as the bot editor handles them: how big they are, whether the box still holds the default,
// which default belongs to the form as it stands, what to send when Save is pressed, and the one line that says what the
// words in the box will do. This file holds only those rules; the page (app.js) shows them and the engine (src/) decides
// what a bot is really told. No page references: the same file runs under Node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AetherPrompts = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // The most characters a bot's own words can have (src/config.h), and the sizes where the meter starts to say more.
  const MAX_CHARS = 20000;
  const LONG_CHARS = 12000; // about 3,000 tokens: read again with every message, so it costs time and money
  const NEAR_CHARS = 18000; // close enough to the limit that a paste may be cut off
  const CHARS_PER_TOKEN = 4; // the usual rule of thumb for English; the model's own count differs a little

  const text = (value) => String(value == null ? '' : value);

  // The same words? Line endings and the blank space around the edges do not count.
  function normalize(value) {
    return text(value).replace(/\r\n?/g, '\n').trim();
  }

  function sameText(a, b) {
    return normalize(a) === normalize(b);
  }

  // Characters the way the engine counts them: letters, not bytes, and not the two halves of an emoji.
  function countChars(value) {
    return [...text(value).replace(/\r\n?/g, '\n')].length;
  }

  // About how many tokens the words are: one for every four characters, rounded up. A guide to the size, not the
  // model's own count.
  function estimateTokens(value) {
    return Math.ceil(countChars(value) / CHARS_PER_TOKEN);
  }

  function withCommas(number) {
    return String(number).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  // What the meter under the box says, and how worried it looks (level: empty, ok, long, near or full).
  function sizeNote(value) {
    const chars = countChars(value);
    const tokens = estimateTokens(value);
    let level = 'ok';
    let tail = '';
    if (chars === 0) {
      level = 'empty';
    } else if (chars >= MAX_CHARS) {
      level = 'full';
      tail = 'That is the limit.';
    } else if (chars >= NEAR_CHARS) {
      level = 'near';
      tail = 'Close to the limit.';
    } else if (chars >= LONG_CHARS) {
      level = 'long';
      tail = 'Long words are read again with every message.';
    }
    const line = 'About ' + withCommas(tokens) + ' tokens · ' + withCommas(chars) + ' of ' + withCommas(MAX_CHARS) +
      ' characters';
    return { chars, tokens, max: MAX_CHARS, level, line, tail };
  }

  // The default words for the form as it stands. form: { builtin, lightning, role }. roles: the list the engine sends
  // ({ id, defaultInstructions } for each). shipped: the words Lightning itself follows (the engine's default for it).
  // Lightning follows what ships with Aether. A bot built on Lightning has none of its own: Lightning's way of working
  // is its base. Any other bot follows its role (an unknown role gets the helper's, as in the engine).
  function defaultFor(form, roles, shipped) {
    if (form && form.builtin === 'lightning') return text(shipped);
    if (form && form.lightning) return '';
    const list = Array.isArray(roles) ? roles : [];
    const named = form ? form.role : '';
    const found = list.find((r) => r && r.id === named) || list.find((r) => r && r.id === 'helper');
    return found && typeof found.defaultInstructions === 'string' ? found.defaultInstructions : '';
  }

  // The role or the Lightning switch just changed. A box that still holds the old default gets the new one; words the
  // person wrote or changed stay as they are.
  function swapBox(current, oldDefault, newDefault) {
    return sameText(current, oldDefault) ? text(newDefault) : text(current);
  }

  // What to send as the bot's "instructions": null when the box holds the default (the bot keeps following it, so it
  // gets better when Aether does); an empty string when the box holds only blank space (no words of its own); otherwise
  // the words as typed.
  function toSaved(value, defaultText) {
    if (sameText(value, defaultText)) return null;
    return normalize(value) === '' ? '' : text(value);
  }

  // What the box holds for a bot that was saved with these words (null means it follows the default).
  function toBox(saved, defaultText) {
    return typeof saved === 'string' ? saved : text(defaultText);
  }

  // The line under the box: whose words these are and what they will do. form is as for defaultFor; roleLabel is the
  // role's name for people ("Helper"). Returns { kind: 'default' | 'own' | 'empty', line }.
  function status(form, value, defaultText, roleLabel) {
    const own = normalize(value) !== '';
    const same = sameText(value, defaultText);
    const label = text(roleLabel) || 'Helper';
    const putBack = normalize(defaultText) !== '';
    if (form && form.builtin === 'lightning') {
      if (same) return { kind: 'default', line: 'These are the instructions that come with Aether. They get better when Aether does.' };
      if (own) return { kind: 'own', line: 'Your own words. Reset to default puts back the ones that come with Aether.' };
      return {
        kind: 'empty',
        line: 'No words of its own, only the rules every bot follows. Reset to default puts back the ones that come with Aether.',
      };
    }
    if (form && form.lightning) {
      if (!own) return { kind: 'empty', line: "Just Lightning's way of working, nothing added." };
      return { kind: 'own', line: "Added after Lightning's way of working. Where they differ, these words win." };
    }
    if (putBack) {
      if (same) return { kind: 'default', line: 'The default for the ' + label + ' role. It gets better when Aether does.' };
      const back = ' Reset to default puts back the default for the ' + label + ' role.';
      if (own) return { kind: 'own', line: 'Your own words.' + back };
      return { kind: 'empty', line: 'No words of its own, only the rules every bot follows.' + back };
    }
    if (own) return { kind: 'own', line: 'Your own words.' };
    return { kind: 'empty', line: 'Plain Claude, plus the rules every bot follows.' };
  }

  return {
    MAX_CHARS, LONG_CHARS, NEAR_CHARS, CHARS_PER_TOKEN, normalize, sameText, countChars, estimateTokens, withCommas,
    sizeNote, defaultFor, swapBox, toSaved, toBox, status,
  };
});
