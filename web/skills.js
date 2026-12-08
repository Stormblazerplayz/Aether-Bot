// Skills: saved steps a bot follows when a request fits them. This file holds the rules the page checks while a person
// types, the sentences it says, and the way a bot's or a chat's skills are turned on and off. They mirror the engine's
// own rules (src/skills.cpp and src/app.cpp), so the page can say what is wrong before the engine has to refuse it.
// The engine has the last word: it checks everything again. No page references: the same file runs under Node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AetherSkills = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // The limits (src/skills.h): 30 skills in the library, 40 characters for a name, 2000 for the steps, 3 turned on for a
  // chat and 6 for a bot.
  const MAX_SKILLS = 30;
  const MAX_NAME = 40;
  const MAX_TEXT = 2000;
  const MAX_CHAT = 3;
  const MAX_BOT = 6;

  // The spaces and the hidden characters the engine drops (is_space_cp, is_hidden_cp). Written as escapes on purpose:
  // an invisible character typed into the source can get lost.
  const SPACES = '\\t-\\r\\u001c-\\u0020\\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
  const SPACE_RUN = new RegExp('[' + SPACES + ']+', 'g');
  const HIDDEN = new RegExp(
    '[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2066-\\u2069\\ufeff]', 'g');

  function text(raw) {
    return String(raw == null ? '' : raw);
  }

  function sizeOf(value) {
    return [...text(value)].length;
  }

  // A name as the library keeps it: one line, single spaces, no hidden characters, at most MAX_NAME characters.
  function cleanName(raw) {
    const line = text(raw).replace(SPACE_RUN, ' ').replace(HIDDEN, '').replace(/^ | $/g, '');
    return [...line].slice(0, MAX_NAME).join('').replace(/ $/, '');
  }

  // The steps as the library keeps them: line breaks made plain, hidden characters dropped, spaces at the end of a line
  // gone, and a run of blank lines made one blank line. Tabs are kept.
  function cleanText(raw) {
    const plain = text(raw).replace(/\r\n?/g, '\n').replace(HIDDEN, '');
    const lines = plain.split('\n').map((line) => line.replace(/[ \t ]+$/, ''));
    let out = '';
    let gap = ''; // the break before the next line: a blank line when a run of blank lines came before it
    for (const line of lines) {
      if (line === '') {
        if (out) gap = '\n\n';
        continue;
      }
      if (out) out += gap || '\n';
      out += line;
      gap = '';
    }
    return out.replace(/^[ \t]+/, '');
  }

  // Two names are the same when they match in capitals and spacing (same_words in the engine).
  function sameName(a, b) {
    return cleanName(a).toLowerCase() === cleanName(b).toLowerCase();
  }

  // The reason a skill cannot be kept, worded as the engine words it, or '' when it can. library is the skills as the
  // page has them; editingId is the skill being changed, or '' for a new one.
  function problemWith(name, steps, library, editingId) {
    const clean = cleanName(name);
    if (!clean) return 'Give the skill a name.';
    const words = cleanText(steps);
    if (!words) return 'Write what the bot should do when it uses this skill.';
    if (sizeOf(words) > MAX_TEXT) return 'What the bot should do can be up to ' + MAX_TEXT + ' characters.';
    const taken = (library || []).find((skill) => skill.id !== editingId && sameName(skill.name, clean));
    if (taken) return 'There is already a skill called "' + taken.name + '".';
    if (!editingId && (library || []).length >= MAX_SKILLS) {
      return 'The library has ' + MAX_SKILLS + ' skills, which is the most. Delete one first.';
    }
    return '';
  }

  // "2 of 6" for a bot or a chat, "4 of 30" for the library.
  function countLine(count, limit) {
    return count + ' of ' + limit;
  }

  // Turns a skill on or off in a list of ids. On is refused when the list is full, and the list is then kept as it was.
  // kind is 'bot' or 'chat', only so the sentence says which.
  function toggle(ids, id, on, kind) {
    const list = (ids || []).filter((item) => item !== id);
    if (!on) return { ids: list, problem: '' };
    const limit = kind === 'chat' ? MAX_CHAT : MAX_BOT;
    if (list.length >= limit) {
      const who = kind === 'chat' ? 'A chat' : 'A bot';
      return { ids: ids || [], problem: who + ' can have up to ' + limit + ' skills turned on.' };
    }
    return { ids: list.concat([id]), problem: '' };
  }

  // The ids that are still in the library, in the order given, with repeats left out.
  function onlyKnown(ids, library) {
    const known = new Set((library || []).map((skill) => skill.id));
    const seen = new Set();
    const out = [];
    for (const id of ids || []) {
      if (known.has(id) && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  }

  // What a library row shows under the name: the first line of the steps, cut to 90 characters.
  function previewOf(steps) {
    const first = cleanText(steps).split('\n').find((line) => line.trim() !== '') || '';
    const chars = [...first];
    return chars.length > 90 ? chars.slice(0, 89).join('') + '…' : first;
  }

  // ---- the "/" menu: a message box that holds a slash and a word turns the library into a menu.
  // Capitals, spaces and hyphens do not matter when a word is looked for: "/weekly-rep" finds "Weekly report".
  function squash(raw) {
    return text(raw).toLowerCase().replace(/[\s_-]+/g, '');
  }

  // The word typed after the slash ('' for a lone slash), or null when the box is not asking for the menu. A space or a
  // second slash ends it, so a path such as "/usr/bin" or a sentence that starts with a slash stays plain text.
  function slashWord(value) {
    const found = /^\/([^\s/]*)$/.exec(text(value));
    return found ? found[1] : null;
  }

  // The skills whose names hold the word, in the library's order. No word lists them all.
  function matching(library, word) {
    const wanted = squash(word);
    return (library || []).filter((skill) => !wanted || squash(skill.name).includes(wanted));
  }

  // ---- a reply kept as a skill
  // A name for a skill made from a reply: the chat's title as the library keeps names, made different from the names
  // already there ("Weekly report 2"). A chat with no title gets "Saved reply".
  function nameFromReply(title, library) {
    const base = cleanName(title) || 'Saved reply';
    const names = library || [];
    let name = base;
    for (let n = 2; names.some((skill) => sameName(skill.name, name)); n += 1) {
      const tail = ' ' + n;
      name = cleanName([...base].slice(0, MAX_NAME - tail.length).join('') + tail);
    }
    return name;
  }

  // The steps for a skill made from a reply: the reply as the library keeps text, cut to the most a skill can hold. The
  // cut is made at a space or a line break when there is one in the last 100 characters, so a word is not split.
  // cut says whether anything was left off, so the page can say so.
  function stepsFromReply(reply) {
    const clean = cleanText(reply);
    const chars = [...clean];
    if (chars.length <= MAX_TEXT) return { text: clean, cut: false };
    let head = chars.slice(0, MAX_TEXT);
    for (let i = head.length - 1; i >= head.length - 100; i -= 1) {
      if (/\s/.test(head[i])) {
        head = head.slice(0, i);
        break;
      }
    }
    return { text: cleanText(head.join('')), cut: true };
  }

  return {
    MAX_SKILLS,
    MAX_NAME,
    MAX_TEXT,
    MAX_CHAT,
    MAX_BOT,
    cleanName,
    cleanText,
    sizeOf,
    sameName,
    problemWith,
    countLine,
    toggle,
    onlyKnown,
    previewOf,
    slashWord,
    matching,
    nameFromReply,
    stepsFromReply,
  };
});
