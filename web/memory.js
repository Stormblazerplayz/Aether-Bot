// Memory: the notes a bot keeps, which a person can see, add, edit and delete in the bot editor. This file holds the rules
// the page checks while a person types, the sentences it says, and the shape of the requests it sends. They are the
// engine's own rules (src/tools.cpp), so the page tells a person a note is too long before the engine has to refuse it.
// The engine has the last word: it checks everything again. No page references: the same file runs under Node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AetherMemory = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // The limits of a bot's notes (src/tools.h): 30 notes, each up to 200 characters.
  const MAX_NOTES = 30;
  const MAX_NOTE = 200;

  // What the engine counts as a space (is_space_cp in src/util.cpp) and as a hidden character (is_hidden_cp in
  // src/messages.cpp). They are written as escapes on purpose: an invisible character in the source can get lost.
  const SPACES = String.raw`\t-\r\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000`;
  const SPACE_RUN = new RegExp('[' + SPACES + ']+', 'g');
  const SPACE_END = new RegExp('[' + SPACES + ']+$');
  const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;

  // collapse_spaces: every run of spaces and line breaks is one space, and the ends are trimmed.
  function collapse(raw) {
    return String(raw == null ? '' : raw).replace(SPACE_RUN, ' ').replace(/^ | $/g, '');
  }

  // clean_line with no limit, the way the engine reads what a person typed: collapsed, then control, zero-width and
  // text-direction characters are dropped, then the end is trimmed. Nothing is cut.
  function cleanNote(raw) {
    return collapse(raw).replace(HIDDEN, '').replace(SPACE_END, '');
  }

  // How many characters a text has. A character is one character whatever it takes in bytes (utf8_count).
  function sizeOf(text) {
    return [...String(text == null ? '' : text)].length;
  }

  // has_words: a note needs a letter, a digit, or any character that is not plain ASCII.
  function hasWords(text) {
    return /[0-9A-Za-z]|[^\u0000-\u007f]/.test(String(text == null ? '' : text));
  }

  // same_words: two notes are the same note when they only differ in spacing or in ASCII capitals.
  function sameWords(text) {
    return collapse(text).replace(/[A-Z]/g, (c) => c.toLowerCase());
  }

  // What the engine says. The page uses the same sentences, so a person reads one wording whichever side noticed.
  const SAYS = {
    empty: 'A note needs some words in it.',
    repeat: 'That note is already there.',
    other: 'Another note already says that.',
  };

  function tooLong(size) {
    return 'A note can have ' + MAX_NOTE + ' characters at most. This one has ' + size + '.';
  }

  function fullLine() {
    return 'The notes are full (' + MAX_NOTES + ' of ' + MAX_NOTES + '). Delete one first.';
  }

  // The notes as the bot uses them (bot_notes): only text counts, each is tidied and cut at 200 characters, empty ones
  // go, and the bot uses the first 30.
  function tidyList(raw) {
    const out = [];
    if (!Array.isArray(raw)) return out;
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const note = [...collapse(item).replace(HIDDEN, '')].slice(0, MAX_NOTE).join('').replace(SPACE_END, '');
      if (!note) continue;
      out.push(note);
      if (out.length >= MAX_NOTES) break;
    }
    return out;
  }

  // What a person typed, checked against the notes there are. at is the place of the note being edited, or -1 for a new
  // note. Returns the text the engine would keep and what is wrong with it ('' when nothing is). The order is the
  // engine's: no words, too long, no room, then a repeat. A note is never cut to fit: it is a problem to tell.
  function check(raw, notes, at) {
    const list = Array.isArray(notes) ? notes : [];
    const place = typeof at === 'number' ? at : -1;
    const text = cleanNote(raw);
    if (!hasWords(text)) return { text, problem: SAYS.empty };
    const size = sizeOf(text);
    if (size > MAX_NOTE) return { text, problem: tooLong(size) };
    if (place < 0 && list.length >= MAX_NOTES) return { text, problem: fullLine() };
    const words = sameWords(text);
    for (let i = 0; i < list.length; i += 1) {
      if (i === place || sameWords(list[i]) !== words) continue;
      return { text, problem: place < 0 ? SAYS.repeat : SAYS.other };
    }
    return { text, problem: '' };
  }

  // The little counter by a note being typed: how many characters it will have, and whether that is too many.
  function counter(raw) {
    const size = sizeOf(cleanNote(raw));
    return { size, label: size + ' / ' + MAX_NOTE, over: size > MAX_NOTE };
  }

  // The line beside the heading: how many notes there are.
  function countLine(count) {
    const n = Math.max(0, Math.floor(Number(count) || 0));
    if (n === 0) return 'No notes yet';
    if (n >= MAX_NOTES) return n + ' of ' + MAX_NOTES + ' notes, full';
    return n + ' of ' + MAX_NOTES + ' notes';
  }

  // The three requests, in the shape the engine reads (POST /api/bots/<id>/notes). Edit and delete send the place of the
  // note and the words it had when the person saw it, so a note that changed meanwhile is never hit by mistake.
  function addBody(text) {
    return { change: 'add', text: String(text) };
  }

  function editBody(index, was, text) {
    return { change: 'edit', index, was: String(was), text: String(text) };
  }

  function removeBody(index, was) {
    return { change: 'remove', index, was: String(was) };
  }

  return {
    MAX_NOTES, MAX_NOTE, SAYS, tooLong, fullLine, cleanNote, sizeOf, hasWords, sameWords, tidyList, check, counter,
    countLine, addBody, editBody, removeBody,
  };
});
