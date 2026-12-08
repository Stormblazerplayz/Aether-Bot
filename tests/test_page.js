// Static checks on the page, the server routes and the build lists. Plain Node: no DOM and no packages. The checks
// read the source text of web/, src/app.cpp, res/aether.rc and CMakeLists.txt, so they run without Windows or the
// server. The route check reads the routes from src/app.cpp itself, and it fails if the dispatch it expects is missing.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The files the page is made of. Each one is embedded in the app and listed in the build files.
const WEB_FILES = [
  'index.html', 'styles.css', 'effects.css', 'teams.css', 'lib.js', 'icons.js',
  'sounds.js', 'orb.js', 'work.js', 'effects.js', 'teams.js', 'research.js', 'voice.js', 'companions.js', 'memory.js', 'agent.js', 'demos.js', 'share.js', 'skills.js', 'routines.js', 'prompts.js', 'jobs.js', 'prefs.js', 'palette.js', 'app.js',
];

// The markup contract. Each id appears once in web/index.html, and web/app.js reads it.
const CONTRACT_IDS = [
  'toolsSettings', 'toolsOn', 'toolsFiles', 'toolsHistory', 'toolsTests', 'toolsNotify', 'toolsTestCommand',
  'toolsTestSeconds', 'toolsSave', 'toolsStatus', 'soundSettings', 'soundOn', 'soundVolume',
  'soundVolumeLabel', 'consoleSettings', 'botConsoleOn', 'botConsoleFind', 'botConsoleAgent',
  'botConsoleEnv', 'botConsoleStatus', 'botConsoleNote', 'chatOrb', 'btnThink', 'btnSearch', 'modeNote',
  'voicePick', 'voiceRate', 'voiceRateLabel', 'voiceAuto', 'voiceTry', 'voiceNote',
  'bot-companions', 'bot-companion-hint', 'bot-companion-list', 'bot-companion-status', 'bot-companion-said',
  'bot-companion-undo', 'bot-starters', 'bot-starters-count', 'bot-starters-hint', 'bot-starters-problem',
  'bot-memory', 'bot-memory-title', 'bot-memory-count', 'bot-memory-hint', 'bot-memory-empty', 'bot-notes', 'bot-note-add',
  'bot-note-new', 'bot-note-counter', 'bot-note-add-btn', 'bot-note-problem', 'bot-memory-status', 'bot-forget',
  // a bot's words: the role, how much it decides alone, the box, its line, Reset to default and the meter
  'bot-prompt', 'bot-prompt-title', 'bot-role', 'bot-role-blurb', 'bot-autonomy', 'bot-autonomy-title', 'bot-autonomy-stops',
  'bot-instructions', 'bot-instructions-hint', 'bot-instructions-meter', 'bot-restore',
  // the start-up dialog: shown when the first look at Aether fails, with Try again (its heading names the dialog for a reader)
  'boot', 'boot-title', 'boot-msg', 'boot-retry',
];

// The team rail and the team editor. Each id appears once in web/index.html. The script reads each one except the
// three that only a label reads (aria-labelledby).
const TEAM_IDS = [
  'team-group', 'team-group-title', 'team-list', 'new-team', 'team-editor', 'team-title', 'team-name', 'team-lead',
  'team-hint', 'team-mates', 'team-mates-title', 'team-count', 'team-delete', 'team-msg', 'team-save',
];
const TEAM_LABEL_ONLY_IDS = ['team-group', 'team-group-title', 'team-mates-title'];

// The scripts at the end of the body, in the order they must load.
const SCRIPT_ORDER = ['lib', 'icons', 'sounds', 'orb', 'work', 'effects', 'teams', 'research', 'voice', 'companions', 'memory', 'agent', 'demos', 'share', 'skills', 'routines', 'prompts', 'jobs', 'prefs', 'palette', 'app']
  .map((name) => `/static/${name}.js`);

// Words no web file may contain. TODO and FIXME count only as whole words, so MAX_TODOS is allowed.
const BANNED = [
  { label: 'TODO', pattern: /\bTODO\b/ },
  { label: 'FIXME', pattern: /\bFIXME\b/ },
  { label: 'lorem', pattern: /lorem/i },
  { label: 'example.com', pattern: /example\.com/i },
  { label: 'console.log', pattern: /console\.log/ },
];

// Stands for a piece of a page path that the page builds at run time. It can be any segment.
const DYNAMIC = ':p';
const HEX_ID = /^[0-9a-f]+$/i;

// ---- reading source text

// Marks each character: 0 for code, 1 for a string, 2 for a comment. Brackets, commas and plus signs are read only
// where the mark is 0, so a quote or a bracket inside a string or a comment cannot confuse a scan.
function markSource(src, cpp) {
  const mark = new Uint8Array(src.length);
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') {
      const end = src.indexOf('\n', i);
      const stop = end === -1 ? src.length : end;
      mark.fill(2, i, stop);
      i = stop;
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end === -1 ? src.length : end + 2;
      mark.fill(2, i, stop);
      i = stop;
    } else if (c === '"' || c === "'" || (c === '`' && !cpp)) {
      // A quoted string stops at the end of its line. A template literal may run on, and its ${...} pieces are skipped.
      let j = i + 1;
      while (j < src.length && src[j] !== c && (c === '`' || src[j] !== '\n')) {
        if (src[j] === '\\') {
          j += 2;
        } else if (c === '`' && src[j] === '$' && src[j + 1] === '{') {
          j = skipBraces(src, j + 1);
        } else {
          j += 1;
        }
      }
      mark.fill(1, i, Math.min(j + 1, src.length));
      i = j + 1;
    } else {
      i += 1;
    }
  }
  return mark;
}

