/* Aether research helpers: the Think and Search switches, and the checks the page makes on what a reply shows besides
 * its words: a summary of the bot's thinking, the web searches it made, and the pages it found or cited.
 * The rules are the server's (clean_source and source_host in src/messages.cpp, the limits in src/config.h), so a chat
 * file that was edited by hand cannot put an unsafe link or a huge block on the screen. Plain browser JavaScript;
 * tests/test_research.js loads this file in Node too.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.AetherResearch = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_THOUGHT_CHARS = 20000; // the longest thinking summary kept (kMaxThoughtChars)
  const MAX_QUERIES = 6; // searches shown for one reply (kMaxSearchQueries)
  const MAX_QUERY_CHARS = 200; // letters of one search (kMaxSearchQueryChars)
  const MAX_SOURCES = 10; // pages shown for one reply (kMaxSources)
  const MAX_URL_BYTES = 2000; // the longest page address, in bytes (kMaxSourceUrlChars)
  const MAX_TITLE_CHARS = 160; // letters of a page title (kMaxSourceTitleChars)
  const MAX_TIP_URL = 200; // letters of a page address shown in a tooltip
  const MAX_THOUGHT_MS = 24 * 60 * 60 * 1000; // a thinking time above a day cannot be right

  const REASONS = {
    local: 'A model on this PC cannot think out loud or search the web. Pick a Claude model to use this.',
    console: 'A bot that answers through the Console cannot think out loud or search the web.',
  };
  // The same two reasons in a few words: the line that stands beside the switches.
  const SHORT_REASONS = {
    local: 'Needs a Claude model',
    console: 'Not for Console bots',
  };
  const PAUSE_NOTE = 'The search paused before the answer was finished. Send "continue" for the rest.';
  // The advice under a refused request that carried Think or Search.
  const REFUSED_HINT = 'Think or Search may not work with this model. Try turning it off under the text box.';
  // Claude's usage limit: the errors that are one ('rate' after the retries, 'credits' for an empty balance or a
  // spending limit), and who answered in its place (src/fallback.h).
  const LIMIT_KINDS = ['rate', 'credits'];
  // The errors with a button that goes to where they are mended: the words on it and the Settings tab it opens.
  const KEY_ACTION = { label: 'Open key settings', tab: 'claude' };
  const LOCAL_ACTION = { label: 'Open Local AI settings', tab: 'local' };
  const ERROR_ACTIONS = {
    auth: KEY_ACTION, forbidden: KEY_ACTION,
    local_off: LOCAL_ACTION, local_missing: LOCAL_ACTION, local_memory: LOCAL_ACTION, local: LOCAL_ACTION,
  };
  const FELL_BACK_WHY = { rate: 'Claude is too busy', credits: 'Claude is out of credits' };
  const MAX_MODEL_CHARS = 80;
  const MAX_NOTE_CHARS = 200;
  const LIMIT_LEAD = 'A model on this PC could carry on while the limit lasts. ';
  const LIMIT_TURN_ON = 'Turn that on in Settings, under Local AI.';
  const FALLBACK_OFF = "Off. When Claude's limit is reached, replies stop until it is over.";

  // ---- text, tidied the way the server tidies it (messages.cpp: collapse_spaces, visible_only, utf8_prefix, rtrim)
  function isSpace(cp) {
    return (cp >= 0x09 && cp <= 0x0d) || (cp >= 0x1c && cp <= 0x20) || cp === 0x85 || cp === 0xa0 || cp === 0x1680 ||
      (cp >= 0x2000 && cp <= 0x200a) || cp === 0x2028 || cp === 0x2029 || cp === 0x202f || cp === 0x205f ||
      cp === 0x3000;
  }

  // Control, zero-width and text-direction characters. A lone half of a surrogate pair is as broken as invalid UTF-8.
  function isHidden(cp) {
    return cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || (cp >= 0x200b && cp <= 0x200f) ||
      (cp >= 0x2028 && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069) || cp === 0xfeff ||
      (cp >= 0xd800 && cp <= 0xdfff);
  }

  // One line of at most max letters: runs of spaces become one space, invisible characters go, the end is trimmed.
  // It reads the text a letter at a time and stops once it has enough, so a huge text costs no more than a short one.
  function cleanLine(value, max) {
    if (typeof value !== 'string' || !(max > 0)) return '';
    const line = [];
    let seen = false; // a letter that is not a space has come
    let pending = false; // a space is waiting for the next letter
    for (const ch of value) {
      const cp = ch.codePointAt(0);
      if (isSpace(cp)) {
        pending = seen;
        continue;
      }
      seen = true;
      if (pending) {
        line.push(' ');
        pending = false;
      }
      if (!isHidden(cp)) line.push(ch);
      if (line.length >= max) break;
    }
    while (line.length > max) line.pop(); // the pending space and the letter after it can come to one over
    while (line.length && line[line.length - 1] === ' ') line.pop();
    return line.join('');
  }

  // The text without the spaces at both ends (the server's spaces, which include the no-break and wide ones).
  function trimSpaces(value) {
    const all = Array.from(value);
    let start = 0;
    let end = all.length;
    while (start < end && isSpace(all[start].codePointAt(0))) start += 1;
    while (end > start && isSpace(all[end - 1].codePointAt(0))) end -= 1;
    return all.slice(start, end).join('');
  }

  // The size of the text in UTF-8, or -1 when it is not valid text (a lone half of a surrogate pair).
  function utf8Bytes(value) {
    let bytes = 0;
    for (const ch of value) {
      const cp = ch.codePointAt(0);
      if (cp >= 0xd800 && cp <= 0xdfff) return -1;
      bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    }
    return bytes;
  }

  // Capital letters A to Z become small ones, and nothing else changes (as on the server).
  function asciiLower(text) {
    return text.replace(/[A-Z]/g, (c) => c.toLowerCase());
  }

  // ---- pages
  // The name of the site in a page address: lower case, no port, no leading "www." (but "www.com" is a name of its own).
  function hostOf(url) {
    const text = typeof url === 'string' ? url : '';
    let start = text.indexOf('://');
    start = start === -1 ? 0 : start + 3;
    let end = text.length;
    for (let i = start; i < text.length; i += 1) {
      if (text[i] === '/' || text[i] === '?' || text[i] === '#') {
        end = i;
        break;
      }
    }
    let host = asciiLower(text.slice(start, end));
    if (host.charAt(0) === '[') {
      const close = host.indexOf(']'); // an IPv6 address: the port, if any, comes after the bracket
      if (close !== -1) host = host.slice(0, close + 1);
    } else {
      const colon = host.lastIndexOf(':');
      if (colon !== -1) host = host.slice(0, colon);
    }
    if (host.slice(0, 4) === 'www.' && host.indexOf('.', 4) !== -1) host = host.slice(4);
    return host;
  }

  // The address as it may be opened, or '' when it may not: web addresses only, at most 2000 bytes, no space, quote,
  // angle bracket, backslash or control character, no name@ in front of the site, and a site name.
  function safeUrl(value) {
    if (typeof value !== 'string') return '';
    const address = trimSpaces(value);
    const bytes = utf8Bytes(address);
    if (!address || bytes < 0 || bytes > MAX_URL_BYTES) return '';
    const head = asciiLower(address.slice(0, 8));
    let scheme = 0;
    if (head === 'https://') scheme = 8;
    else if (head.slice(0, 7) === 'http://') scheme = 7;
    else return '';
    for (let i = 0; i < address.length; i += 1) {
      const c = address.charCodeAt(i);
      if (c <= 0x20 || c === 0x7f || c === 0x22 || c === 0x3c || c === 0x3e || c === 0x5c) return '';
    }
    let end = address.length;
    for (let i = scheme; i < address.length; i += 1) {
      if (address[i] === '/' || address[i] === '?' || address[i] === '#') {
        end = i;
        break;
      }
    }
    const authority = address.slice(scheme, end);
    if (!authority || authority.indexOf('@') !== -1) return '';
    if (!hostOf(address)) return '';
    return address;
  }

  // The words shown for a page: its title cut to 160 letters, or the name of the site when it has none.
  function titleOf(title, url) {
    return cleanLine(title, MAX_TITLE_CHARS) || hostOf(url);
  }

  // The pages of a reply, as the server keeps them: only safe ones, each once (a page the answer cites counts as cited
  // even when it was found first), the cited ones first and then the others in the order found, at most ten.
  function sourceList(list) {
    const found = [];
    if (!Array.isArray(list)) return found;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const url = safeUrl(item.url);
      if (!url) continue;
      const cited = item.cited === true;
      const have = found.find((page) => page.url === url);
      if (have) {
        if (cited) have.cited = true;
        continue;
      }
      found.push({ url: url, title: titleOf(item.title, url), cited: cited });
    }
    return found.filter((page) => page.cited).concat(found.filter((page) => !page.cited)).slice(0, MAX_SOURCES);
  }

  // The page a tool chip opens, or null when the chip is no link: only a tool that worked (ok is exactly true) and has a
  // safe address. The words are the page's title cut to 160 letters (the name of the site when it has none), and the
  // tip is what shows when the pointer rests on the chip: the title, and the address it will open, cut to 200 letters.
  function toolPage(tool) {
    if (!tool || typeof tool !== 'object' || tool.ok !== true) return null;
    const url = safeUrl(tool.url);
    if (!url) return null;
    const host = hostOf(url);
    const title = titleOf(tool.title, url);
    const letters = Array.from(url);
    const shown = letters.length > MAX_TIP_URL ? letters.slice(0, MAX_TIP_URL).join('') + '…' : url;
    return { url: url, host: host, title: title, tip: title === host ? shown : title + ' · ' + shown };
  }

  // The searches of a reply: only text, one line each, at most 200 letters, at most six of them.
  function queryList(list) {
    const out = [];
    if (!Array.isArray(list)) return out;
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const query = cleanLine(item, MAX_QUERY_CHARS);
      if (query) out.push(query);
      if (out.length === MAX_QUERIES) break;
    }
    return out;
  }

  // ---- the thinking summary
  // The summary as it may be shown: text only, lines kept, at most 20000 letters, no blank space at either end.
  function thoughtOf(value) {
    if (typeof value !== 'string') return '';
    const text = value.replace(/\r\n?/g, '\n').split('\u0000').join('');
    let kept = '';
    let count = 0;
    for (const ch of text) {
      if (count === MAX_THOUGHT_CHARS) break;
      kept += ch;
      count += 1;
    }
    return kept.trim();
  }

  // A span of time in short words: "7 s", "1 min 5 s", "2 min", "1 h 2 min". Under a second still counts as 1 s.
  function spanWords(ms) {
    const seconds = Math.max(1, Math.round(ms / 1000));
    if (seconds < 60) return seconds + ' s';
    const minutes = Math.floor(seconds / 60);
    const rest = seconds % 60;
    if (minutes < 60) return minutes + ' min' + (rest ? ' ' + rest + ' s' : '');
    const hours = Math.floor(minutes / 60);
    const left = minutes % 60;
    return hours + ' h' + (left ? ' ' + left + ' min' : '');
  }

  function usable(ms) {
    return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 && ms <= MAX_THOUGHT_MS;
  }

  // The label of a closed thinking block. A time that is missing or cannot be right leaves just "Thought".
  function thoughtLabel(ms) {
    if (!usable(ms)) return 'Thought';
    return ms < 1000 ? 'Thought for a moment' : 'Thought for ' + spanWords(ms);
  }

  // The label of the open block while the bot is still thinking: the time so far shows after the first second.
  function thinkingLabel(ms) {
    return usable(ms) && ms >= 1000 ? 'Thinking… ' + spanWords(ms) : 'Thinking…';
  }

  // ---- the switches
  // The two switches as saved on this PC. Anything that is not exactly true is off, so a damaged value turns both off.
  function switchesFrom(raw) {
    let data = raw;
    if (typeof raw === 'string') {
      try {
        data = JSON.parse(raw);
      } catch (err) {
        data = null;
      }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { think: false, search: false };
    return { think: data.think === true, search: data.search === true };
  }

  function switchesText(switches) {
    const on = switches || {};
    return JSON.stringify({ think: on.think === true, search: on.search === true });
  }

  // Why the switches cannot be used with this bot, or '' when they can. kind is 'local' or 'console'.
  function reasonFor(kind) {
    return Object.prototype.hasOwnProperty.call(REASONS, kind) ? REASONS[kind] : '';
  }

  // The reason in a few words, or '' when the switches can be used.
  function shortReasonFor(kind) {
    return Object.prototype.hasOwnProperty.call(SHORT_REASONS, kind) ? SHORT_REASONS[kind] : '';
  }

  // What the two pills show for the saved switches and the kind of bot: whether each one looks pressed, whether it is
  // blocked, the line beside them, and the longer reason. A blocked pill never looks pressed, but the saved switch is
  // not lost: it comes back when a bot that can use it is picked.
  function pillsFor(switches, kind) {
    const on = switches || {};
    const reason = reasonFor(kind);
    const blocked = reason !== '';
    return {
      think: { pressed: !blocked && on.think === true, blocked: blocked },
      search: { pressed: !blocked && on.search === true, blocked: blocked },
      note: shortReasonFor(kind),
      reason: reason,
    };
  }

  // The advice under an error, or '' when there is none to give. Only a refusal of the request itself ('bad_request')
  // or of the model ('model') can be caused by Think or Search, and only when the message was sent with one of them on.
  // A rate limit, a lost connection or a missing key is not about the switches. asked: { think, search } as saved with
  // the reply; only an exact true counts.
  function hintFor(kind, asked, fallback) {
    if (LIMIT_KINDS.indexOf(kind) !== -1) return limitHint(fallback);
    if (kind !== 'bad_request' && kind !== 'model') return '';
    const used = asked || {};
    return used.think === true || used.search === true ? REFUSED_HINT : '';
  }

  // The button an error can offer, as { label, tab }, or null when there is nothing to open. A key that is not accepted
  // goes to the key box; a model on this PC that is off, missing or too big goes to Local AI. A rate limit, a lost
  // connection or a refused request is not mended in Settings, so it gets none (the reply's Try again is for those).
  function actionFor(kind) {
    return Object.prototype.hasOwnProperty.call(ERROR_ACTIONS, kind) ? Object.assign({}, ERROR_ACTIONS[kind]) : null;
  }

  // ---- Claude's usage limit, and the model on this PC that carries on
  // Is this error Claude's usage limit?
  function isLimit(kind) {
    return LIMIT_KINDS.indexOf(kind) !== -1;
  }

  // The advice under a limit error, from what GET /api/fallback last said ({ on, ready, model, note }). With the switch
  // off and a model that would carry on, it says how to turn that on; with nothing to carry on with, it says what is
  // missing. Nothing is said when it is not known, or when a model on this PC was ready (then the limit came when it
  // could not help: words were already written, or the bot answers through the Console).
  function limitHint(fallback) {
    if (!fallback || typeof fallback !== 'object' || Array.isArray(fallback)) return '';
    if (typeof fallback.on !== 'boolean' || fallback.ready === true) return '';
    if (fallback.on === true && fallback.ready !== false) return '';
    if (fallback.on === false && cleanLine(fallback.model, MAX_MODEL_CHARS)) return LIMIT_LEAD + LIMIT_TURN_ON;
    const note = cleanLine(fallback.note, MAX_NOTE_CHARS);
    return note ? LIMIT_LEAD + note : '';
  }

  // A reply's "fellBack" as saved or sent ({ model, why }), checked: the model's name and why Claude did not answer
  // ('rate', 'credits' or ''). Null when there is no model name.
  function fellBackFrom(value) {
    if (!value || typeof value !== 'object') return null;
    const model = cleanLine(value.model, MAX_MODEL_CHARS);
    if (!model) return null;
    const why = typeof value.why === 'string' && Object.prototype.hasOwnProperty.call(FELL_BACK_WHY, value.why) ? value.why : '';
    return { model, why };
  }

  // The line above a reply that a model on this PC wrote: "Claude is too busy, so Qwen3 8B on this PC answered this one."
  // label is the model's name as the page shows it; its tag stands in when there is none.
  function fellBackText(value, label) {
    const info = fellBackFrom(value);
    if (!info) return '';
    const name = cleanLine(label, MAX_MODEL_CHARS) || info.model;
    return (FELL_BACK_WHY[info.why] || "Claude's limit was reached") + ', so ' + name + ' on this PC answered this one.';
  }

  // The status line under the Settings switch, from what GET /api/fallback said.
  function fallbackLine(status) {
    if (!status || typeof status !== 'object' || Array.isArray(status)) return '';
    if (status.on !== true) return FALLBACK_OFF;
    const label = cleanLine(status.label, MAX_MODEL_CHARS);
    if (status.ready === true && label) {
      return status.cooling === true
        ? "Claude's limit was reached, so " + label + ' is answering for now. Claude is asked again in a couple of minutes.'
        : label + ' will carry on, and Claude is asked again two minutes later.';
    }
    return cleanLine(status.note, MAX_NOTE_CHARS);
  }

  // The fields a message carries: only the switches that are on, and none at all when they cannot be used.
  function requestFor(switches, reason) {
    const out = {};
    if (reason || !switches) return out;
    if (switches.think === true) out.think = true;
    if (switches.search === true) out.search = true;
    return out;
  }

  return {
    MAX_THOUGHT_CHARS, MAX_QUERIES, MAX_QUERY_CHARS, MAX_SOURCES, MAX_URL_BYTES, MAX_TITLE_CHARS, MAX_TIP_URL,
    MAX_THOUGHT_MS, REASONS, SHORT_REASONS, PAUSE_NOTE, REFUSED_HINT, LIMIT_LEAD, LIMIT_TURN_ON, FALLBACK_OFF,
    cleanLine, hostOf, safeUrl, titleOf, sourceList, toolPage, queryList, thoughtOf,
    spanWords, thoughtLabel, thinkingLabel, switchesFrom, switchesText, reasonFor, shortReasonFor, pillsFor, requestFor,
    hintFor, actionFor, isLimit, limitHint, fellBackFrom, fellBackText, fallbackLine,
  };
});
