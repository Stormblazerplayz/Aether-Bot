// Tests for web/icons.js: the fifteen bot faces.
// Run from the project folder:  node --test tests/test_icons.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const icons = require('../web/icons.js');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

// The tones a drawing may use (styles.css turns each into a shade of the bot's colour), plus the wall slices (wl),
// the soft shadow (sh) and the eyes group (eyes). The eyes group is new: every face keeps its eyes in one group so
// the bot rail can blink them (effects.css), so it is a class the drawing may use, though it is not a tone.
const TONES = ['w', 'a', 'b', 'c', 'd', 'k', 'g', 'y', 'x'];
const CLASSES = new Set([...TONES, 'wl', 'sh', 'eyes']);
const SHAPES = new Set(['g', 'path', 'rect', 'circle', 'ellipse']);

// Reads markup tag by tag. It fails on a tag that is not closed, a closing tag with no opener, an attribute without
// quotes and any text between tags. Returns every opening tag as { name, attrs: { key: value } }.
function parse(markup) {
  const found = [];
  const open = [];
  const tag = /<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w:-]+="[^"<>]*")*)\s*(\/?)>/g;
  let at = 0;
  let m;
  while ((m = tag.exec(markup))) {
    assert.equal(markup.slice(at, m.index).trim(), '', 'text between tags: ' + markup.slice(at, m.index).slice(0, 60));
    at = tag.lastIndex;
    const [, closing, name, attrText, selfClosing] = m;
    if (closing) {
      assert.equal(open.pop(), name, 'a </' + name + '> that does not match what is open');
      continue;
    }
    const attrs = {};
    for (const a of attrText.matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[a[1]] = a[2];
    found.push({ name, attrs });
    if (!selfClosing) open.push(name);
  }
  assert.equal(markup.slice(at).trim(), '', 'something is left after the last tag');
  assert.deepEqual(open, [], 'tags that were never closed');
  return found;
}

const count = (text, piece) => text.split(piece).length - 1;

test('the fifteen names are the ones the server knows, in the same order', () => {
  const list = /kBotIcons\[\]\s*=\s*\{([^}]*)\}/.exec(read('src/config.h'));
  assert.ok(list, 'kBotIcons is not in src/config.h');
  const server = [...list[1].matchAll(/"([a-z]+)"/g)].map((m) => m[1]);
  assert.equal(server.length, 15);
  assert.deepEqual(icons.NAMES, server);
  assert.deepEqual(Object.keys(icons.ART), server);
  assert.deepEqual(Object.keys(icons.LABELS), server);
  for (const name of server) assert.match(icons.LABELS[name], /^[A-Z][a-z]+$/, name);
  assert.equal(new Set(Object.values(icons.LABELS)).size, 15, 'two faces share a label');
});