// The index just past the brace that closes the one at start.
function skipBraces(src, start) {
  let depth = 0;
  let j = start;
  do {
    if (src[j] === '{') depth += 1;
    else if (src[j] === '}') depth -= 1;
    j += 1;
  } while (depth > 0 && j < src.length);
  return j;
}

// The index of the bracket that closes the one at open, or -1 when they do not match.
function closeOf(src, mark, open) {
  const closing = { '(': ')', '[': ']', '{': '}' };
  const stack = [];
  for (let i = open; i < src.length; i += 1) {
    if (mark[i] !== 0) continue;
    const c = src[i];
    if (closing[c]) {
      stack.push(closing[c]);
    } else if (c === ')' || c === ']' || c === '}') {
      if (stack.pop() !== c) return -1;
      if (stack.length === 0) return i;
    }
  }
  return -1;
}

// The pieces of src from `from` to `to`, cut at each `ch` that is outside brackets and strings. Each is [start, end].
function splitTop(src, mark, from, to, ch) {
  const pieces = [];
  let depth = 0;
  let start = from;
  for (let i = from; i < to; i += 1) {
    if (mark[i] !== 0) continue;
    const c = src[i];
    if (c === '(' || c === '[' || c === '{') {
      depth += 1;
    } else if (c === ')' || c === ']' || c === '}') {
      depth -= 1;
    } else if (c === ch && depth === 0) {
      pieces.push([start, i]);
      start = i + 1;
    }
  }
  pieces.push([start, to]);
  return pieces;
}

// The text of a plain string or template literal, with DYNAMIC for each ${...} piece. Null for anything else.
function literalText(piece) {
  if (/^'[^']*'$/.test(piece) || /^"[^"]*"$/.test(piece)) return piece.slice(1, -1);
  if (/^`[^`]*`$/.test(piece)) return piece.slice(1, -1).replace(/\$\{[^}]*\}/g, DYNAMIC);
  return null;
}

// The path that the text from `from` to `to` builds, joined from its pieces with `+`. A query string is not part of it.
function buildPath(src, mark, from, to) {
  const text = splitTop(src, mark, from, to, '+')
    .map(([a, b]) => literalText(src.slice(a, b).trim()) ?? DYNAMIC)
    .join('');
  const cut = text.indexOf('?');
  return cut === -1 ? text : text.slice(0, cut);
}

// The same text with each comment replaced by spaces. Line breaks stay, so line numbers still hold.
function blankComments(src, mark) {
  return Array.from(src, (ch, i) => (mark[i] === 2 && ch !== '\n' ? ' ' : ch)).join('');
}

const lineOf = (src, index) => src.slice(0, index).split('\n').length;

// ---- the page's requests

// Reads each request the page makes through api(), localCall() or fetch(). A request counts when its path starts with
// /api/. Returns the requests, the problems it cannot read, and how many "/api/ strings the source holds. The last
// number must match the requests read, or a helper the check does not know is making requests.
function requestCalls(src) {
  const mark = markSource(src, false);
  const code = blankComments(src, mark);
  // A helper that passes its own path parameter on makes no request of its own. Its callers are read instead.
  const helpers = ['function api(path', 'function localCall(path'].flatMap((sig) => {
    const start = code.indexOf(sig);
    if (start === -1) return [];
    const open = code.indexOf('{', start);
    return [[start, closeOf(code, mark, open)]];
  });
  const calls = [];
  const problems = [];
  const pattern = /(^|[^\w$.])(api|localCall|fetch)\s*\(/g;
  let m;
  while ((m = pattern.exec(code)) !== null) {
    const name = m[2];
    const at = m.index + m[1].length;
    if (mark[at] !== 0 || /\bfunction\s+$/.test(code.slice(Math.max(0, at - 20), at))) continue;
    const open = pattern.lastIndex - 1;
    const close = closeOf(code, mark, open);
    const line = lineOf(code, at);
    if (close === -1) throw new Error(`line ${line}: the brackets of ${name}() do not close`);
    const args = splitTop(code, mark, open + 1, close, ',');
    const argText = (k) => (args[k] ? code.slice(args[k][0], args[k][1]).trim() : null);
    if (argText(0) === 'path' && helpers.some(([s, e]) => at > s && at < e)) continue;
    const head = splitTop(code, mark, args[0][0], args[0][1], '+')[0];
    const first = literalText(code.slice(head[0], head[1]).trim());
    if (first === null) {
      problems.push(`line ${line}: the path of ${name}() is not plain text, so the check cannot read it`);
      continue;
    }
    if (!first.startsWith('/api/')) continue;
    let method = 'GET';
    if (name === 'localCall') {
      method = 'POST';
    } else if (argText(1) !== null) {
      const init = argText(1);
      if (name === 'api') {
        method = literalText(init) ?? DYNAMIC;
      } else {
        const found = /\bmethod\s*:\s*(['"])(\w+)\1/.exec(init);
        if (found) method = found[2];
        else if (!init.startsWith('{') || /\bmethod\b/.test(init)) method = DYNAMIC;
      }
    }
    if (method === DYNAMIC) {
      problems.push(`line ${line}: the method of ${name}() is not plain text, so the check cannot read it`);
      continue;
    }
    const built = buildPath(code, mark, args[0][0], args[0][1]);
    calls.push({ name, method, path: built, segments: built.split('/').slice(1), line });
  }
  const literals = [...code.matchAll(/['"`]\/api\//g)].filter((x) => mark[x.index] === 1).length;
  return { calls, problems, literals };
}

