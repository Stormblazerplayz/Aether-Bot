// Tests for the research helpers in web/research.js: the Think and Search switches, the words on the thinking block, and
// the checks the page makes on a reply's searches and pages before it shows them. Plain Node, no DOM. The vectors for
// text, addresses and titles are the ones in tests/cpp/test_main.cpp (clean_line, clean_source, source_host), so the
// page and the server agree letter for letter, and the limits are read from src/config.h.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const R = require('../web/research.js');

const ROOT = path.join(__dirname, '..');
const BASE = 'https://example.com/';
const NOTE = 'The search paused before the answer was finished. Send "continue" for the rest.';

// ---- the limits

// A limit as src/config.h states it, e.g. "inline constexpr size_t kMaxSources = 10;".
function configLimit(name) {
  const config = fs.readFileSync(path.join(ROOT, 'src', 'config.h'), 'utf8');
  const found = new RegExp(`\\b${name} = (\\d+);`).exec(config);
  assert.ok(found, `src/config.h has no ${name}`);
  return Number(found[1]);
}

test('the limits are the ones the server keeps (src/config.h)', () => {
  assert.equal(R.MAX_THOUGHT_CHARS, configLimit('kMaxThoughtChars'));
  assert.equal(R.MAX_QUERIES, configLimit('kMaxSearchQueries'));
  assert.equal(R.MAX_QUERY_CHARS, configLimit('kMaxSearchQueryChars'));
  assert.equal(R.MAX_SOURCES, configLimit('kMaxSources'));
  assert.equal(R.MAX_URL_BYTES, configLimit('kMaxSourceUrlChars'));
  assert.equal(R.MAX_TITLE_CHARS, configLimit('kMaxSourceTitleChars'));
  assert.deepEqual(
    [R.MAX_THOUGHT_CHARS, R.MAX_QUERIES, R.MAX_QUERY_CHARS, R.MAX_SOURCES, R.MAX_URL_BYTES, R.MAX_TITLE_CHARS],
    [20000, 6, 200, 10, 2000, 160],
  );
});

test('the limit reader fails on a name that is not in src/config.h, so it cannot pass by reading nothing', () => {
  assert.throws(() => configLimit('kNoSuchLimit'), /has no kNoSuchLimit/);
});

test('the file loads as a plain browser script too, and gives the page the same helpers', () => {
  const sandbox = {};
  sandbox.self = sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'web', 'research.js'), 'utf8'), sandbox);
  assert.equal(typeof sandbox.AetherResearch, 'object');
  assert.deepEqual(Object.keys(sandbox.AetherResearch).sort(), Object.keys(R).sort());
  assert.equal(sandbox.AetherResearch.safeUrl('javascript:alert(1)'), '');
  assert.equal(sandbox.AetherResearch.safeUrl(BASE), BASE);
});

// ---- text

test('cleanLine: the same vectors as clean_line in the C++ tests', () => {
  assert.equal(R.cleanLine('  a \n b  ', 10), 'a b');
  assert.equal(R.cleanLine('abcdef', 3), 'abc');
  assert.equal(R.cleanLine('abc   def', 4), 'abc', 'cut inside the space: no trailing space is left');
  assert.equal(R.cleanLine('ééé', 2), 'éé');
  assert.equal(R.cleanLine('a​b', 10), 'ab', 'zero-width space');
  assert.equal(R.cleanLine('a‮b', 10), 'ab', 'right-to-left override');
  assert.equal(R.cleanLine('a\u0001b', 10), 'ab');
  assert.equal(R.cleanLine('', 10), '');
  assert.equal(R.cleanLine(' \n\t ', 10), '');
});

test('cleanLine: every kind of space joins into one, and a space comes before the invisible check', () => {
  const spaces = ['\t', '\n', '\u000b', '\u000c', '\r', '\u001c', '\u001f', ' ', '\u0085', ' ', ' ', ' ',
    ' ', ' ', ' ', ' ', ' ', '　'];
  for (const space of spaces) {
    const code = space.codePointAt(0).toString(16);
    assert.equal(R.cleanLine(`a${space}${space}b`, 10), 'a b', `U+${code} is a space`);
    assert.equal(R.cleanLine(`${space}a${space}`, 10), 'a', `U+${code} at the ends`);
  }
  // U+2028 and U+0085 are in the invisible range too, but as spaces they are handled first, so they stay a space
  assert.equal(R.cleanLine('a b', 10), 'a b');
  assert.equal(R.cleanLine('a\u0085b', 10), 'a b');
  // a character that only looks like a space (the zero-width space) is not one
  assert.equal(R.cleanLine('a ​ b', 10), 'a  b');
});

test('cleanLine: each kind of invisible character is dropped, and visible ones stay', () => {
  const hidden = ['\u0000', '\u0001', '\u0008', '\u000e', '\u001b', '\u007f', '\u0080', '\u009f', '​', '‌',
    '‍', '‎', '‏', '‪', '‫', '‬', '‭', '‮', '⁦', '⁧', '⁨',
    '⁩', '﻿', '\ud800', '\udfff'];
  for (const mark of hidden) {
    assert.equal(R.cleanLine(`a${mark}b`, 10), 'ab', `U+${mark.codePointAt(0).toString(16)} is dropped`);
  }
  const shown = ['¡', '©', '‐', '⁥', '⁪', 'é', '中', '😀', '～'];
  for (const mark of shown) {
    assert.equal(R.cleanLine(`a${mark}b`, 10), `a${mark}b`, `U+${mark.codePointAt(0).toString(16)} stays`);
  }
});

