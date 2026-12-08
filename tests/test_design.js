// Checks that every stylesheet of the page speaks the one design system: the tokens at the top of web/styles.css.
// A radius, a font size, a gap, a duration, a layer or a colour is written as a token, not as a number, so one change
// to a token changes the whole app and no screen can drift away from the rest.
// Run with: node --test tests/test_design.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const WEB = path.resolve(__dirname, '..', 'web');
const SHEETS = ['styles.css', 'effects.css', 'teams.css'];
const read = (name) => fs.readFileSync(path.join(WEB, name), 'utf8');

// The widths a layout may change at. CSS cannot read a token inside a media query, so the list lives here.
const BREAKPOINTS = [480, 520, 560, 640, 1100, 1101, 1320, 1340];
// The same for @container, which asks how wide the top bar is rather than the window (the bar is the container).
const CONTAINER_BREAKPOINTS = [720, 860];
// A gap, a padding or a margin above this is a size of the layout (a drawer, a column), not part of the spacing scale.
const SPACE_LIMIT = 48;
// An animation this long or longer is an ambient loop and keeps its own length; one under 50 ms is a reset.
const AMBIENT_SECONDS = 0.8;
const RESET_SECONDS = 0.05;

// ---- a small CSS reader: every rule with the at-rules around it and its declarations
function parse(source) {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  let i = 0;

  function declarations(rule) {
    let buf = '';
    let depth = 0;
    let quote = '';
    const flush = () => {
      const decl = buf.trim();
      buf = '';
      const colon = decl.indexOf(':');
      if (colon > 0) rule.decls.push({ prop: decl.slice(0, colon).trim().toLowerCase(), value: decl.slice(colon + 1).trim() });
    };
    while (i < text.length) {
      const ch = text[i];
      i += 1;
      if (quote) { buf += ch; if (ch === quote) quote = ''; continue; }
      if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
      if (ch === '(') depth += 1;
      if (ch === ')') depth -= 1;
      if (depth === 0 && ch === ';') { flush(); continue; }
      if (depth === 0 && ch === '}') { flush(); return; }
      buf += ch;
    }
    flush();
  }

  function body(context) {
    let buf = '';
    let depth = 0;
    let quote = '';
    while (i < text.length) {
      const ch = text[i];
      i += 1;
      if (quote) { buf += ch; if (ch === quote) quote = ''; continue; }
      if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
      if (ch === '(') depth += 1;
      if (ch === ')') depth -= 1;
      if (depth === 0 && ch === '{') {
        const prelude = buf.trim().replace(/\s+/g, ' ');
        buf = '';
        if (/^@(media|supports|layer|container)\b/.test(prelude)) {
          body(context.concat(prelude));
        } else if (/^@keyframes\b/.test(prelude)) {
          rules.push({ kind: 'keyframes', name: prelude.split(' ')[1], selector: prelude, context, decls: [] });
          body(context.concat(prelude));
        } else {
          const rule = { kind: /^@property\b/.test(prelude) ? 'property' : 'style', selector: prelude, context, decls: [] };
          rules.push(rule);
          declarations(rule);
        }
        continue;
      }
      if (depth === 0 && ch === '}') return;
      buf += ch;
    }
  }

  body([]);
  return rules;
}