// ---- the server's routes

const routeOf = (method, route) => ({
  method,
  segments: route.split('/').slice(1),
  text: `${method} ${route}`,
});

// Throws when something the route reader needs is missing. A changed file then fails the check; it cannot pass.
function need(found, what) {
  if (!found) throw new Error(`src/app.cpp: the route check cannot find ${what}`);
  return found;
}

// The routes src/app.cpp serves, as { method, segments, text }. It reads the dispatch in api_get, api_post,
// chat_action and local_action. The item routes are the actions those handlers and the id parsers accept.
function serverRoutes(cpp) {
  const mark = markSource(cpp, true);
  const code = blankComments(cpp, mark);
  const bodyOf = (signature) => {
    const start = code.indexOf(signature);
    need(start !== -1, signature);
    const open = code.indexOf('{', start);
    const close = closeOf(code, mark, open);
    need(close !== -1, `the end of ${signature}`);
    return code.slice(open, close + 1);
  };
  const getBody = bodyOf('void App::api_get(');
  const postBody = bodyOf('void App::api_post(');
  const chatBody = bodyOf('void App::chat_action(');
  const localBody = bodyOf('void App::local_action(');
  const actionsIn = (text) => [...text.matchAll(/action == "(\w+)"/g)].map((x) => x[1]);
  const chatDispatch = /bool parse_chat_route\([^)]*\)\s*\{\s*return parse_item_route\(path,\s*"(\/api\/[^"]+\/)"/;
  const chatPrefix = need(chatDispatch.exec(code), 'parse_chat_route')[1];
  const routes = [];
  const add = (method, route) => routes.push(routeOf(method, route));
  for (const [method, text] of [['GET', getBody], ['POST', postBody]]) {
    for (const x of text.matchAll(/path == "(\/api\/[^"]+)"/g)) add(method, x[1]);
    // A prefix such as /api/uploads/ takes one name after it. The /api/local/ prefix hands its name to local_action.
    for (const x of text.matchAll(/path\.rfind\("(\/api\/[^"]+\/)", 0\) == 0\)([^\n]*)/g)) {
      if (x[2].includes('local_action(')) {
        for (const action of actionsIn(localBody)) add(method, x[1] + action);
      } else {
        add(method, `${x[1]}:file`);
      }
    }
  }
  // The bot item GET dispatch names the actions it accepts, the way the bot POST dispatch does below.
  const botGet = need(
    /parse_item_route\(path,\s*"(\/api\/[^"]+\/)",\s*\{([^}]*)\}/.exec(getBody),
    'the bot item GET dispatch',
  );
  for (const x of botGet[2].matchAll(/"(\w+)"/g)) add('GET', `${botGet[1]}:id/${x[1]}`);
  need(getBody.includes('parse_chat_route(path, id, action)'), 'the chat item GET dispatch');
  add('GET', `${chatPrefix}:id`);
  for (const action of actionsIn(getBody)) add('GET', `${chatPrefix}:id/${action}`);
  // A file in a chat's folder: /api/chats/<id>/file/<a path of one or more parts>. parse_file_route names both words.
  need(getBody.includes('parse_file_route(path, id, file)'), 'the chat file GET dispatch');
  const fileText = need(/bool parse_file_route\([\s\S]*?\n\}/.exec(code), 'parse_file_route')[0];
  const filePrefix = need(
    /const std::string_view prefix = "(\/api\/[^"]+\/)"/.exec(fileText),
    'the prefix in parse_file_route',
  )[1];
  const fileWord = need(/const std::string_view word = "(\w+)\/"/.exec(fileText), 'the word in parse_file_route')[1];
  add('GET', `${filePrefix}:id/${fileWord}/:path`);
  need(postBody.includes('chat_action(res, id, action, body)'), 'the chat item POST dispatch');
  for (const action of actionsIn(chatBody)) add('POST', `${chatPrefix}:id/${action}`);
  // A team route is named by parse_team_route, which lists the actions it accepts. team_action runs each one.
  need(postBody.includes('parse_team_route(path, id, action)'), 'the team item POST dispatch');
  need(postBody.includes('team_action(res, id, action, body)'), 'the team action dispatch');
  const teamText = need(/bool parse_team_route\([\s\S]*?\n\}/.exec(code), 'parse_team_route')[0];
  const teamPrefix = need(
    /const std::string_view prefix = "(\/api\/[^"]+\/)"/.exec(teamText),
    'the team prefix in parse_team_route',
  )[1];
  for (const action of actionsIn(teamText)) add('POST', `${teamPrefix}:id/${action}`);
  // Each item dispatch is found by its own prefix: api_post has one for bots and one for routines.
  const bot = need(
    /parse_item_route\(path,\s*"(\/api\/bots\/)",\s*\{([^}]*)\}/.exec(postBody),
    'the bot item POST dispatch',
  );
  need(postBody.includes('bot_action(res, id, action, body)'), 'the bot action dispatch');
  for (const x of bot[2].matchAll(/"(\w+)"/g)) add('POST', `${bot[1]}:id/${x[1]}`);
  const routine = need(
    /parse_item_route\(path,\s*"(\/api\/routines\/)",\s*\{([^}]*)\}/.exec(postBody),
    'the routine item POST dispatch',
  );
  need(postBody.includes('routine_action(res, routine_id, routine_verb, body)'), 'the routine action dispatch');
  for (const x of routine[2].matchAll(/"(\w+)"/g)) add('POST', `${routine[1]}:id/${x[1]}`);
  // A skill item route: parse_skill_route names its prefix and its actions, and api_post hands them to skill_action.
  const skillText = need(/bool parse_skill_route\([\s\S]*?\n\}/.exec(code), 'parse_skill_route')[0];
  const skillPrefix = need(/parse_item_route\(path,\s*"(\/api\/[^"]+\/)"/.exec(skillText), 'the prefix in parse_skill_route')[1];
  need(postBody.includes('parse_skill_route(path, skill_id, skill_verb)'), 'the skill item POST dispatch');
  for (const x of skillText.matchAll(/"(\w+)"/g)) add('POST', `${skillPrefix}:id/${x[1]}`);
  return routes;
}