test('cleanLine: the cut counts letters, never splits one, and costs little for a huge text', () => {
  assert.equal(R.cleanLine('😀'.repeat(10), 4), '😀'.repeat(4), 'an emoji is one letter');
  assert.equal(R.cleanLine('abc', 0), '');
  assert.equal(R.cleanLine('abc', -1), '');
  assert.equal(R.cleanLine('abc', NaN), '');
  for (const bad of [undefined, null, 5, {}, [], true]) assert.equal(R.cleanLine(bad, 10), '', String(bad));
  const started = Date.now();
  assert.equal(R.cleanLine('word '.repeat(8000000), 12), 'word word wo'); // 12 letters, the spaces counted
  assert.ok(Date.now() - started < 1000, 'forty megabytes of text should be cut after twelve letters');
});

// ---- web addresses

test('hostOf: the same vectors as source_host in the C++ tests', () => {
  assert.equal(R.hostOf('https://www.Example.org:8080/a?b'), 'example.org');
  assert.equal(R.hostOf('http://example.com'), 'example.com');
  assert.equal(R.hostOf('https://example.com?x=1'), 'example.com');
  assert.equal(R.hostOf('https://example.com#top'), 'example.com');
  assert.equal(R.hostOf('https://www.com/x'), 'www.com');
  assert.equal(R.hostOf('https://www.a.b.example.co.uk/'), 'a.b.example.co.uk');
  assert.equal(R.hostOf('http://[::1]:8080/x'), '[::1]');
  assert.equal(R.hostOf('http://[2001:db8::1]/x'), '[2001:db8::1]');
  assert.equal(R.hostOf('example.com/a'), 'example.com');
  assert.equal(R.hostOf(''), '');
});

test('hostOf: capitals in the name and the scheme, a port, and things that are not text', () => {
  assert.equal(R.hostOf('HTTPS://WWW.EXAMPLE.COM/Path'), 'example.com');
  assert.equal(R.hostOf('https://B\u00dcCHER.example/'), 'b\u00dccher.example', 'only A to Z change');
  assert.equal(R.hostOf('https://example.com:/x'), 'example.com');
  assert.equal(R.hostOf('http://localhost:3000/'), 'localhost');
  for (const bad of [undefined, null, 5, {}, []]) assert.equal(R.hostOf(bad), '', String(bad));
});

test('safeUrl: a web address that is safe to open is kept as typed, only trimmed', () => {
  const kept = [
    'https://www.example.com/a?b=1#c', 'https://example.com:8443/a', 'http://[::1]:8080/x', 'https://example.com/é',
    'https://example.com/a%20b?q=1&r=2#x', 'http://localhost:3000/', 'http://192.168.0.1/', 'https://example.com',
    'https://example.com?x=1', 'https://example.com#top', 'https://example.com/​x',
  ];
  for (const url of kept) assert.equal(R.safeUrl(url), url, url);
  assert.equal(R.safeUrl('  HTTP://Example.org  '), 'HTTP://Example.org');
  assert.equal(R.safeUrl('Https://Example.org'), 'Https://Example.org');
  assert.equal(R.safeUrl('　https://example.com/ '), 'https://example.com/', 'wide and no-break spaces trim');
  assert.equal(R.safeUrl('\n\thttps://example.com/a\r\n'), 'https://example.com/a');
});

test('safeUrl: anything else is refused', () => {
  const unsafe = [
    '', '   ', 'javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,<b>x</b>', 'ftp://example.com/a',
    'file:///etc/passwd', '//example.com/a', 'example.com/a', 'https://', 'https:///a', 'http://:80/',
    'https://exa mple.com/', 'https://example.com/a b', 'https://example.com/a"b', 'https://example.com/<b>',
    'https://example.com/a>b', 'https://example.com\\evil', 'https://user@example.com/',
    'https://user:pw@example.com/', 'https://example.com/\u0001x', 'https://example.com/a\u007f',
    'https://example.com/\tx', 'https://example.com/a\nb', 'https://example.com/a\u0000b',
    // a lone half of a surrogate pair is the page's form of invalid UTF-8
    'https://example.com/\ud800', 'https://example.com/\udc00x', 'https://example.com/\ud83d(',
    // other schemes that only look like the web
    'https:example.com', 'http:/example.com', 'xhttps://example.com', ' javascript:https://example.com',
    'https//example.com', 'ws://example.com/', 'mailto:me@example.com', 'https://example.com@evil.example/',
    'https://@example.com/', 'https://example.com/?next=http://a b',
  ];
  for (const url of unsafe) assert.equal(R.safeUrl(url), '', JSON.stringify(url));
  for (const bad of [undefined, null, 5, true, {}, [], ['https://example.com']]) {
    assert.equal(R.safeUrl(bad), '', String(bad));
  }
});

test('safeUrl: 2000 bytes are fine and 2001 are not, counting bytes and not letters', () => {
  assert.equal(R.safeUrl(BASE + 'a'.repeat(1980)).length, 2000);
  assert.equal(R.safeUrl(BASE + 'a'.repeat(1981)), '');
  const sized = (letter, count) => BASE + letter.repeat(count);
  assert.equal(R.safeUrl(sized('é', 990)), sized('é', 990), '2 bytes a letter: 20 + 1980');
  assert.equal(R.safeUrl(sized('é', 991)), '');
  assert.equal(R.safeUrl(sized('€', 660)), sized('€', 660), '3 bytes a letter: 20 + 1980');
  assert.equal(R.safeUrl(sized('€', 661)), '');
  assert.equal(R.safeUrl(sized('😀', 495)), sized('😀', 495), '4 bytes a letter: 20 + 1980');
  assert.equal(R.safeUrl(sized('😀', 496)), '');
  assert.equal(R.safeUrl(`  ${BASE}${'a'.repeat(1980)}  `).length, 2000, 'the spaces around it do not count');
});