// Splits a value where the test says so, outside brackets and quotes.
function splitTop(value, isSeparator) {
  const out = [];
  let buf = '';
  let depth = 0;
  let quote = '';
  for (const ch of value) {
    if (quote) { buf += ch; if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
    if (ch === '(') depth += 1;
    if (ch === ')') depth -= 1;
    if (depth === 0 && isSeparator(ch)) { if (buf.trim()) out.push(buf.trim()); buf = ''; continue; }
    buf += ch;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}
const words = (value) => splitTop(value, (ch) => /\s/.test(ch));
const commas = (value) => splitTop(value, (ch) => ch === ',');

const isToken = (part, prefix) => new RegExp('^var\\(--' + prefix + '-[a-z0-9-]+\\)$').test(part);
const isFunction = (part) => /^(calc|min|max|clamp)\(/.test(part);
const PX = /^-?\d+(\.\d+)?px$/;
const TIME = /^(\d*\.?\d+)(ms|s)$/;
const seconds = (part) => {
  const m = TIME.exec(part);
  return m ? Number(m[1]) / (m[2] === 'ms' ? 1000 : 1) : null;
};

const SPACE_PROPS = /^(padding|margin)(-(top|right|bottom|left|inline|block)(-(start|end))?)?$|^(gap|row-gap|column-gap)$/;
const RADIUS_PROPS = /^border(-(top|bottom)-(left|right))?-radius$/;
const ANIMATION_WORDS = new Set(['ease', 'ease-in', 'ease-out', 'ease-in-out', 'linear', 'infinite', 'alternate',
  'alternate-reverse', 'reverse', 'normal', 'forwards', 'backwards', 'both', 'none', 'paused', 'running', 'step-start',
  'step-end', 'initial', 'inherit']);

// A colour that is only light or dark (white and black at some strength) may be written out. Any other colour is a token.
function chromaticLiterals(value) {
  const found = [];
  const bare = value.replace(/url\([^)]*\)/g, 'url()');
  for (const m of bare.matchAll(/#([0-9a-fA-F]{3,8})\b/g)) {
    const hex = m[1].toLowerCase();
    if (!/^(0{3,8}|f{3,8})$/.test(hex)) found.push(m[0]);
  }
  for (const m of bare.matchAll(/(rgba?|hsla?)\(([^)]*)\)/g)) {
    const nums = m[2].split(/[\s,\/]+/).map(Number);
    const neutral = m[1].startsWith('rgb') && nums[0] === nums[1] && nums[1] === nums[2] && (nums[0] === 0 || nums[0] === 255);
    if (!neutral) found.push(m[0]);
  }
  return found;
}

// ---- the lint: returns one line per problem, each starting with the name of the rule that found it
function lint(sheets, jsNames) {
  const problems = [];
  const parsed = {};
  for (const [name, source] of Object.entries(sheets)) parsed[name] = parse(source);

  const defined = new Set(jsNames || []);
  const scoped = new Set();
  const keyframes = new Map();
  for (const rules of Object.values(parsed)) {
    for (const rule of rules) {
      if (rule.kind === 'property') defined.add(rule.selector.replace(/^@property\s+/, ''));
      for (const decl of rule.decls) {
        if (!decl.prop.startsWith('--')) continue;
        defined.add(decl.prop);
        if (rule.kind === 'style' && rule.selector !== ':root') scoped.add(decl.prop);
      }
    }
  }

  for (const [file, rules] of Object.entries(parsed)) {
    for (const rule of rules) {
      const where = (decl) => file + ': ' + rule.selector + ' { ' + decl.prop + ': ' + decl.value + ' }';
      const add = (id, decl, message) => problems.push(id + ': ' + where(decl) + ' - ' + message);

      if (rule.kind === 'keyframes') {
        if (keyframes.has(rule.name)) problems.push('keyframes-twice: @keyframes ' + rule.name + ' is written twice (' + keyframes.get(rule.name) + ' and ' + file + '), and the second one silently replaces the first');
        keyframes.set(rule.name, file);
      }
      for (const context of rule.context) {
        const allowed = /^@container\b/.test(context) ? CONTAINER_BREAKPOINTS : BREAKPOINTS;
        for (const m of context.matchAll(/\((min|max)-width:\s*(\d+)px\)/g)) {
          if (!allowed.includes(Number(m[2]))) problems.push('breakpoint: ' + file + ': "' + context + '" is not one of ' + allowed.join(', '));
        }
      }

      for (const decl of rule.decls) {
        const { prop, value } = decl;
        const isDefinition = prop.startsWith('--');
        // every var() must name something that exists
        for (const m of value.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)\s*([,)])/g)) {
          if (m[2] === ')' && !defined.has(m[1])) add('undefined-var', decl, m[1] + ' is not defined anywhere');
          if (rule.selector === ':root' && isDefinition && m[2] === ')' && scoped.has(m[1])) {
            add('root-reads-theme', decl, m[1] + ' only exists on <body> (or deeper), so here it would always be its first value; define this token on <body>');
          }
        }
        if (isDefinition || rule.kind === 'property') continue;

        for (const literal of chromaticLiterals(value)) add('colour', decl, literal + ' is a colour that belongs in a token');

        if (RADIUS_PROPS.test(prop)) {
          for (const part of words(value)) {
            if (part === '0' || part === 'inherit' || part.endsWith('%') || isFunction(part) || isToken(part, 'r')) continue;
            add('radius', decl, part + ' is not a --r-* token');
          }
        } else if (prop === 'font-size') {
          for (const part of words(value)) {
            if (isToken(part, 'fs') || isFunction(part) || /(em|rem|%)$/.test(part) || ['inherit', 'smaller', 'larger'].includes(part)) continue;
            add('font-size', decl, part + ' is not a --fs-* token');
          }
        } else if (prop === 'font') {
          if (/(^|\s)\d*\.?\d+px(\/|\s)/.test(value)) add('font-size', decl, 'the size in a font shorthand is not a --fs-* token');
        } else if (SPACE_PROPS.test(prop)) {
          for (const part of words(value)) {
            if (PX.test(part) && Math.abs(parseFloat(part)) !== 0 && Math.abs(parseFloat(part)) <= SPACE_LIMIT) add('space', decl, part + ' is not a --sp-* token');
          }
        } else if (prop === 'z-index') {
          if (!isToken(value, 'z')) add('layer', decl, value + ' is not a --z-* token');
        } else if (['transition', 'transition-duration', 'animation', 'animation-duration'].includes(prop)) {
          const isAnimation = prop.startsWith('animation');
          for (const item of commas(value)) {
            // the first time in a part is the duration; the second is a delay and may be any length
            const first = words(item).find((w) => seconds(w) !== null || isToken(w, 'dur'));
            if (first === undefined || isToken(first, 'dur')) continue;
            const s = seconds(first);
            const keeps = s < RESET_SECONDS || (isAnimation && s >= AMBIENT_SECONDS);
            if (!keeps) add('time', decl, first + ' is not a --dur-* token');
          }
        }
        if (prop === 'animation' || prop === 'animation-name') {
          for (const item of commas(value)) {
            const name = words(item).find((w) => /^[a-zA-Z_][\w-]*$/.test(w) && !ANIMATION_WORDS.has(w) && seconds(w) === null);
            if (name) (lint.used = lint.used || []).push({ name, decl, file, selector: rule.selector });
          }
        }
      }
    }
  }
  for (const use of lint.used || []) {
    if (!keyframes.has(use.name)) problems.push('keyframes-missing: ' + use.file + ': ' + use.selector + ' runs "' + use.name + '", which no @keyframes defines');
  }
  lint.used = [];
  return problems;
}