// One segment of a page path against one segment of a route. A piece the page builds at run time fits any segment.
// A :id segment takes a hex id, as parse_item_route requires. A :file segment takes any name. A :path segment, which is
// only ever the last one, takes the rest of the path: one part or more, none of them empty.
function segmentFits(seg, want) {
  if (seg === DYNAMIC || seg === want) return true;
  if (want === ':id') return HEX_ID.test(seg);
  if (want === ':file') return seg.length > 0;
  return false;
}

// A request matches a route when the method is the same, the segment count is the same, and each segment fits.
function routeFits(call, route) {
  if (call.method !== route.method) return false;
  const rest = route.segments[route.segments.length - 1] === ':path';
  const fixed = rest ? route.segments.length - 1 : route.segments.length;
  if (rest ? call.segments.length <= fixed : call.segments.length !== fixed) return false;
  return call.segments.every((seg, i) => (i < fixed ? segmentFits(seg, route.segments[i]) : seg.length > 0));
}

// ---- the checks

test('markup contract: each id appears exactly once in web/index.html', () => {
  const html = read('web/index.html');
  const wrong = CONTRACT_IDS
    .map((id) => [id, (html.match(new RegExp(`\\sid=["']${id}["']`, 'g')) || []).length])
    .filter(([, count]) => count !== 1)
    .map(([id, count]) => `${id} (${count} times)`);
  assert.ok(wrong.length === 0, `These ids must appear exactly once in web/index.html: ${wrong.join(', ')}`);
});

// Section ids and the note are read by the markup itself (a tab or aria-describedby names them), not by the script.
// Test 1 still checks that each of them appears once.
const MARKUP_ONLY_IDS = [
  'soundSettings', 'consoleSettings', 'botConsoleNote', 'bot-starters-hint', 'bot-memory-title', 'bot-memory-hint',
  'bot-prompt', 'bot-prompt-title', 'bot-autonomy-title', 'bot-autonomy-stops', 'boot-title',
];

test('markup contract: web/app.js reads each id the script needs', () => {
  const js = read('web/app.js');
  const unread = CONTRACT_IDS
    .filter((id) => !MARKUP_ONLY_IDS.includes(id))
    .filter((id) => !new RegExp(`['"\`]#?${id}['"\`]`).test(js));
  assert.ok(unread.length === 0, `web/app.js does not read these ids: ${unread.join(', ')}`);
});

// The stylesheets linked in the head, in the order they are linked, as their hrefs.
function headSheets(html) {
  const headStart = html.search(/<head[\s>]/);
  const head = html.slice(headStart, html.indexOf('</head>'));
  return [...head.matchAll(/<link\b[^>]*>/g)]
    .map((x) => x[0])
    .filter((tag) => /rel="stylesheet"/.test(tag))
    .map((tag) => /href="([^"]+)"/.exec(tag)[1]);
}

test('scripts load in the contract order, and effects.css is linked in the head right after styles.css', () => {
  const html = read('web/index.html');
  const sheets = headSheets(html);
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((x) => x[1]);
  assert.deepEqual(scripts, SCRIPT_ORDER, 'The scripts must load in this order at the end of the body');
  assert.ok(sheets.includes('/static/effects.css'), 'effects.css must be linked inside the head');
  assert.equal(sheets.indexOf('/static/effects.css'), sheets.indexOf('/static/styles.css') + 1,
    'effects.css must come right after styles.css in the head');
});

// teams.css comes last in the head, so its team rules can override the bot button rules it builds on.
test('teams.css is linked in the head after effects.css', () => {
  const sheets = headSheets(read('web/index.html'));
  assert.ok(sheets.includes('/static/teams.css'), 'teams.css must be linked inside the head');
  assert.ok(sheets.indexOf('/static/teams.css') > sheets.indexOf('/static/effects.css'),
    'teams.css must come after effects.css in the head');
});

test('team ids: each appears exactly once in web/index.html, and web/app.js reads the ones it needs', () => {
  const html = read('web/index.html');
  const js = read('web/app.js');
  const wrong = TEAM_IDS
    .map((id) => [id, (html.match(new RegExp(`\\sid=["']${id}["']`, 'g')) || []).length])
    .filter(([, count]) => count !== 1)
    .map(([id, count]) => `${id} (${count} times)`);
  assert.ok(wrong.length === 0, `These team ids must appear exactly once in web/index.html: ${wrong.join(', ')}`);
  const unread = TEAM_IDS
    .filter((id) => !TEAM_LABEL_ONLY_IDS.includes(id))
    .filter((id) => !new RegExp(`['"\`]#?${id}['"\`]`).test(js));
  assert.ok(unread.length === 0, `web/app.js does not read these team ids: ${unread.join(', ')}`);
});