test('titleOf: the same vectors as the title checks in the C++ tests', () => {
  assert.equal(R.titleOf('A  page\n title', 'https://www.example.com/a?b=1#c'), 'A page title');
  assert.equal(R.titleOf('', 'HTTP://Example.org'), 'example.org');
  assert.equal(R.titleOf('   ', 'https://example.com'), 'example.com');
  assert.equal(R.titleOf('\t\n', 'https://www.example.com/'), 'example.com');
  assert.equal(R.titleOf('x'.repeat(200), BASE), 'x'.repeat(160));
  const accents = R.titleOf('é'.repeat(200), BASE);
  assert.equal(Array.from(accents).length, 160);
  assert.equal(Buffer.byteLength(accents), 320);
  assert.equal(R.titleOf('a​b\u0001 c', BASE), 'ab c');
  assert.equal(R.titleOf('http://[::1]:8080/x'.slice(0, 0), 'http://[::1]:8080/x'), '[::1]');
});

test('titleOf: a title that is not text, or is only invisible, gives the name of the site', () => {
  for (const bad of [undefined, null, 5, {}, [], true]) assert.equal(R.titleOf(bad, BASE), 'example.com', String(bad));
  assert.equal(R.titleOf('​​', BASE), 'example.com');
  assert.equal(R.titleOf('😀'.repeat(200), BASE), '😀'.repeat(160));
});

// ---- the pages of a reply

const page = (url, title, cited) => ({ url, title, cited });

test('sourceList: a safe page once each, cited ones first, then the rest in the order found', () => {
  const found = [
    page('https://a.example/1', 'A', false),
    page('javascript:alert(1)', 'Bad', true),
    page('https://b.example/2', 'B', true),
    page('https://a.example/1', 'A again', true),
    page('https://c.example/3', '', false),
    page('https://d.example/4', 'D', false),
    null, 'text', 7, [], { title: 'no address' }, { url: 5 },
  ];
  assert.deepEqual(R.sourceList(found), [
    page('https://a.example/1', 'A', true),
    page('https://b.example/2', 'B', true),
    page('https://c.example/3', 'c.example', false),
    page('https://d.example/4', 'D', false),
  ]);
});

test('sourceList: only an exact true counts as cited, and a page keeps its first title', () => {
  const out = R.sourceList([
    { url: 'https://a.example/', title: 'One', cited: 'true' },
    { url: 'https://b.example/', title: 'Two', cited: 1 },
    { url: 'https://c.example/', title: 'Three' },
    { url: 'https://a.example/', title: 'Other', cited: 'yes' },
  ]);
  assert.deepEqual(out.map((p) => [p.url, p.cited, p.title]), [
    ['https://a.example/', false, 'One'],
    ['https://b.example/', false, 'Two'],
    ['https://c.example/', false, 'Three'],
  ]);
});

test('sourceList: ten at most, and the cited ones win the places', () => {
  const many = [];
  for (let i = 1; i <= 12; i += 1) many.push(page(`https://s${i}.example/`, `S${i}`, i === 11 || i === 12));
  const kept = R.sourceList(many);
  assert.equal(kept.length, 10);
  assert.deepEqual(kept.map((p) => p.url), [
    'https://s11.example/', 'https://s12.example/', 'https://s1.example/', 'https://s2.example/',
    'https://s3.example/', 'https://s4.example/', 'https://s5.example/', 'https://s6.example/',
    'https://s7.example/', 'https://s8.example/',
  ]);
  assert.equal(R.sourceList(many.slice(0, 10)).length, 10);
  assert.equal(R.sourceList(many.slice(0, 9)).length, 9);
});

test('sourceList: a list the server kept comes back the same, and the input is left alone', () => {
  const kept = R.sourceList([
    page('https://a.example/', 'A', false), page('https://b.example/', 'B', true), page('https://c.example/', 'C', true),
  ]);
  assert.deepEqual(kept.map((p) => p.url), ['https://b.example/', 'https://c.example/', 'https://a.example/']);
  assert.deepEqual(R.sourceList(kept), kept);
  const frozen = Object.freeze([
    Object.freeze(page('https://a.example/', 'A', false)), Object.freeze(page('https://a.example/', 'A', true)),
  ]);
  assert.deepEqual(R.sourceList(frozen), [page('https://a.example/', 'A', true)]);
  assert.deepEqual(Object.keys(R.sourceList([{ url: BASE, title: 't', cited: true, extra: 1 }])[0]),
    ['url', 'title', 'cited']);
  for (const bad of [undefined, null, 'x', 5, {}, true]) assert.deepEqual(R.sourceList(bad), [], String(bad));
});

test('sourceList: an unsafe address never comes through, whatever the title says', () => {
  const out = R.sourceList([
    page('javascript:alert(1)', 'Click', true), page('data:text/html,x', 'Data', true),
    page('https://user@evil.example/', 'Login', false), page('https://ok.example/a b', 'Space', false),
    page('https://ok.example/', '<b>bold</b> ‮title', false),
  ]);
  assert.deepEqual(out, [page('https://ok.example/', '<b>bold</b> title', false)]);
});

// ---- the pages a bot opened (a tool chip that links to the page)

test('toolPage: a page that was opened gives its address, site, title and tooltip', () => {
  assert.deepEqual(R.toolPage({ name: 'read_page', ok: true, url: 'https://example.com/docs?x=1', title: 'The docs' }), {
    url: 'https://example.com/docs?x=1', host: 'example.com', title: 'The docs',
    tip: 'The docs · https://example.com/docs?x=1',
  });
  // No title: the site's name stands in, and the tooltip is then just the address (the name would say it twice).
  assert.deepEqual(R.toolPage({ ok: true, url: 'https://www.Example.com/a' }), {
    url: 'https://www.Example.com/a', host: 'example.com', title: 'example.com', tip: 'https://www.Example.com/a',
  });
  assert.equal(R.toolPage({ ok: true, url: BASE, title: '  example.com  ' }).tip, BASE);
  assert.equal(R.toolPage({ ok: true, url: 'http://127.0.0.1:8080/x', title: '' }).host, '127.0.0.1');
});

