// Rules the C++ sources keep, checked by reading them. A rule here is one a compiler cannot hold the code to and a
// run of the program cannot show: the mistake is rare, and a person finds it only when a start-up hangs.
//   1. No thread is detached by hand. A MinGW build starts std::thread through winpthreads, which reuses its thread
//      records so fast that a detached thread can be lost (it never runs, and the page waits for a file that never
//      comes) or can start with an empty argument (the program crashes). run_detached (util.h) starts the thread
//      through Windows' own thread start instead.
//   2. Every call of run_detached looks at the answer. It says false when no thread could be made, and then the work
//      has not been started: a caller that does not look would wait for it for ever.
// Run with: node --test tests/test_sources.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.resolve(__dirname, '..', 'src');

// What is left of a source file when its comments and the insides of its strings are taken out. Line breaks stay, so a
// line number found in the result is the line number in the file.
function code_of(text) {
  let out = '';
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
    } else if (c === 'R' && next === '"' && /[^\w]/.test(text[i - 1] || ' ')) {
      // a raw string: R"tag( ... )tag"
      const open = text.indexOf('(', i);
      const tag = text.slice(i + 2, open);
      const end = text.indexOf(')' + tag + '"', open);
      const stop = end < 0 ? text.length : end + tag.length + 2;
      out += '""' + text.slice(i, stop).replace(/[^\n]/g, '');
      i = stop;
    } else if (c === '"' || c === "'") {
      out += c;
      i++;
      while (i < text.length && text[i] !== c && text[i] !== '\n') {
        if (text[i] === '\\') i++;
        i++;
      }
      out += c;
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const files = fs.readdirSync(SRC).filter((name) => /\.(cpp|h)$/.test(name)).sort();
const lines_of = (name) => code_of(fs.readFileSync(path.join(SRC, name), 'utf8')).split('\n');

test('the reader keeps what it must and drops what it must', () => {
  const sample = [
    'a.detach(); // b.detach();',
    'const char* s = "x.detach() // not a comment";',
    '/* c.detach();',
    '   d.detach(); */ e.detach();',
    "char q = '\"'; f.detach();",
    'auto r = R"(g.detach();)"; h.detach();',
  ].join('\n');
  const got = code_of(sample).split('\n');
  assert.equal(got.length, 6);
  assert.match(got[0], /a\.detach\(\);/);
  assert.doesNotMatch(got[0], /b\.detach/);
  assert.doesNotMatch(got[1], /detach/);
  assert.doesNotMatch(got[2] + got[3], /[cd]\.detach/);
  assert.match(got[3], /e\.detach\(\);/);
  assert.match(got[4], /f\.detach\(\);/);
  assert.doesNotMatch(got[5], /g\.detach/);
  assert.match(got[5], /h\.detach\(\);/);
});

test('the sources are there to be read', () => {
  assert.ok(files.length > 20, 'found ' + files.length + ' source files in ' + SRC);
  assert.ok(files.includes('util.cpp') && files.includes('http.cpp') && files.includes('turn.cpp'));
});

test('no thread is detached by hand: run_detached starts the short-lived ones', () => {
  const found = [];
  for (const name of files) {
    lines_of(name).forEach((line, index) => {
      if (/\.\s*detach\s*\(/.test(line) || /\bpthread_detach\b/.test(line)) found.push(name + ':' + (index + 1) + '  ' + line.trim());
    });
  }
  assert.deepEqual(found, [], 'use run_detached (util.h) instead of detaching a thread:\n  ' + found.join('\n  '));
});

test('every call of run_detached looks at the answer', () => {
  const calls = [];
  const ignored = [];
  for (const name of files) {
    lines_of(name).forEach((line, index) => {
      const at = line.indexOf('run_detached(');
      if (at < 0) return;
      if (/\bbool\s+run_detached\s*\(/.test(line)) return;  // its own declaration and definition
      calls.push(name + ':' + (index + 1));
      const before = line.slice(0, at);
      // looked at: tested in an if, returned, kept in a variable, or tested with ! or &&/||
      const looks = /\bif\s*\(\s*!?\s*$/.test(before) || /\breturn\s+$/.test(before) || /=\s*$/.test(before) ||
        /(!|&&|\|\|)\s*$/.test(before) || /\bwhile\s*\(\s*!?\s*$/.test(before);
      if (!looks) ignored.push(name + ':' + (index + 1) + '  ' + line.trim());
    });
  }
  assert.ok(calls.length >= 5, 'expected the five places that start a thread, found ' + calls.length + ': ' + calls.join(', '));
  assert.deepEqual(ignored, [], 'the answer of run_detached must be looked at (false: no thread, the work did not start):\n  ' + ignored.join('\n  '));
});