// The search box (Ctrl+K). Each id appears once in web/index.html, and the script reads each one except the two that only
// a label reads (aria-labelledby).
const PALETTE_IDS = [
  'btn-palette', 'palette', 'palette-title', 'palette-find', 'palette-input', 'palette-list', 'palette-empty',
  'palette-empty-title', 'palette-status', 'palette-keys', 'palette-back', 'palette-keys-title', 'palette-keylist',
];
const PALETTE_LABEL_ONLY_IDS = ['palette-title', 'palette-keys-title'];

test('search box ids: each appears exactly once in web/index.html, and web/app.js reads the ones it needs', () => {
  const html = read('web/index.html');
  const js = read('web/app.js');
  const wrong = PALETTE_IDS
    .map((id) => [id, (html.match(new RegExp(`\\sid=["']${id}["']`, 'g')) || []).length])
    .filter(([, count]) => count !== 1)
    .map(([id, count]) => `${id} (${count} times)`);
  assert.ok(wrong.length === 0, `These search box ids must appear exactly once in web/index.html: ${wrong.join(', ')}`);
  const unread = PALETTE_IDS
    .filter((id) => !PALETTE_LABEL_ONLY_IDS.includes(id))
    .filter((id) => !new RegExp(`['"\`]#?${id}['"\`]`).test(js));
  assert.ok(unread.length === 0, `web/app.js does not read these search box ids: ${unread.join(', ')}`);
  assert.ok(js.includes("'palette-row-'"), 'the script must give each row the id that aria-activedescendant names');
  // The box is a dialog that starts hidden, and the field says what it does to a screen reader.
  const tag = (id) => new RegExp(`<[a-z0-9]+\\b[^>]*\\sid="${id}"[^>]*>`).exec(html)[0];
  assert.match(tag('palette'), /\bhidden\b/, 'the box must start hidden');
  assert.match(tag('palette-input'), /role="combobox"/);
  assert.match(tag('palette-input'), /aria-controls="palette-list"/);
  assert.match(tag('palette-list'), /role="listbox"/);
  assert.match(tag('palette-status'), /role="status"/);
});

// A row of the box does something. Every command web/palette.js can list is done by an entry of PALETTE_ACTIONS in the
// script (or is a Settings page), and no entry is left over without a command.
test('search box: every command that can be listed has an action in the script, and every action has a command', () => {
  const P = require('../web/palette.js');
  const js = read('web/app.js');
  const block = /const PALETTE_ACTIONS = \{\n([\s\S]*?)\n  \};/.exec(js);
  assert.ok(block, 'web/app.js must define PALETTE_ACTIONS');
  const actions = [...block[1].matchAll(/^ {4}'([a-z-]+)': /gm)].map((x) => x[1]);
  assert.ok(actions.length >= 8, `PALETTE_ACTIONS has ${actions.length} entries, expected at least 8`);
  assert.equal(new Set(actions).size, actions.length, 'an action is named twice');
  const ids = new Set();
  for (const busy of [true, false]) {
    for (const flag of [true, false]) {
      for (const row of P.commands({ who: 'Ada', busy, canCopy: flag, canEdit: flag, canRegenerate: flag })) ids.add(row.id);
    }
  }
  const plain = [...ids].filter((id) => !id.startsWith('settings:'));
  assert.deepEqual(plain.sort(), actions.slice().sort(), 'the commands the box lists and the actions the script has must be the same');
  for (const id of [...ids].filter((x) => x.startsWith('settings:'))) assert.ok(P.tabOf(id), `${id} must open a Settings tab`);
  assert.ok(js.includes('PAL.tabOf('), 'the script must open the Settings tab of a settings row');
  // The rows of bots, teams and chats are told apart by the same prefixes that web/palette.js puts on their ids.
  const made = [P.botItems([{ id: 'a1', name: 'A' }])[0].id, P.teamItems([{ id: 'b2', name: 'B' }])[0].id,
    P.chatItems([{ id: 'c3', title: 'C' }])[0].id];
  assert.deepEqual(made, ['bot:a1', 'team:b2', 'chat:c3']);
  for (const prefix of ['bot:', 'team:', 'chat:']) {
    assert.ok(js.includes(`startsWith('${prefix}')`), `the script must read the ${prefix} rows`);
  }
});

test('search box: the keys it lists are keys the page answers', () => {
  const P = require('../web/palette.js');
  const js = read('web/app.js');
  const answered = {
    K: /if \(!PAL\.isKKey\(event\)\) return;/,
    Enter: /event\.key === 'Enter'/,
    Esc: /event\.key !== 'Escape'|event\.key === 'Escape'/,
    '↑': /ArrowUp/,
    '↓': /ArrowDown/,
    '/': /slashKey|syncSlashMenu/,
    Ctrl: /event\.ctrlKey \|\| event\.metaKey/,
    Shift: /event\.shiftKey/,
  };
  for (const row of P.SHORTCUTS) {
    for (const key of row.keys) {
      assert.ok(answered[key], `no check is written for the key ${key}: add it to this test`);
      assert.match(js, answered[key], `the page does not answer ${key}`);
    }
  }
  // The list the box paints is the one made for the page as it is now (the "/" menu opens only when a skill is saved),
  // not the whole list.
  assert.ok(js.includes('PAL.shortcutsFor({ skills: state.skills.length })'), 'the box must list shortcutsFor the skills the page has');
  assert.ok(!js.includes('PAL.SHORTCUTS'), 'the box must not paint the whole list of keys');
});