test('toolPage: a tool that failed, or never opened a page, is no link', () => {
  const frozen = Object.freeze({ ok: false, url: BASE, title: 'T' });
  assert.equal(R.toolPage(frozen), null);
  for (const ok of [false, 'true', 1, 'yes', null, undefined, {}, []]) {
    assert.equal(R.toolPage({ ok, url: BASE, title: 'T' }), null, 'ok: ' + JSON.stringify(ok));
  }
  assert.equal(R.toolPage({ url: BASE }), null, 'no ok at all');
  assert.equal(R.toolPage({ ok: true }), null, 'ok but no address (any other tool)');
  for (const bad of [undefined, null, 'x', 7, true, [], () => {}]) assert.equal(R.toolPage(bad), null, String(bad));
});

test('toolPage: an address that is not safe to open never becomes a link, whatever the tool says', () => {
  const unsafe = [
    'javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'ftp://example.com/',
    '//example.com/', 'example.com', 'https://', 'https:///x', 'https://user@example.com/', 'https://u:p@example.com/',
    'https://example.com/a b', 'https://example.com/"x', 'https://example.com/<x>', 'https://example.com/a\\b',
    'https://example.com/\u0000', ' ', '', undefined, null, 42, {}, [], true,
  ];
  for (const url of unsafe) assert.equal(R.toolPage({ ok: true, url, title: 'x' }), null, String(url));
  assert.equal(R.toolPage({ ok: true, url: 'https://example.com/' + 'a'.repeat(2000), title: 'x' }), null, '2020 bytes');
  assert.ok(R.toolPage({ ok: true, url: 'https://example.com/' + 'a'.repeat(1980), title: 'x' }), 'exactly 2000 bytes');
});

test('toolPage: the title is tidied and cut like a source title, and the tooltip holds the whole address', () => {
  assert.equal(R.MAX_TIP_URL, undefined, 'the address under the pointer is never cut, so there is no limit to name');
  assert.equal(R.toolPage({ ok: true, url: BASE, title: ' Hello \n  world\u202e ' }).title, 'Hello world');
  assert.equal(R.toolPage({ ok: true, url: BASE, title: 'T'.repeat(300) }).title, 'T'.repeat(R.MAX_TITLE_CHARS));
  assert.equal(R.toolPage({ ok: true, url: BASE, title: '\u200b\u202e' }).title, 'example.com', 'only invisible');
  assert.equal(R.toolPage({ ok: true, url: BASE, title: 5 }).title, 'example.com', 'not text');
  // A form that was sent is a chip too: its address holds every word that was sent (up to 1,500 characters of them),
  // and the person sees all of it under the pointer, with nothing cut and no mark that something was.
  const long = BASE + 'a'.repeat(1900 - BASE.length); // 1,900 letters: far past the old cut at 200
  const sent = R.toolPage({ ok: true, url: long, title: 'T' });
  assert.equal(sent.tip, 'T · ' + long);
  assert.equal(sent.url, long);
  assert.ok(!sent.tip.includes('…'), 'no mark of a cut');
  const exact = R.toolPage({ ok: true, url: BASE + 'a'.repeat(1980), title: 'T' }); // exactly 2000 bytes, the most
  assert.equal(exact.tip, 'T · ' + BASE + 'a'.repeat(1980));
  assert.equal(R.toolPage({ ok: true, url: BASE, title: '' }).tip, BASE, 'no title: the address alone');
});

test('toolPage: an address with letters outside the basic range comes through whole', () => {
  const emoji = BASE + '\u{1F600}'.repeat(300); // 320 letters, 1220 bytes
  const out = R.toolPage({ ok: true, url: emoji, title: 'T' });
  assert.equal(out.url, emoji);
  assert.equal(out.tip, 'T · ' + emoji);
  assert.equal(Array.from(out.tip).length, 'T · '.length + 320);
  assert.doesNotThrow(() => encodeURIComponent(out.tip), 'no lone half of a pair was left behind');
});

test('toolPage: the answer is a fresh object with these four fields, and the tool is left alone', () => {
  const tool = Object.freeze({ name: 'read_page', ok: true, url: BASE, title: 'T', summary: 'Read example.com' });
  const first = R.toolPage(tool);
  assert.deepEqual(Object.keys(first), ['url', 'host', 'title', 'tip']);
  first.url = 'changed';
  assert.equal(R.toolPage(tool).url, BASE);
});

// ---- the searches of a reply

test('queryList: text only, one line each, 200 letters at most, six at most, none dropped for being the same', () => {
  assert.deepEqual(R.queryList(['  cats \n and dogs ', '', '   ', 7, null, 'ok']), ['cats and dogs', 'ok']);
  assert.equal(R.queryList(['q'.repeat(300)])[0], 'q'.repeat(200));
  assert.deepEqual(R.queryList(['a', 'b', 'c', 'd', 'e', 'f', 'g']), ['a', 'b', 'c', 'd', 'e', 'f']);
  assert.deepEqual(R.queryList(['', '', 'a', 'b', 'c', 'd', 'e', 'f', 'g']), ['a', 'b', 'c', 'd', 'e', 'f']);
  assert.deepEqual(R.queryList(['x', 'x']), ['x', 'x']);
  assert.deepEqual(R.queryList(['a‮b', '​']), ['ab']);
  for (const bad of [undefined, null, 'x', 5, {}, true]) assert.deepEqual(R.queryList(bad), [], String(bad));
});

// ---- the thinking summary