test('every face is well-formed markup and paints only with the shared tones', () => {
  for (const name of icons.NAMES) {
    for (const small of [false, true]) {
      const label = name + (small ? ' (small)' : '');
      const markup = icons.art(name, small);
      const tags = parse(markup);
      assert.ok(tags.length > 15, label + ' draws almost nothing');
      for (const tag of tags) {
        assert.ok(SHAPES.has(tag.name), label + ': <' + tag.name + '> is not a shape the faces use');
        for (const [key, value] of Object.entries(tag.attrs)) {
          if (key === 'class') {
            for (const cls of value.split(/\s+/)) assert.ok(CLASSES.has(cls), label + ': unknown class ' + cls);
          } else if (key === 'fill') {
            assert.match(value, /^(none|url\(#aeShade\))$/, label);
          } else if (key === 'stroke') {
            assert.equal(value, 'none', label + ': a stroke colour is set on a shape; the tones do that');
          } else if (key === 'filter') {
            assert.match(value, /^url\(#ae(Clay|Soft)\)$/, label);
          } else if (key === 'style') {
            assert.match(value, /^--t:color-mix\(in srgb, var\(--td\) \d+%, var\(--tc\)\)$/, label);
          }
        }
      }
      // no colour of its own anywhere: only references to the shared filters and the shade
      const bare = markup.replace(/url\(#ae\w+\)/g, '');
      assert.doesNotMatch(bare, /#|\brgba?\(|\bhsla?\(|\b(red|green|blue|white|black)\b/, label);
      // a face has something dark or glowing on it (eyes, a screen, a mouth)
      assert.match(markup, /class="(k|g)"/, label + ' has no eyes');
    }
  }
});

test('everything a face points at is in the shared filters, which are well-formed too', () => {
  const ids = [...icons.DEFS.matchAll(/\bid="([\w-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ['aether-icon-defs', 'aeClay', 'aeSoft', 'aeShade']);
  parse(icons.DEFS);
  assert.doesNotMatch(icons.DEFS, /script|on\w+=|href/i);
  for (const name of icons.NAMES) {
    for (const ref of icons.art(name).matchAll(/url\(#(\w+)\)/g)) {
      assert.ok(ids.includes(ref[1]), name + ' -> ' + ref[1]);
    }
  }
});

test('no two faces are the same, and each is a lot of drawing, not a few boxes', () => {
  const all = icons.NAMES.map((name) => icons.art(name));
  assert.equal(new Set(all).size, 15);
  for (const [i, markup] of all.entries()) {
    // a wall of slices behind the front is what makes a face 2.5D, not flat
    assert.ok(count(markup, 'class="wl"') >= 10, icons.NAMES[i] + ' has no wall to speak of');
    assert.ok(count(markup, 'url(#aeClay)') >= 1, icons.NAMES[i] + ' has no lit edge');
    assert.equal(count(markup, 'class="sh"'), 1, icons.NAMES[i] + ' needs one soft shadow');
  }
});

test('the same name always draws the same picture, whatever was drawn before', () => {
  const first = icons.NAMES.map((name) => icons.art(name));
  icons.art('bolt', true); // a small one in between
  assert.deepEqual(icons.NAMES.map((name) => icons.art(name)), first);
  assert.equal(icons.art('paw', true), icons.art('paw', true));
  assert.equal(icons.art('paw', false), icons.art('paw'));
});

test('a face that fails does not leave the "small" setting switched on', () => {
  const real = icons.ART.bolt;
  icons.ART.bolt = () => { throw new Error('this face fails'); };
  try {
    assert.throws(() => icons.art('bolt', true), /this face fails/);
  } finally {
    icons.ART.bolt = real;
  }
  // a face drawn on its own (no art() in front, so nothing sets the flag) must still be the full one
  assert.match(icons.ART.robot(), /url\(#aeClay\)/, 'the setting stayed on after the failure');
  assert.equal(icons.ART.robot(), icons.art('robot'));
  assert.equal(icons.art('bolt'), real());
});

test('a name that is not one of the fifteen draws the robot', () => {
  for (const name of ['', 'nope', 'Bolt', 'ROBOT', undefined, null, 42, {}, 'constructor', '__proto__', 'toString',
    'hasOwnProperty', 'valueOf']) {
    assert.equal(icons.art(name), icons.art('robot'), String(name));
    assert.equal(icons.art(name, true), icons.art('robot', true), String(name) + ' (small)');
  }
});

test('the tiny avatars are drawn lighter: fewer slices, no lit-edge filter', () => {
  for (const name of icons.NAMES) {
    const full = icons.art(name);
    const small = icons.art(name, true);
    assert.ok(small.length < full.length, name + ': small is not smaller');
    assert.ok(count(small, 'class="wl"') * 2 < count(full, 'class="wl"'), name + ': not half the slices');
    assert.equal(count(small, 'url(#aeClay)'), 0, name + ' small still uses the edge filter');
    assert.ok(count(small, 'class="wl"') >= 4, name + ' small has no wall at all');
  }
});

test('svg() wraps the drawing and puts the shared filters in the page once', () => {
  const put = [];
  globalThis.document = {
    body: { insertAdjacentHTML: (where, html) => put.push([where, html]) },
    getElementById: (id) => (id === 'aether-icon-defs' && put.length ? {} : null),
  };
  try {
    const wrap = (inner) => '<svg viewBox="0 0 24 24" aria-hidden="true">' + inner + '</svg>';
    assert.equal(icons.svg('bolt'), wrap(icons.art('bolt')));
    assert.equal(icons.svg('paw', true), wrap(icons.art('paw', true)));
    icons.svg('robot');
    assert.equal(put.length, 1);
    assert.deepEqual(put[0], ['afterbegin', icons.DEFS]);
  } finally {
    delete globalThis.document;
  }
  // before the page has a body there is nowhere to put them, and that is fine
  globalThis.document = { body: null, getElementById: () => null };
  try {
    assert.match(icons.svg('code'), /^<svg /);
  } finally {
    delete globalThis.document;
  }
  assert.match(icons.svg('code'), /^<svg /); // and without a page at all
});

test('styles.css knows every tone the faces use', () => {
  const css = read('web/styles.css');
  for (const tone of TONES) {
    const rule = new RegExp('\\.avatar svg \\.' + tone + ' \\{ --t: var\\(--t' + tone + '\\); \\}');
    assert.match(css, rule, 'rule for .' + tone);
    assert.match(css, new RegExp('--t' + tone + ':'), 'colour --t' + tone);
  }
  const paint = /\.avatar svg :is\(([^)]*)\) \{ fill: var\(--t\); stroke: var\(--t\); \}/.exec(css);
  assert.ok(paint, 'the rule that paints the tones is missing');
  assert.deepEqual(paint[1].split(',').map((s) => s.trim().slice(1)).sort(), [...TONES, 'wl'].sort());
  assert.match(css, /\.avatar svg \.sh \{ opacity: [\d.]+; \}/);
});