// A key held down repeats. Enter held down must not choose a row in the search box, and must click a button once.
test('held Enter: a row of the search box opens only for a press of its own, and a button or link is used once however long Enter is held', () => {
  const js = read('web/app.js');
  const body = (name) => {
    const start = js.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `web/app.js has no function ${name}`);
    return js.slice(start, js.indexOf('\n  }\n', start));
  };
  const key = body('onPaletteKey');
  const enterAt = key.indexOf("event.key === 'Enter'");
  const repeatAt = key.indexOf('if (event.repeat) return;');
  assert.ok(enterAt > 0 && repeatAt > enterAt, 'the Enter branch of the search box must ignore the repeats of the key');
  assert.ok(repeatAt < key.indexOf('runPaletteRow('), 'the repeat check must come before a row is run');
  assert.ok(key.indexOf('event.preventDefault()', enterAt) < repeatAt, 'a repeat must be kept from doing what Enter does in the field');
  const held = body('onButtonHeld');
  assert.match(held, /event\.key !== 'Enter' \|\| !event\.repeat/, 'only the repeats of Enter are held back');
  assert.match(held, /closest\('button, a\[href\]'\)/, 'buttons and links are the targets');
  assert.match(held, /event\.preventDefault\(\);/);
  assert.match(held, /event\.stopPropagation\(\);/);
  assert.ok(js.includes("document.addEventListener('keydown', onButtonHeld, true);"),
    'the guard must listen on the document in the capture phase, so it runs before any button does');
});

test('companions and starters: the part for a new bot starts hidden, and the starters box names its hint and its problem line', () => {
  const html = read('web/index.html');
  const tagOf = (id) => {
    const found = new RegExp(`<[^>]*\\sid="${id}"[^>]*>`).exec(html);
    assert.ok(found, `web/index.html has no element with id "${id}"`);
    return found[0];
  };
  assert.match(tagOf('bot-companions'), /\shidden\b/, 'the companions start hidden (only a new bot shows them)');
  assert.match(tagOf('bot-companion-status'), /\srole="status"/, 'which companion went in is read out');
  assert.match(tagOf('bot-companion-undo'), /^<button\b[^>]*\stype="button"/, 'Undo is a plain button');
  assert.match(tagOf('bot-companion-undo'), /\shidden\b/, 'Undo starts hidden: there is nothing to undo yet');
  assert.match(tagOf('bot-starters'), /^<textarea\b/, 'the starters are typed one per line');
  assert.match(tagOf('bot-starters'), /\saria-describedby="bot-starters-hint bot-starters-problem"/);
  assert.match(tagOf('bot-starters-problem'), /\shidden\b/, 'no problem is shown before there is one');
  const js = read('web/app.js');
  assert.match(js, /body\.starters = /, 'a save sends the starters');
  assert.match(js, /AetherCompanions/, 'the page uses web/companions.js');
});

test('memory: the notes are a list, the box for a new note names its counter and its problem line, and Add starts off', () => {
  const html = read('web/index.html');
  const tagOf = (id) => {
    const found = new RegExp(`<[^>]*\\sid="${id}"[^>]*>`).exec(html);
    assert.ok(found, `web/index.html has no element with id "${id}"`);
    return found[0];
  };
  assert.match(tagOf('bot-memory'), /\saria-labelledby="bot-memory-title"/, 'the section is named by its heading');
  assert.match(tagOf('bot-notes'), /^<ol\b/, 'the notes are a numbered list');
  assert.match(tagOf('bot-note-new'), /^<textarea\b/, 'a note is typed in a box that wraps');
  assert.match(tagOf('bot-note-new'), /\saria-describedby="bot-note-counter bot-note-problem"/);
  assert.match(tagOf('bot-note-add-btn'), /^<button\b[^>]*\stype="button"/, 'Add note is a plain button');
  assert.match(tagOf('bot-note-add-btn'), /\sdisabled\b/, 'Add note starts off: there is nothing to add yet');
  assert.match(tagOf('bot-note-problem'), /\shidden\b/, 'no problem is shown before there is one');
  assert.match(tagOf('bot-memory-status'), /\srole="status"/, 'what happened to the notes is read out');
  assert.match(tagOf('bot-forget'), /\shidden\b/, 'Forget all starts hidden (a new bot has nothing to forget)');
  // The boxes stop at the same safety limit (nothing is cut below it), and the page uses only what memory.js has.
  const js = read('web/app.js');
  const stop = /const NOTE_BOX_CHARS = (\d+);/.exec(js);
  assert.ok(stop, 'web/app.js has no NOTE_BOX_CHARS');
  assert.match(tagOf('bot-note-new'), new RegExp(`\\smaxlength="${stop[1]}"`), 'both boxes stop at the same length');
  assert.match(js, /box\.maxLength = NOTE_BOX_CHARS;/, 'the box of a note being changed takes the same limit');
  const used = [...new Set([...js.matchAll(/\bME\.(\w+)/g)].map((x) => x[1]))].sort();
  const exported = Object.keys(require('../web/memory.js'));
  assert.deepEqual(used.filter((name) => !exported.includes(name)), [], 'web/app.js uses names that web/memory.js does not export');
  assert.ok(used.length >= 8, `the page uses the rules of web/memory.js (it uses ${used.join(', ')})`);
});