test('thoughtOf: lines are kept, line ends are made the same, the ends are trimmed', () => {
  assert.equal(R.thoughtOf('  First.\r\nSecond.\rThird.\n\n'), 'First.\nSecond.\nThird.');
  assert.equal(R.thoughtOf('line 1\n\nline 3'), 'line 1\n\nline 3');
  assert.equal(R.thoughtOf('a\u0000b\u0000'), 'ab');
  assert.equal(R.thoughtOf('\n\n  Because of scattering.  \n'), 'Because of scattering.');
  assert.equal(R.thoughtOf(''), '');
  for (const bad of [undefined, null, 5, {}, [], true]) assert.equal(R.thoughtOf(bad), '', String(bad));
});

test('thoughtOf: 20000 letters at most, counted as letters, and a long text is quick', () => {
  assert.equal(R.thoughtOf('x'.repeat(20000)).length, 20000);
  assert.equal(R.thoughtOf('x'.repeat(20001)).length, 20000);
  assert.equal(Array.from(R.thoughtOf('😀'.repeat(20001))).length, 20000, 'an emoji is one letter');
  assert.equal(R.thoughtOf('x'.repeat(19999) + ' ' + 'y'.repeat(5)), 'x'.repeat(19999), 'cut, then trimmed');
  const started = Date.now();
  assert.equal(R.thoughtOf('x'.repeat(5000000)).length, 20000);
  assert.ok(Date.now() - started < 1000);
});

test('spanWords: seconds, minutes and hours, rounded to the nearest second and never under one', () => {
  const table = [
    [0, '1 s'], [1, '1 s'], [499, '1 s'], [500, '1 s'], [1000, '1 s'], [1499, '1 s'], [1500, '2 s'], [7000, '7 s'],
    [59000, '59 s'], [59499, '59 s'], [59500, '1 min'], [60000, '1 min'], [65000, '1 min 5 s'], [119999, '2 min'],
    [120000, '2 min'], [3599499, '59 min 59 s'], [3599500, '1 h'], [3600000, '1 h'], [3720000, '1 h 2 min'],
    [7200000, '2 h'], [7260000, '2 h 1 min'], [86400000, '24 h'],
  ];
  for (const [ms, words] of table) assert.equal(R.spanWords(ms), words, `${ms} ms`);
});

test('thoughtLabel: the words on a closed thinking block', () => {
  const table = [
    [0, 'Thought for a moment'], [999, 'Thought for a moment'], [1000, 'Thought for 1 s'], [7000, 'Thought for 7 s'],
    [65000, 'Thought for 1 min 5 s'], [120000, 'Thought for 2 min'], [86400000, 'Thought for 24 h'],
    [86400001, 'Thought'], [-1, 'Thought'], [NaN, 'Thought'], [Infinity, 'Thought'], ['7000', 'Thought'],
    [null, 'Thought'], [undefined, 'Thought'], [{}, 'Thought'], [true, 'Thought'],
  ];
  for (const [ms, words] of table) assert.equal(R.thoughtLabel(ms), words, String(ms));
});

test('thinkingLabel: the words on the open block, with the time so far after the first second', () => {
  const table = [
    [0, 'Thinking…'], [999, 'Thinking…'], [1000, 'Thinking… 1 s'], [4000, 'Thinking… 4 s'],
    [65000, 'Thinking… 1 min 5 s'], [86400000, 'Thinking… 24 h'], [86400001, 'Thinking…'],
    [-5, 'Thinking…'], [NaN, 'Thinking…'], [undefined, 'Thinking…'], ['4000', 'Thinking…'],
  ];
  for (const [ms, words] of table) assert.equal(R.thinkingLabel(ms), words, String(ms));
});

// ---- the switches

test('switchesFrom: what was saved comes back, and anything that is not exactly true is off', () => {
  assert.deepEqual(R.switchesFrom('{"think":true,"search":false}'), { think: true, search: false });
  assert.deepEqual(R.switchesFrom('{"think":false,"search":true}'), { think: false, search: true });
  assert.deepEqual(R.switchesFrom({ think: true, search: true }), { think: true, search: true });
  const off = { think: false, search: false };
  const bad = [
    null, undefined, '', 'junk', '[]', '5', 'true', '"x"', 'null', '{', '{"think":"true","search":1}',
    '{"think":null}', '{"think":"yes"}', [], ['think'], 5, true, '[true,true]',
  ];
  for (const raw of bad) assert.deepEqual(R.switchesFrom(raw), off, JSON.stringify(raw));
  assert.deepEqual(R.switchesFrom('{"think":true,"search":true,"other":true}'), { think: true, search: true });
});

test('switchesText: both switches as text, and it reads back as it was', () => {
  assert.equal(R.switchesText({ think: true, search: false }), '{"think":true,"search":false}');
  assert.equal(R.switchesText({ think: false, search: true }), '{"think":false,"search":true}');
  assert.equal(R.switchesText({}), '{"think":false,"search":false}');
  assert.equal(R.switchesText(undefined), '{"think":false,"search":false}');
  assert.equal(R.switchesText({ think: 'yes', search: 1 }), '{"think":false,"search":false}');
  for (const think of [true, false]) {
    for (const search of [true, false]) {
      assert.deepEqual(R.switchesFrom(R.switchesText({ think, search })), { think, search });
    }
  }
});

test('requestFor: a message carries only the switches that are on, and none when they cannot be used', () => {
  assert.deepEqual(R.requestFor({ think: true, search: true }, ''), { think: true, search: true });
  assert.deepEqual(R.requestFor({ think: true, search: false }), { think: true });
  assert.deepEqual(R.requestFor({ think: false, search: true }), { search: true });
  assert.deepEqual(R.requestFor({ think: false, search: false }), {});
  assert.deepEqual(R.requestFor({ think: true, search: true }, R.reasonFor('local')), {});
  assert.deepEqual(R.requestFor({ think: true, search: true }, R.reasonFor('console')), {});
  assert.deepEqual(R.requestFor({ think: true, search: true }, R.reasonFor('claude')), { think: true, search: true });
  assert.deepEqual(R.requestFor({ think: 'yes', search: 1 }), {});
  for (const none of [null, undefined]) assert.deepEqual(R.requestFor(none), {});
});