// The custom properties some script sets while the page runs.
function namesSetByScripts() {
  const names = new Set();
  for (const file of fs.readdirSync(WEB).filter((f) => f.endsWith('.js'))) {
    for (const m of read(file).matchAll(/['"`](--[a-z][a-z0-9-]*)/g)) names.add(m[1]);
  }
  return names;
}

const real = () => Object.fromEntries(SHEETS.map((name) => [name, read(name)]));

test('the real stylesheets use tokens for every radius, size, gap, time, layer and colour', () => {
  const problems = lint(real(), namesSetByScripts());
  assert.deepEqual(problems, [], '\n' + problems.join('\n'));
});

// ---- the tokens themselves
function rootTokens() {
  const tokens = new Map();
  for (const rule of parse(read('styles.css'))) {
    if (rule.kind === 'style' && rule.selector === ':root') for (const decl of rule.decls) tokens.set(decl.prop, decl.value);
  }
  return tokens;
}
const family = (prefix) => [...rootTokens()].filter(([name]) => name.startsWith(prefix)).map(([name, value]) => ({ name, value }));
const numbers = (list) => list.map((t) => parseFloat(t.value));
const increasing = (list) => list.every((n, i) => i === 0 || n > list[i - 1]);

test('each scale is complete and climbs one step at a time', () => {
  const space = numbers(family('--sp-'));
  assert.ok(space.length >= 10, 'a spacing scale of at least ten steps');
  assert.ok(increasing(space), 'spacing climbs');
  assert.ok(space.every((n) => n % 2 === 0), 'every space is on the 2 px grid');
  assert.deepEqual(family('--sp-').map((t) => t.name), space.map((n) => '--sp-' + n), 'a space token is named after its size');

  const radii = numbers(family('--r-').filter((t) => t.name !== '--r-pill'));
  assert.ok(radii.length >= 6 && increasing(radii), 'corner radii climb');
  assert.equal(rootTokens().get('--r-pill'), '999px');

  const fonts = numbers(family('--fs-'));
  assert.ok(fonts.length >= 9 && increasing(fonts), 'type sizes climb');
  assert.ok(fonts[0] >= 10, 'nothing smaller than 10 px is readable');

  const times = family('--dur-').map((t) => parseFloat(t.value));
  assert.ok(times.length === 5 && increasing(times), 'five durations, shortest first');
  assert.ok(times[0] >= 100 && times[times.length - 1] <= 800, 'a duration between 100 and 800 ms');

  const layers = numbers(family('--z-'));
  assert.ok(layers.length >= 8 && layers.every((n, i) => i === 0 || n >= layers[i - 1]), 'layers go back to front');

  const veils = numbers(family('--surface-').map((t) => ({ value: t.value.replace(/^rgba\(255, 255, 255, /, '').replace(')', '') })));
  assert.ok(veils.length === 3 && increasing(veils), 'three veils, faintest first');

  for (const name of ['green', 'amber', 'danger']) {
    for (const kind of ['fill', 'line']) assert.ok(rootTokens().has('--' + name + '-' + kind), '--' + name + '-' + kind);
  }
});

test('turning motion off in the system settings stops every animation and transition', () => {
  const rule = parse(read('styles.css')).find((r) => r.context.some((c) => /prefers-reduced-motion:\s*reduce/.test(c)));
  assert.ok(rule, 'a reduced-motion block');
  const get = (prop) => (rule.decls.find((d) => d.prop === prop) || {}).value || '';
  assert.match(get('animation'), /^none\b.*!important/);
  assert.match(get('transition'), /^none\b.*!important/);
  assert.match(rule.selector, /^\*/);
});

test('the focus ring is one token that follows the bot colour', () => {
  const sheet = parse(read('styles.css'));
  const body = sheet.filter((r) => r.selector === 'body').flatMap((r) => r.decls).find((d) => d.prop === '--focus-ring');
  assert.ok(body, '--focus-ring is defined on <body>, where --a1 lives');
  assert.match(body.value, /var\(--a1\)/);
  assert.equal(rootTokens().has('--focus-ring'), false, 'and not on :root, where --a1 is only its first value');
});

// ---- the lint can fail: a bad sample for every rule, and a good one that passes
const GOOD = `
  :root { --sp-8: 8px; --r-md: 10px; --fs-label: 13px; --dur-2: 200ms; --z-modal: 50; --ink: #fff; --spring: ease; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .a { padding: var(--sp-8) 0; margin: 0 auto; gap: var(--sp-8); width: 84px; border-radius: var(--r-md); font-size: var(--fs-label);
       z-index: var(--z-modal); color: var(--ink); background: rgba(255, 255, 255, 0.06); box-shadow: 0 8px 20px rgba(0, 0, 0, 0.4);
       transition: transform var(--dur-2) var(--spring), color 0.01ms; animation: spin 1.2s linear infinite; }
  .b { border-radius: 50%; padding: calc(-1 * var(--sp-8)); font: var(--fs-label)/1.5 serif; margin: 0 100px; }
  @media (max-width: 640px) { .a { padding: 0; } }
  @media (min-width: 1101px) { @container (max-width: 860px) { .a { padding: 0; } } }
`;
const BAD = [
  ['radius', '.x { border-radius: 12px; }'],
  ['font-size', '.x { font-size: 13px; }'],
  ['font-size', '.x { font: 13px/1.5 serif; }'],
  ['space', '.x { padding: 7px; }'],
  ['space', '.x { gap: 10px; }'],
  ['space', '.x { margin: 0 -8px; }'],
  ['layer', '.x { z-index: 5; }'],
  ['time', '.x { transition: color 0.2s; }'],
  ['time', '.x { animation: spin 0.4s linear; }'],
  ['colour', '.x { color: #ff00aa; }'],
  ['colour', '.x { background: rgba(10, 20, 30, 0.5); }'],
  ['colour', '.x { box-shadow: 0 0 8px hsl(200 50% 50%); }'],
  ['undefined-var', '.x { color: var(--nope); }'],
  ['root-reads-theme', 'body { --a1: red; } :root { --ring: 0 0 0 3px var(--a1); }'],
  ['keyframes-twice', '@keyframes k { to { opacity: 1; } } @keyframes k { to { opacity: 0; } }'],
  ['keyframes-missing', '.x { animation: nothing 1.2s linear infinite; }'],
  ['breakpoint', '@media (max-width: 777px) { .x { padding: 0; } }'],
  ['breakpoint', '@container (max-width: 777px) { .x { padding: 0; } }'],
  ['breakpoint', '@container (max-width: 640px) { .x { padding: 0; } }'],
  ['radius', '@media (min-width: 1101px) { @container (max-width: 860px) { .x { border-radius: 12px; } } }'],
];

test('the lint passes a clean sheet', () => {
  assert.deepEqual(lint({ 'good.css': GOOD }), []);
});

for (const [rule, css] of BAD) {
  test('the lint catches ' + rule + ': ' + css.trim().slice(0, 50), () => {
    const problems = lint({ 'bad.css': GOOD + css.replace(/--a1: red;/, '--a1: red; ') }, []);
    assert.ok(problems.some((p) => p.startsWith(rule + ':')), 'expected a "' + rule + '" problem, got: ' + JSON.stringify(problems));
  });
}

test('the reader keeps rules apart, even with quotes, brackets and nested at-rules', () => {
  const rules = parse('@media (max-width: 640px) { .a, .b { content: "}{;"; background: url("data:x;y"); padding: 1px } } .c { color: red }');
  assert.equal(rules.length, 2);
  assert.deepEqual(rules[0].context, ['@media (max-width: 640px)']);
  assert.deepEqual(rules[0].decls.map((d) => d.prop), ['content', 'background', 'padding']);
  assert.equal(rules[1].selector, '.c');
});

test('the reader follows a container query inside a media query, and what comes after it', () => {
  const rules = parse('@media (min-width: 1101px) { @container (max-width: 860px) { .a { display: none } } .b { color: red } } .c { color: blue }');
  assert.deepEqual(rules.map((r) => r.selector), ['.a', '.b', '.c']);
  assert.deepEqual(rules[0].context, ['@media (min-width: 1101px)', '@container (max-width: 860px)']);
  assert.deepEqual(rules[1].context, ['@media (min-width: 1101px)']);
  assert.deepEqual(rules[2].context, []);
});