test('team editor: the name field takes the limit that teams.js enforces, and the editor starts hidden', () => {
  const html = read('web/index.html');
  const tagOf = (id) => {
    const found = new RegExp(`<[^>]*\\sid="${id}"[^>]*>`).exec(html);
    assert.ok(found, `web/index.html has no element with id "${id}"`);
    return found[0];
  };
  const limit = /const NAME_MAX = (\d+);/.exec(read('web/teams.js'));
  assert.ok(limit, 'web/teams.js has no NAME_MAX, so the name field has no limit to match');
  assert.match(tagOf('team-name'), new RegExp(`\\smaxlength="${limit[1]}"`),
    'the team name field must take the limit in web/teams.js');
  assert.match(tagOf('team-lead'), /^<select\b/, 'the lead is picked from a select');
  assert.match(tagOf('team-msg'), /\srole="status"/, 'a problem with the team is read out from the status line');
  assert.match(tagOf('team-editor'), /\shidden\b/, 'the team editor starts hidden');
});

test('every /api/ path in web/app.js matches a route in src/app.cpp', () => {
  const { calls, problems, literals } = requestCalls(read('web/app.js'));
  const routes = serverRoutes(read('src/app.cpp'));
  assert.ok(problems.length === 0, `The check cannot read these requests in web/app.js:\n${problems.join('\n')}`);
  assert.ok(calls.length > 0, 'The check found no requests in web/app.js, so it cannot tell that they match');
  assert.equal(literals, calls.length, `web/app.js has ${literals} "/api/ strings but the check read ${calls.length} `
    + 'requests. A request helper that the check does not know is making requests.');
  const unmatched = calls.filter((call) => !routes.some((route) => routeFits(call, route)));
  const list = unmatched.map((call) => `  ${call.method} ${call.path} (web/app.js line ${call.line})`);
  assert.ok(unmatched.length === 0, `These requests match no route in src/app.cpp:\n${list.join('\n')}`);
});

test('every web file is embedded in res/aether.rc and CMakeLists.txt, and src/app.cpp serves it', () => {
  const onDisk = fs.readdirSync(path.join(ROOT, 'web')).sort();
  assert.deepEqual(onDisk, [...WEB_FILES].sort(), 'web/ has files that WEB_FILES in this test does not list');
  const rc = read('res/aether.rc');
  const cmake = read('CMakeLists.txt');
  const embedStart = cmake.indexOf('set(AETHER_EMBEDDED');
  assert.notEqual(embedStart, -1, 'CMakeLists.txt has no AETHER_EMBEDDED list');
  const embedded = cmake.slice(embedStart, cmake.indexOf(')', embedStart));
  const cpp = read('src/app.cpp');
  const problems = [];
  for (const file of WEB_FILES) {
    if (!rc.includes(`"../web/${file}"`)) problems.push(`res/aether.rc does not embed web/${file}`);
    if (!new RegExp(`/web/${escapeRe(file)}(?=\\s|\\))`).test(embedded)) {
      problems.push(`CMakeLists.txt AETHER_EMBEDDED does not list web/${file}`);
    }
  }
  if (!cpp.includes('path.rfind("/static/", 0) == 0')) problems.push('src/app.cpp has no /static/ branch');
  for (const file of WEB_FILES.filter((f) => f !== 'index.html')) {
    if (!cpp.includes(`name == "${file}"`)) problems.push(`src/app.cpp does not serve /static/${file}`);
  }
  if (!cpp.includes('path == "/index.html"')) problems.push('src/app.cpp does not serve index.html at /index.html');
  assert.ok(problems.length === 0, problems.join('\n'));
});

test('web files have no TODO, FIXME, lorem, example.com or console.log', () => {
  const found = [];
  for (const file of WEB_FILES) {
    read(`web/${file}`).split('\n').forEach((line, i) => {
      for (const { label, pattern } of BANNED) {
        if (pattern.test(line)) found.push(`web/${file} line ${i + 1} has ${label}`);
      }
    });
  }
  assert.ok(found.length === 0, found.join('\n'));
});

test('every web/*.js file compiles with vm.Script, without running it', () => {
  const files = fs.readdirSync(path.join(ROOT, 'web')).filter((f) => f.endsWith('.js')).sort();
  const failures = [];
  for (const file of files) {
    try {
      new vm.Script(read(`web/${file}`), { filename: file });
    } catch (err) {
      failures.push(`web/${file}: ${err.message}`);
    }
  }
  assert.ok(failures.length === 0, failures.join('\n'));
});

// ---- self-tests of the readers, so a wrong reader cannot make the checks above pass

const call = (method, p) => ({ method, segments: p.split('/').slice(1) });

test('route matcher: :id takes a hex id only, GET never takes POST, and a page piece takes any segment', () => {
  const chat = routeOf('GET', '/api/chats/:id');
  assert.ok(routeFits(call('GET', '/api/chats/3f9c2a'), chat));
  assert.ok(!routeFits(call('GET', '/api/chats/files'), chat), 'files is not a hex id');
  assert.ok(!routeFits(call('POST', '/api/chats/3f9c2a'), chat), 'a GET route does not take POST');
  assert.ok(!routeFits(call('GET', '/api/chats/3f9c2a/messages'), chat), 'one segment too many');
  assert.ok(routeFits(call('GET', `/api/chats/${DYNAMIC}`), chat));
  assert.ok(routeFits(call('GET', `/api/uploads/${DYNAMIC}`), routeOf('GET', '/api/uploads/:file')));
  assert.ok(!routeFits(call('GET', '/api/uploads/'), routeOf('GET', '/api/uploads/:file')), 'an empty name');
});