test('reasonFor: the words shown when a bot cannot think or search, and nothing for any other kind', () => {
  assert.equal(R.reasonFor('local'),
    'A model on this PC cannot think out loud or search the web. Pick a Claude model to use this.');
  assert.equal(R.reasonFor('console'), 'A bot that answers through the Console cannot think out loud or search the web.');
  for (const other of ['', 'claude', 'LOCAL', 'constructor', '__proto__', 'toString', 'hasOwnProperty', undefined, null, 5]) {
    assert.equal(R.reasonFor(other), '', String(other));
  }
  assert.equal(R.PAUSE_NOTE, NOTE);
});

test('shortReasonFor: the same two reasons in a few words, and nothing for any other kind', () => {
  assert.equal(R.shortReasonFor('local'), 'Needs a Claude model');
  assert.equal(R.shortReasonFor('console'), 'Not for Console bots');
  for (const other of ['', 'claude', 'LOCAL', 'constructor', '__proto__', 'toString', undefined, null, 5]) {
    assert.equal(R.shortReasonFor(other), '', String(other));
  }
  // A reason that is short is never longer than the one it stands for, and both are there for the same kinds.
  for (const kind of Object.keys(R.REASONS)) {
    assert.ok(R.shortReasonFor(kind).length > 0 && R.shortReasonFor(kind).length < R.reasonFor(kind).length, kind);
  }
  assert.deepEqual(Object.keys(R.SHORT_REASONS), Object.keys(R.REASONS));
});

test('pillsFor: what the two pills show, for every saved choice and every kind of bot', () => {
  const both = { think: true, search: true };
  const none = { think: false, search: false };
  // A bot that can use them: each pill looks as it was saved, and nothing is said beside them.
  assert.deepEqual(R.pillsFor(both, ''), {
    think: { pressed: true, blocked: false }, search: { pressed: true, blocked: false }, note: '', reason: '',
  });
  assert.deepEqual(R.pillsFor({ think: true, search: false }, '').think, { pressed: true, blocked: false });
  assert.deepEqual(R.pillsFor({ think: true, search: false }, '').search, { pressed: false, blocked: false });
  assert.deepEqual(R.pillsFor({ think: false, search: true }, '').think, { pressed: false, blocked: false });
  assert.deepEqual(R.pillsFor({ think: false, search: true }, '').search, { pressed: true, blocked: false });
  assert.deepEqual(R.pillsFor(none, 'claude').think, { pressed: false, blocked: false });
  // A model on this PC, or a Console bot: both are blocked and look off, whatever was saved, with the words for it.
  for (const kind of ['local', 'console']) {
    const pills = R.pillsFor(both, kind);
    assert.deepEqual(pills.think, { pressed: false, blocked: true }, kind);
    assert.deepEqual(pills.search, { pressed: false, blocked: true }, kind);
    assert.equal(pills.note, R.shortReasonFor(kind));
    assert.equal(pills.reason, R.reasonFor(kind));
  }
  // The saved choice is not changed by looking: the pills for a Claude model come back as they were.
  assert.deepEqual(R.pillsFor(both, ''), R.pillsFor(both, undefined));
  // Missing or damaged switches are off, and nothing throws.
  for (const bad of [null, undefined, {}, { think: 'yes', search: 1 }, 'text', 5]) {
    const pills = R.pillsFor(bad, '');
    assert.deepEqual([pills.think.pressed, pills.search.pressed], [false, false], JSON.stringify(bad));
  }
  // A pill is pressed only for an exact true, so the page and requestFor agree on what is on.
  for (const switches of [both, none, { think: true, search: false }, { think: false, search: true }]) {
    for (const kind of ['', 'local', 'console']) {
      const pills = R.pillsFor(switches, kind);
      const sent = R.requestFor(switches, R.reasonFor(kind));
      assert.equal(pills.think.pressed, sent.think === true, JSON.stringify([switches, kind]));
      assert.equal(pills.search.pressed, sent.search === true, JSON.stringify([switches, kind]));
    }
  }
});

// ---- the advice under a refused request

test('hintFor: a refused request or model that was sent with Think or Search on gets the advice, once and in these words', () => {
  const HINT = 'Think or Search may not work with this model. Try turning it off under the text box.';
  assert.equal(R.REFUSED_HINT, HINT);
  for (const kind of ['bad_request', 'model']) {
    assert.equal(R.hintFor(kind, { think: true, search: false }), HINT, kind);
    assert.equal(R.hintFor(kind, { think: false, search: true }), HINT, kind);
    assert.equal(R.hintFor(kind, { think: true, search: true }), HINT, kind);
    // Sent with both switches off: the switches are not the cause, so there is no advice.
    assert.equal(R.hintFor(kind, { think: false, search: false }), '', kind);
    assert.equal(R.hintFor(kind, {}), '', kind);
    assert.equal(R.hintFor(kind, null), '', kind);
    assert.equal(R.hintFor(kind, undefined), '', kind);
    assert.equal(R.hintFor(kind), '', kind);
  }
});

test('hintFor: no advice for an error that Think and Search cannot cause, even when both were on', () => {
  const both = { think: true, search: true };
  const others = ['auth', 'forbidden', 'rate', 'too_large', 'server', 'network', 'connection', 'storage', 'local_off',
    'local_missing', 'local_memory', 'local', 'open', 'other', '', undefined, null, 'Model', 'BAD_REQUEST', 'toString', 'constructor'];
  for (const kind of others) assert.equal(R.hintFor(kind, both), '', String(kind));
});

