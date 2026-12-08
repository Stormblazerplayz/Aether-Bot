// The search box that Ctrl+K opens, and what goes with it: copying a chat as plain text, and finding the message a
// person can still change. This file holds only the rules (what a search matches, in what order, which letters are
// marked, what a chat looks like as text, which message can be edited); the page (app.js) shows them and does what a
// chosen row says. No page references: the same file runs under Node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AetherPalette = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_SHOWN = 50; // rows the box lists at once; the rest is reached by typing more letters
  const MAX_QUERY = 80; // letters of a search that are read
  const RECENT_CHATS = 6; // chats listed before anything is typed; typing searches all of them
  const PAGE_ROWS = 8; // rows that PageDown and PageUp go along

  // What kind of thing a row is: the small word on its right.
  const KINDS = { action: 'Action', settings: 'Settings', bot: 'Bot', team: 'Team', chat: 'Chat' };

  // The Settings tabs a row can open: the id of the tab on the page (data-tab in index.html, a test compares them), the
  // words the row shows, and other words that find it.
  const TABS = [
    { tab: 'claude', label: 'Claude key', keys: ['anthropic', 'api key', 'save key', 'test key', 'forget key'] },
    { tab: 'local', label: 'Local AI', keys: ['ollama', 'models', 'free up memory', 'claude limit'] },
    { tab: 'tools', label: 'Bot tools', keys: ['web', 'open web pages', 'files', 'run tests', 'desktop notices'] },
    { tab: 'console', label: 'Console', keys: ['console agent', 'agent', 'environment', 'find my agents'] },
    { tab: 'sound', label: 'Sound', keys: ['sounds', 'volume', 'mute', 'voice', 'read aloud', 'speed'] },
    { tab: 'skills', label: 'Skills', keys: ['saved steps', 'add skill', 'slash'] },
    { tab: 'routines', label: 'Routines', keys: ['schedule', 'every day', 'minutes', 'add routine'] },
    { tab: 'updates', label: 'Updates', keys: ['check for updates', 'restart to update', 'what is new', 'version'] },
  ];

  // The keys that work on the page, for the list the box can show. Every line is a key the page really answers.
  // either: the keys are two ways to do the same thing (the others are pressed together).
  // needs: the line is true only while the page has this ('skills': at least one saved skill, since the "/" menu opens for
  //   nothing else). without: the words for a line that stays when what it needs is missing, in fewer words.
  // shortcutsFor makes the list for the page as it is now.
  const SHORTCUTS = [
    { keys: ['Ctrl', 'K'], what: 'Open the search box' },
    { keys: ['Enter'], what: 'Send your message, or open the row chosen in the search box' },
    { keys: ['Shift', 'Enter'], what: 'Start a new line in your message' },
    { keys: ['/'], needs: 'skills', what: 'At the start of a message: pick skills for this chat' },
    { keys: ['↑', '↓'], either: true, needs: 'skills', what: 'Move along the rows of the search box or the skills menu',
      without: 'Move along the rows of the search box' },
    { keys: ['Esc'], what: 'Close the box, panel or menu that is on top' },
  ];

  const clean = (text) => String(text == null ? '' : text).replace(/\s+/g, ' ').trim();

  // ---- reading letters the same way on both sides of a search: no capitals, no accents, one space between words.
  // text is the folded string; back[k] is where the character that gave letter k starts in the original, and the last
  // entry is where the last letter ends, so a range of the folded text maps to a range of the real one.
  const SPACE = /\s/;
  const MARKS = /[̀-ͯ]/g;

  function fold(value) {
    const source = String(value == null ? '' : value);
    let text = '';
    const back = [];
    let at = 0;
    let end = 0;
    for (const ch of source) {
      if (SPACE.test(ch)) {
        if (text !== '' && text[text.length - 1] !== ' ') {
          text += ' ';
          back.push(at);
        }
      } else {
        const piece = ch.normalize('NFD').replace(MARKS, '').toLowerCase();
        for (let k = 0; k < piece.length; k += 1) back.push(at);
        text += piece;
        end = at + ch.length;
      }
      at += ch.length;
    }
    if (text[text.length - 1] === ' ') {
      text = text.slice(0, -1);
      back.pop();
    }
    back.push(end);
    return { text, back };
  }

  function readQuery(value) {
    const text = fold(String(value == null ? '' : value).slice(0, MAX_QUERY * 4)).text.slice(0, MAX_QUERY).trim();
    return { q: text, words: text ? text.split(' ') : [] };
  }

  const LETTER = /[\p{L}\p{N}]/u;
  const wordStart = (text, at) => at === 0 || !LETTER.test(text[at - 1]);

  // Ranges as [start, end) pairs, sorted, with the ones that touch put together.
  function merge(marks) {
    const sorted = marks.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const out = [];
    for (const mark of sorted) {
      const last = out[out.length - 1];
      if (last && mark[0] <= last[1]) last[1] = Math.max(last[1], mark[1]);
      else out.push([mark[0], mark[1]]);
    }
    return out;
  }

  // ---- how well one text answers a search. Higher is better; null is no match. The steps, best first:
  //   the whole text 1000 > starts with it 900 > a word starts with it 700 (a little less the later it is) > it is
  //   inside a word 500 (the same) > every word of the search is in the text 400 and 10 more for each that starts a
  //   word > the letters come in order (fuzzy) 300 and a little less the more they are spread out.
  // Two texts in the same step keep the order they were given in, so the newest chat stays ahead of an older one.
  function allWords(text, words) {
    const marks = [];
    let bonus = 0;
    for (const word of words) {
      let found = -1;
      for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
        if (wordStart(text, at)) {
          found = at;
          bonus += 10;
          break;
        }
        if (found === -1) found = at;
      }
      if (found === -1) return null;
      marks.push([found, found + word.length]);
    }
    return { score: 400 + bonus, marks: merge(marks) };
  }

  // The letters of the search in order, anywhere in the text, when they sit close enough to be a typo or a shorthand.
  function inOrder(text, q) {
    if (q.length < 2 || q.length > 24) return null;
    const marks = [];
    let from = 0;
    let first = -1;
    for (const ch of q) {
      const at = text.indexOf(ch, from);
      if (at === -1) return null;
      if (first === -1) first = at;
      marks.push([at, at + ch.length]);
      from = at + ch.length;
    }
    const span = from - first;
    if (span > q.length * 3 + 6) return null;
    return { score: 300 - (span - q.length), marks: merge(marks) };
  }

  function scoreText(text, query, fuzzy) {
    const { q, words } = query;
    if (!text || !q) return null;
    if (text === q) return { score: 1000, marks: [[0, text.length]] };
    if (text.startsWith(q)) return { score: 900, marks: [[0, q.length]] };
    let inside = -1;
    for (let at = text.indexOf(q); at !== -1; at = text.indexOf(q, at + 1)) {
      if (wordStart(text, at)) return { score: 700 - Math.min(at, 100) / 2, marks: [[at, at + q.length]] };
      if (inside === -1) inside = at;
    }
    if (inside !== -1) return { score: 500 - Math.min(inside, 100) / 2, marks: [[inside, inside + q.length]] };
    if (words.length > 1) return allWords(text, words);
    return fuzzy ? inOrder(text, q) : null;
  }

  // A range of the folded text, as a range of the text it came from.
  function original(marks, back) {
    return marks.map(([start, end]) => {
      let next = end;
      while (next < back.length - 1 && back[next] === back[end - 1]) next += 1;
      return [back[start], back[next]];
    });
  }

  // ---- rows. A row is {id, kind, label, hint, keys, boost}: label is what is shown and searched, hint is the grey line
  // after it, keys are other words that find the row, and boost (0 to 40) puts a row ahead of another that matches as well.
  const usable = (item) => !!item && typeof item === 'object' && typeof item.id === 'string' && item.id !== '' &&
    typeof item.label === 'string' && item.label.trim() !== '';

  const boostOf = (item) => (typeof item.boost === 'number' && Number.isFinite(item.boost) ? Math.max(0, Math.min(item.boost, 40)) : 0);

  // The folded copy of a row's words, made once: a search is read again at every key press.
  const folded = new WeakMap();
  function foldedOf(item) {
    let found = folded.get(item);
    if (!found) {
      const keys = Array.isArray(item.keys) ? item.keys.filter((k) => typeof k === 'string' && k.trim() !== '') : [];
      found = {
        label: fold(item.label),
        hint: typeof item.hint === 'string' ? fold(item.hint).text : '',
        keys: keys.map((k) => ({ text: fold(k).text, shown: clean(k) })),
      };
      folded.set(item, found);
    }
    return found;
  }

  // The label counts in full; another word that finds the row counts 60 in 100 of what the same match in the label would,
  // and the grey line 40 in 100. The letters marked are the label's, and only when the label is what matched. via is the
  // other word that found the row, so the page can say why a row came up.
  const KEY_WEIGHT = 60;
  const HINT_WEIGHT = 40;

  function scoreItem(item, query) {
    const words = foldedOf(item);
    const label = scoreText(words.label.text, query, true);
    let score = label ? label.score : -1;
    let marks = label ? original(label.marks, words.label.back) : [];
    let via = '';
    for (const key of words.keys) {
      const hit = scoreText(key.text, query, false);
      if (hit && (hit.score * KEY_WEIGHT) / 100 > score) {
        score = (hit.score * KEY_WEIGHT) / 100;
        marks = [];
        via = key.shown;
      }
    }
    if (words.hint) {
      const hit = scoreText(words.hint, query, false);
      if (hit && (hit.score * HINT_WEIGHT) / 100 > score) {
        score = (hit.score * HINT_WEIGHT) / 100;
        marks = [];
        via = '';
      }
    }
    return score < 0 ? null : { score, marks, via };
  }

  // The rows a search finds, best first, at most `limit` of them (MAX_SHOWN when it is not given), and how many rows
  // matched in all. With nothing typed, every row matches and the order is the one the rows were given in.
  function rank(items, query, limit) {
    const max = Number.isInteger(limit) && limit > 0 ? limit : MAX_SHOWN;
    const list = (Array.isArray(items) ? items : []).filter(usable);
    const read = readQuery(query);
    if (!read.q) return { rows: list.slice(0, max).map((item) => ({ item, score: 0, marks: [], via: '' })), total: list.length };
    const found = [];
    list.forEach((item, order) => {
      const hit = scoreItem(item, read);
      if (hit) found.push({ item, score: hit.score + boostOf(item), marks: hit.marks, via: hit.via, order });
    });
    found.sort((a, b) => b.score - a.score || a.order - b.order);
    return { rows: found.slice(0, max).map(({ item, score, marks, via }) => ({ item, score, marks, via })), total: found.length };
  }

  // A label cut into the part that matched and the parts around it, for the page to show with the match marked.
  function segments(label, marks) {
    const text = String(label == null ? '' : label);
    const ranges = (Array.isArray(marks) ? marks : []).filter((m) => Array.isArray(m) && Number.isFinite(m[0]) && Number.isFinite(m[1]));
    const out = [];
    let at = 0;
    for (const [from, to] of merge(ranges)) {
      const start = Math.max(at, Math.min(from, text.length));
      const end = Math.min(to, text.length);
      if (end <= start) continue;
      if (start > at) out.push({ text: text.slice(at, start), hit: false });
      out.push({ text: text.slice(start, end), hit: true });
      at = end;
    }
    if (at < text.length) out.push({ text: text.slice(at), hit: false });
    return out;
  }

  // The row an arrow key moves to: one past the end comes back to the start. With no row chosen yet, Down goes to the
  // first and Up to the last. -1 when there are no rows.
  function move(at, delta, count) {
    if (!(count > 0)) return -1;
    const step = Number.isInteger(delta) ? delta : 0;
    if (!Number.isInteger(at) || at < 0 || at >= count) return step < 0 ? count - 1 : 0;
    return (((at + step) % count) + count) % count;
  }

  // PageDown and PageUp: a longer step that stops at the first and the last row instead of coming round.
  function jump(at, delta, count) {
    if (!(count > 0)) return -1;
    const step = Number.isInteger(delta) ? delta : 0;
    if (!Number.isInteger(at) || at < 0 || at >= count) return step < 0 ? count - 1 : 0;
    return Math.max(0, Math.min(count - 1, at + step));
  }

  // How long ago a time was, in a few words.
  function ago(iso, now) {
    const then = Date.parse(iso);
    if (!Number.isFinite(then)) return '';
    const seconds = Math.max(0, Math.round(((typeof now === 'number' ? now : Date.now()) - then) / 1000));
    if (seconds < 60) return 'just now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return minutes + ' min ago';
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + (hours === 1 ? ' hour ago' : ' hours ago');
    const days = Math.floor(hours / 24);
    if (days === 1) return 'yesterday';
    if (days < 31) return days + ' days ago';
    if (days < 360) {
      const months = Math.floor(days / 30);
      return months + (months === 1 ? ' month ago' : ' months ago');
    }
    const years = Math.floor(days / 365) || 1;
    return years + (years === 1 ? ' year ago' : ' years ago');
  }

  // ---- the rows the page offers
  // ctx: who (the bot or team on screen), busy (a reply is being written), canCopy, canEdit, canRegenerate.
  function commands(ctx) {
    const c = ctx && typeof ctx === 'object' ? ctx : {};
    const who = clean(c.who);
    const out = [];
    const add = (id, kind, label, hint, keys, boost) => out.push({ id, kind, label, hint, keys, boost });
    if (c.busy) add('stop', 'action', 'Stop the reply', who ? who + ' is answering' : '', ['cancel', 'halt'], 40);
    add('new-chat', 'action', 'New chat', who ? 'with ' + who : '', ['start', 'clean page', 'fresh'], 30);
    if (c.canCopy) add('copy-chat', 'action', 'Copy this chat', 'as plain text', ['transcript', 'clipboard', 'export'], 30);
    if (c.canEdit) add('edit-last', 'action', 'Edit my last message', 'and answer it again', ['change', 'rewrite', 'resend', 'fix'], 30);
    if (c.canRegenerate) add('regenerate', 'action', 'Regenerate the last reply', '', ['answer again', 'retry', 'redo'], 30);
    add('new-bot', 'action', 'New bot', '', ['create', 'add'], 20);
    add('new-team', 'action', 'New team', '', ['create', 'add'], 20);
    add('shortcuts', 'action', 'Keyboard shortcuts', 'the keys that work here', ['keys', 'hotkeys', 'help'], 20);
    for (const tab of TABS) add('settings:' + tab.tab, 'settings', 'Settings: ' + tab.label, '', ['preferences', 'options'].concat(tab.keys), 10);
    return out;
  }

  // The tab a settings row opens, or '' when the id is not one of them.
  function tabOf(id) {
    const tab = typeof id === 'string' && id.startsWith('settings:') ? id.slice(9) : '';
    return TABS.some((t) => t.tab === tab) ? tab : '';
  }

  function itemsOf(list, make) {
    const out = [];
    for (const entry of Array.isArray(list) ? list : []) {
      if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || entry.id === '') continue;
      out.push(make(entry));
    }
    return out;
  }

  // detail(bot) is the grey line after a bot's name (the model it uses, say).
  function botItems(bots, detail) {
    return itemsOf(bots, (bot) => ({
      id: 'bot:' + bot.id, kind: 'bot', label: clean(bot.name) || 'Bot', hint: clean(typeof detail === 'function' ? detail(bot) : ''), keys: [], boost: 0,
    }));
  }

  function teamItems(teams, detail) {
    return itemsOf(teams, (team) => ({
      id: 'team:' + team.id, kind: 'team', label: clean(team.name) || 'Team', hint: clean(typeof detail === 'function' ? detail(team) : ''), keys: [], boost: 0,
    }));
  }

  // The chats of every bot and team, in the order given (the engine lists the newest first). owner(chat) names the bot
  // or team the chat belongs to.
  function chatItems(chats, owner, now) {
    return itemsOf(chats, (chat) => {
      const hint = [clean(typeof owner === 'function' ? owner(chat) : ''), ago(chat.updated, now)].filter(Boolean).join(' · ');
      return { id: 'chat:' + chat.id, kind: 'chat', label: clean(chat.title) || 'New chat', hint, keys: [], boost: 0 };
    });
  }

  // The rows the box lists for what is typed. parts: { commands, bots, teams, chats }, the lists the builders above made.
  // Rows that match equally keep this order: the actions, the chats (newest first), the bots, the teams, then the Settings
  // pages. Before anything is typed only the newest few chats are listed, so the bots and the Settings pages are not
  // pushed out of the list; typing searches every chat.
  function view(parts, query, limit) {
    const p = parts && typeof parts === 'object' ? parts : {};
    const list = (key) => (Array.isArray(p[key]) ? p[key] : []);
    const commands = list('commands');
    const chats = readQuery(query).q ? list('chats') : list('chats').slice(0, RECENT_CHATS);
    const rows = [].concat(
      commands.filter((c) => !c || c.kind !== 'settings'), chats, list('bots'), list('teams'),
      commands.filter((c) => c && c.kind === 'settings'),
    );
    return rank(rows, query, limit);
  }

  const withCommas = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

  // The line under the rows, and what a screen reader hears when the rows change. count rows are shown out of total that
  // matched; typed is whether anything was typed.
  function status(count, total, typed) {
    const shown = Number.isInteger(count) && count > 0 ? count : 0;
    const all = Number.isInteger(total) && total > shown ? total : shown;
    if (!shown) return typed ? 'Nothing matches.' : 'Nothing to show yet.';
    if (all > shown) return 'Showing ' + withCommas(shown) + ' of ' + withCommas(all) + '. Type more letters to narrow them.';
    return withCommas(shown) + (shown === 1 ? ' result.' : ' results.');
  }

  // ---- copy a chat: the words of it as plain text, the person's and the bot's
  // names: you (what the person is called here), bot (the bot on screen), byId(id) (the name of a teammate, or '').
  // What is hidden (the hello of a new bot, the rounds of a timed run) is left out, and so is a reply with no words.
  function chatText(chat, names) {
    const messages = chat && Array.isArray(chat.messages) ? chat.messages : [];
    const n = names && typeof names === 'object' ? names : {};
    const blocks = [];
    for (const m of messages) {
      if (!m || typeof m !== 'object' || m.hidden) continue;
      let who = '';
      if (m.role === 'user') who = clean(n.you) || 'You';
      else if (m.role === 'assistant') {
        // A teammate that is gone is still a teammate: the answer is not the lead's, and it carries the name it was given
        // (from_name), which is what the thread shows for it too.
        who = m.from ? (typeof n.byId === 'function' && clean(n.byId(m.from))) || clean(m.from_name) || 'Teammate' : clean(n.bot) || 'Assistant';
      } else continue;
      const lines = [];
      const text = typeof m.text === 'string' ? m.text.trim() : '';
      if (text) lines.push(text);
      if (m.role === 'user' && Array.isArray(m.attachments)) {
        for (const a of m.attachments) lines.push('[Picture: ' + ((a && clean(a.name)) || 'image') + ']');
      }
      if (!lines.length) continue;
      if (m.role === 'assistant' && m.stopped) lines.push('[Stopped]');
      blocks.push(who + ':\n' + lines.join('\n'));
    }
    if (!blocks.length) return '';
    const title = chat && typeof chat.title === 'string' && clean(chat.title) ? clean(chat.title) : 'Chat';
    return title + '\n\n' + blocks.join('\n\n') + '\n';
  }

  // ---- edit and regenerate
  // The place of the message the person can edit: their last one, when no reply is being written. Hidden messages and
  // the replies after it do not count, and the copy of a message that is still on its way to the engine is not saved yet.
  function editable(messages, busy) {
    if (busy || !Array.isArray(messages)) return -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (!m || typeof m !== 'object' || m.hidden) continue;
      if (m.role === 'user') return typeof m.id === 'string' && m.id !== '' && m.id !== 'local' ? i : -1;
    }
    return -1;
  }

  // Whether the last reply can be made again: the same rule as the Regenerate button (a teammate's answer is kept).
  function canRegenerate(messages, busy) {
    if (busy || !Array.isArray(messages) || !messages.length) return false;
    const last = messages[messages.length - 1];
    return !!last && typeof last === 'object' && last.role === 'assistant' && !last.from;
  }

  // The lines of SHORTCUTS that are true on this page now, as { keys, what } (and either: true when the keys are alternatives),
  // in the order of the list. info.skills is how many skills are saved: with none, the "/" line is left out and the arrow keys
  // line does not speak of the skills menu. Anything but a number above zero (a missing info, a word) counts as none. The
  // lines are copies, so a caller that changes one does not change the list.
  function shortcutsFor(info) {
    const have = { skills: !!info && typeof info === 'object' && Number.isFinite(info.skills) && info.skills > 0 };
    const lines = [];
    for (const line of SHORTCUTS) {
      const there = !line.needs || have[line.needs] === true;
      const what = there ? line.what : line.without;
      if (!what) continue; // missing what it needs, and no shorter words for it: the line is not listed
      const entry = { keys: line.keys.slice(), what };
      if (line.either) entry.either = true;
      lines.push(entry);
    }
    return lines;
  }

  // Whether a key press is the K of Ctrl+K: the letter itself, or the key that has K on a US keyboard when the layout puts
  // no Latin letter on it (Russian, Greek, Hebrew, Arabic...), so the shortcut works on those keyboards too. A layout that
  // puts another Latin letter there keeps its own letter (Dvorak has T on that key; its K is somewhere else).
  function isKKey(event) {
    if (!event || typeof event !== 'object') return false;
    const key = String(event.key).toLowerCase();
    return key === 'k' || (event.code === 'KeyK' && !/^[a-z]$/.test(key));
  }

  return {
    MAX_SHOWN, MAX_QUERY, RECENT_CHATS, PAGE_ROWS, KINDS, TABS, SHORTCUTS,
    fold, rank, view, status, segments, move, jump, ago, commands, tabOf, botItems, teamItems, chatItems, chatText, editable,
    canRegenerate, shortcutsFor, isKKey,
  };
});