test('route matcher: :path takes one part or more, never none, and only on its own route', () => {
  const file = routeOf('GET', '/api/chats/:id/file/:path');
  assert.ok(routeFits(call('GET', '/api/chats/3f9c2a/file/index.html'), file), 'one part');
  assert.ok(routeFits(call('GET', '/api/chats/3f9c2a/file/notes/a.txt'), file), 'two parts');
  assert.ok(routeFits(call('GET', '/api/chats/3f9c2a/file/a/b/c/d.txt'), file), 'four parts');
  assert.ok(routeFits(call('GET', `/api/chats/${DYNAMIC}/file/${DYNAMIC}`), file), 'a page that builds both pieces');
  assert.ok(!routeFits(call('GET', '/api/chats/3f9c2a/file'), file), 'no path at all');
  assert.ok(!routeFits(call('GET', '/api/chats/3f9c2a/file/'), file), 'an empty path');
  assert.ok(!routeFits(call('GET', '/api/chats/3f9c2a/file/a//b.txt'), file), 'an empty part in the middle');
  assert.ok(!routeFits(call('GET', '/api/chats/nothex/file/a.txt'), file), 'the chat id is hex');
  assert.ok(!routeFits(call('GET', '/api/chats/3f9c2a/files/a.txt'), file), 'files is not file');
  assert.ok(!routeFits(call('POST', '/api/chats/3f9c2a/file/a.txt'), file), 'a GET route does not take POST');
  assert.ok(!routeFits(call('GET', '/api/chats/3f9c2a/file/a.txt'), routeOf('GET', '/api/chats/:id/files')), 'files lists');
});

test('request reader: plain strings, templates, joins, query strings and methods', () => {
  const sample = [
    "api('/api/chats');",
    "api('/api/chats/' + chat.id + '/delete', 'POST', {});",
    "localCall('/api/local/pull', { model: name });",
    'fetch(`/api/chats/${id}/messages`, { method: \'POST\', body: \'{}\' });',
    "const n = api('/api/notices?after=' + (first ? -1 : state.noticeAfter));",
  ].join('\n');
  const { calls, problems, literals } = requestCalls(sample);
  assert.deepEqual(problems, []);
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), [
    'GET /api/chats',
    'POST /api/chats/:p/delete',
    'POST /api/local/pull',
    'POST /api/chats/:p/messages',
    'GET /api/notices',
  ]);
  assert.equal(literals, calls.length);
});

test('request reader: a helper that passes its own path on makes no request, and its callers are read', () => {
  const sample = 'async function api(path, method) {\n  return fetch(path, { method: method || "GET" });\n}\n'
    + "api('/api/state');";
  const { calls, problems } = requestCalls(sample);
  assert.deepEqual(problems, []);
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['GET /api/state']);
});

test('request reader: a path it cannot read is reported as a problem, not skipped', () => {
  const { calls, problems } = requestCalls("const url = '/api/state';\nfetch(url, {});");
  assert.equal(calls.length, 0);
  assert.equal(problems.length, 1);
});

test('route table: src/app.cpp serves the routes the page uses, and not the ones it refuses', () => {
  const texts = serverRoutes(read('src/app.cpp')).map((route) => route.text);
  for (const want of [
    'GET /api/state', 'GET /api/tools', 'POST /api/tools', 'GET /api/chats', 'GET /api/chats/:id',
    'GET /api/chats/:id/files', 'GET /api/chats/:id/file/:path', 'POST /api/chats/:id/messages', 'POST /api/chats/:id/delete',
    'POST /api/bots/:id/forget', 'POST /api/local/pull', 'POST /api/local/unload', 'GET /api/uploads/:file',
    'POST /api/update/install', 'GET /api/teams', 'POST /api/teams', 'POST /api/teams/:id/update',
    'POST /api/teams/:id/delete', 'POST /api/teams/:id/chats',
    'GET /api/routines', 'POST /api/routines', 'POST /api/routines/:id/update', 'POST /api/routines/:id/delete',
    'POST /api/routines/:id/run',
  ]) {
    assert.ok(texts.includes(want), `src/app.cpp should serve ${want}`);
  }
  // chat_action has no files branch, so POST to files is refused. GET has no messages route.
  assert.ok(!texts.includes('POST /api/chats/:id/files'), 'POST /api/chats/:id/files is not served');
  assert.ok(!texts.includes('POST /api/chats/:id/file/:path'), 'a file is read with GET only');
  assert.ok(!texts.includes('GET /api/chats/:id/messages'), 'GET /api/chats/:id/messages is not served');
  // Team actions change data, so they are served for POST only.
  assert.ok(!texts.includes('GET /api/teams/:id/chats'), 'GET /api/teams/:id/chats is not served');
  // Routines change data and run a turn, so their item routes are POST only.
  assert.ok(!texts.includes('GET /api/routines/:id/run'), 'a routine is run with POST only');
  assert.ok(!texts.includes('POST /api/routines/:id'), 'a routine has no bare item route');
});