test('hintFor: only an exact true counts, so a damaged saved reply never shows the advice', () => {
  for (const bad of ['true', 'yes', 1, 2, [], {}, 'think', ' true ']) {
    assert.equal(R.hintFor('bad_request', { think: bad, search: bad }), '', JSON.stringify(bad));
  }
  // A number or a string where the object should be is no object at all.
  for (const bad of [true, 1, 'think', ['think'], () => true]) {
    assert.equal(R.hintFor('bad_request', bad), '', String(bad));
  }
});

test('hintFor: the words are the ones the page puts on the pills, so it names a switch the page really has', () => {
  assert.match(R.REFUSED_HINT, /Think/);
  assert.match(R.REFUSED_HINT, /Search/);
  assert.match(R.REFUSED_HINT, /under the text box/);
  assert.ok(R.REFUSED_HINT.length < 120);
});

// ---- Claude's usage limit, and the model on this PC that carries on

const LEAD = 'A model on this PC could carry on while the limit lasts. ';

test('isLimit: only a rate limit and an empty balance are the usage limit', () => {
  assert.equal(R.isLimit('rate'), true);
  assert.equal(R.isLimit('credits'), true);
  for (const kind of ['auth', 'forbidden', 'model', 'too_large', 'bad_request', 'server', 'network', 'connection', 'local',
    '', 'Rate', 'RATE', 'toString', 'constructor', undefined, null, 0, ['rate']]) {
    assert.equal(R.isLimit(kind), false, String(kind));
  }
});

test('limitHint: says how to get a model on this PC to carry on, and nothing when that is not the problem', () => {
  // Off, with a model that fits and is installed: say how to turn it on.
  assert.equal(R.limitHint({ on: false, ready: false, model: 'qwen3:8b', note: '' }), LEAD + 'Turn that on in Settings, under Local AI.');
  // Off with nothing to carry on with: say what is missing, as for a switch that is on.
  const note = 'Ollama is not installed on this PC. Get it in Local AI first.';
  assert.equal(R.limitHint({ on: false, ready: false, model: '', note }), LEAD + note);
  assert.equal(R.limitHint({ on: false, ready: false, model: '', note: '' }), '');
  assert.equal(R.limitHint({ on: true, ready: false, note }), LEAD + note);
  // Ready: the limit came where a model on this PC could not help, so there is nothing to add.
  assert.equal(R.limitHint({ on: true, ready: true, model: 'qwen3:8b', note: '' }), '');
  assert.equal(R.limitHint({ on: false, ready: true, model: 'qwen3:8b', note: '' }), ''); // cannot be, but never wrong advice
  // Not known yet, or not understood: no advice rather than wrong advice.
  for (const bad of [undefined, null, 'on', 5, true, [], {}, { on: 'yes' }, { on: 1 }, { on: null }, { on: true }, { on: true, ready: 'no' }]) {
    assert.equal(R.limitHint(bad), '', JSON.stringify(bad));
  }
  assert.equal(R.limitHint({ on: true, ready: false, note: '' }), '');
  assert.equal(R.limitHint({ on: true, ready: false, note: '   \n  ' }), '');
  assert.equal(R.limitHint({ on: true, ready: false, note: 42 }), '');
  assert.equal(R.limitHint({ on: false, ready: false, model: 'x'.repeat(200), note: '' }), LEAD + 'Turn that on in Settings, under Local AI.');
});

test('limitHint: the server note is one tidy line of at most 200 letters', () => {
  assert.equal(R.limitHint({ on: true, ready: false, note: 'a\n\n  b\tc' }), LEAD + 'a b c');
  const hint = R.limitHint({ on: true, ready: false, note: 'x'.repeat(500) });
  assert.equal(hint, LEAD + 'x'.repeat(200));
});

test('hintFor: a limit error gets the limit advice, whatever Think and Search were', () => {
  const off = { on: false, ready: false, model: 'qwen3:8b', note: '' };
  for (const kind of ['rate', 'credits']) {
    assert.equal(R.hintFor(kind, { think: true, search: true }, off), LEAD + 'Turn that on in Settings, under Local AI.', kind);
    assert.equal(R.hintFor(kind, null, off), LEAD + 'Turn that on in Settings, under Local AI.', kind);
    assert.equal(R.hintFor(kind, { think: true }, { on: true, ready: true }), '', kind);
    assert.equal(R.hintFor(kind, { think: true }), '', kind); // no answer from the server yet
  }
  // The other errors do not look at it: a refused request still gets the Think and Search advice, and nothing else does.
  assert.equal(R.hintFor('bad_request', { think: true }, off), R.REFUSED_HINT);
  assert.equal(R.hintFor('model', { search: true }, off), R.REFUSED_HINT);
  for (const kind of ['auth', 'forbidden', 'server', 'network', 'local', '']) assert.equal(R.hintFor(kind, { think: true }, off), '', kind);
});

test('fellBackFrom: a saved or sent "fellBack" is checked before the page shows it', () => {
  assert.deepEqual(R.fellBackFrom({ model: 'qwen3:8b', why: 'rate' }), { model: 'qwen3:8b', why: 'rate' });
  assert.deepEqual(R.fellBackFrom({ model: 'qwen3:8b', why: 'credits' }), { model: 'qwen3:8b', why: 'credits' });
  assert.deepEqual(R.fellBackFrom({ model: ' qwen3:8b \n', why: 'other' }), { model: 'qwen3:8b', why: '' });
  assert.deepEqual(R.fellBackFrom({ model: 'qwen3:8b' }), { model: 'qwen3:8b', why: '' });
  for (const why of ['toString', 'constructor', '__proto__', 'hasOwnProperty', 5, null, ['rate'], {}]) {
    assert.equal(R.fellBackFrom({ model: 'm', why }).why, '', String(why));
  }
  assert.equal(R.fellBackFrom({ model: 'm'.repeat(200), why: 'rate' }).model.length, 80);
  for (const bad of [undefined, null, 'qwen3:8b', 5, true, [], {}, { model: '' }, { model: '   ' }, { model: 7 }, { why: 'rate' }]) {
    assert.equal(R.fellBackFrom(bad), null, JSON.stringify(bad));
  }
});

test('fellBackText: says who answered and why, in the words of the desktop notice', () => {
  assert.equal(R.fellBackText({ model: 'qwen3:8b', why: 'rate' }, 'Qwen3 8B'), 'Claude is too busy, so Qwen3 8B on this PC answered this one.');
  assert.equal(R.fellBackText({ model: 'qwen3:8b', why: 'credits' }, 'Qwen3 8B'), 'Claude is out of credits, so Qwen3 8B on this PC answered this one.');
  assert.equal(R.fellBackText({ model: 'qwen3:8b', why: '' }, 'Qwen3 8B'), "Claude's limit was reached, so Qwen3 8B on this PC answered this one.");
  assert.equal(R.fellBackText({ model: 'my-model:latest', why: 'rate' }), 'Claude is too busy, so my-model:latest on this PC answered this one.');
  assert.equal(R.fellBackText({ model: 'my-model:latest', why: 'rate' }, '  '), 'Claude is too busy, so my-model:latest on this PC answered this one.');
  for (const bad of [undefined, null, 'x', {}, { model: '' }]) assert.equal(R.fellBackText(bad, 'Qwen3 8B'), '', JSON.stringify(bad));
  // The page and the server say it alike: the two reasons are the ones limit_words (src/fallback.cpp) gives the notice.
  const server = fs.readFileSync(path.join(ROOT, 'src', 'fallback.cpp'), 'utf8');
  assert.ok(server.includes('"Claude is out of credits"') && server.includes('"Claude is too busy"'));
});

test('fallbackLine: the line under the Settings switch', () => {
  assert.equal(R.FALLBACK_OFF, "Off. When Claude's limit is reached, replies stop until it is over.");
  assert.equal(R.fallbackLine({ on: false, ready: false, model: 'qwen3:8b', label: 'Qwen3 8B', reason: '', note: '', cooling: false }), R.FALLBACK_OFF);
  assert.equal(R.fallbackLine({ on: true, ready: true, model: 'qwen3:8b', label: 'Qwen3 8B', reason: '', note: '', cooling: false }),
    'Qwen3 8B will carry on, and Claude is asked again two minutes later.');
  assert.equal(R.fallbackLine({ on: true, ready: true, model: 'qwen3:8b', label: 'Qwen3 8B', reason: '', note: '', cooling: true, limit: 'rate' }),
    "Claude's limit was reached, so Qwen3 8B is answering for now. Claude is asked again in a couple of minutes.");
  const note = 'No model that fits this PC well is installed. Get one in Local AI.';
  assert.equal(R.fallbackLine({ on: true, ready: false, model: '', label: '', reason: 'no_model', note, cooling: false }), note);
  // A damaged answer shows nothing; a ready model with no name shows the server's note, which is empty then.
  for (const bad of [undefined, null, 'on', 5, []]) assert.equal(R.fallbackLine(bad), '', JSON.stringify(bad));
  assert.equal(R.fallbackLine({ on: true, ready: true, label: '', note: '' }), '');
  assert.equal(R.fallbackLine({ on: 'yes', ready: true, label: 'Qwen3 8B' }), R.FALLBACK_OFF);
});

test('the server notes the page repeats are the ones src/app.cpp writes', () => {
  const server = fs.readFileSync(path.join(ROOT, 'src', 'app.cpp'), 'utf8');
  for (const note of ['Ollama is not installed on this PC. Get it in Local AI first.',
    'Ollama is not running. Start it in Local AI so it can carry on.',
    'No model that fits this PC well is installed. Get one in Local AI.']) {
    assert.ok(server.includes(note), note);
    assert.ok(R.limitHint({ on: true, ready: false, note }).endsWith(note), note);
  }
});

// ---- what an error can offer: a button to the settings that mend it
test('actionFor: a key that is not accepted opens the key box, and a model on this PC that cannot answer opens Local AI', () => {
  for (const kind of ['auth', 'forbidden']) assert.deepEqual(R.actionFor(kind), { label: 'Open key settings', tab: 'claude' }, kind);
  for (const kind of ['local_off', 'local_missing', 'local_memory', 'local']) {
    assert.deepEqual(R.actionFor(kind), { label: 'Open Local AI settings', tab: 'local' }, kind);
  }
});

test('actionFor: nothing else gets a button, including words that every object happens to have', () => {
  const none = ['rate', 'credits', 'server', 'network', 'connection', 'storage', 'model', 'bad_request', 'too_large', '', undefined, null, 5,
    '__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf'];
  for (const kind of none) assert.equal(R.actionFor(kind), null, String(kind));
});

test('actionFor: the answer is a copy, so changing it never changes the next one', () => {
  const first = R.actionFor('auth');
  first.label = 'changed';
  first.tab = 'changed';
  assert.deepEqual(R.actionFor('auth'), { label: 'Open key settings', tab: 'claude' });
});

test('actionFor: the tabs it names are Settings tabs, and the kinds are kinds the page has a title for', () => {
  const page = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  const block = /const ERROR_TITLES = \{([\s\S]*?)\};/.exec(app);
  assert.ok(block, 'web/app.js has no ERROR_TITLES');
  const titled = [...block[1].matchAll(/\b([a-z_]+):/g)].map((found) => found[1]);
  for (const kind of ['auth', 'forbidden', 'local_off', 'local_missing', 'local_memory', 'local']) {
    assert.ok(titled.includes(kind), kind + ' has no title on the page');
    assert.ok(page.includes('data-tab="' + R.actionFor(kind).tab + '"'), kind + ' names a tab Settings does not have');
  }
});
