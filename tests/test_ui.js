// Tests for web/ui.js: reading the aether-ui blocks in a reply and checking every field.
// Run from the project folder:  node --test tests/test_ui.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, checkBlock, LIMITS, MAX_BLOCKS, MAX_BODY, MAX_OPTIONS, MAX_FIELDS, MAX_ROWS } = require('../web/ui.js');

const fence = (body) => '```aether-ui\n' + body + '\n```';

test('a reply with no block comes back unchanged', () => {
  const r = parse('Hello.\n\n- one\n- two');
  assert.equal(r.text, 'Hello.\n\n- one\n- two');
  assert.deepEqual(r.blocks, []);
  assert.equal(r.rejected, 0);
  assert.equal(r.pending, false);
});

test('a good choices block is read, and a missing send falls back to the label', () => {
  const r = parse('Pick one.\n' + fence('{"kind":"choices","title":"Format?","options":[{"label":"Short","send":"Short please"},{"label":"Full"}]}') + '\nThanks.');
  assert.equal(r.text, 'Pick one.\n\nThanks.');
  assert.equal(r.blocks.length, 1);
  assert.deepEqual(r.blocks[0], {
    kind: 'choices', title: 'Format?',
    options: [{ label: 'Short', send: 'Short please' }, { label: 'Full', send: 'Full' }],
  });
  assert.equal(r.rejected, 0);
});

test('invalid JSON is dropped and counted, and the text around it stays', () => {
  const r = parse('Before\n' + fence('{"kind":"card",') + '\nAfter');
  assert.deepEqual(r.blocks, []);
  assert.equal(r.rejected, 1);
  assert.equal(r.text, 'Before\n\nAfter');
});

test('an unknown kind, a non-object and a list are all dropped', () => {
  assert.equal(checkBlock('{"kind":"video","src":"x"}'), null);
  assert.equal(checkBlock('[1,2]'), null);
  assert.equal(checkBlock('"card"'), null);
  assert.equal(checkBlock('{"title":"no kind"}'), null);
});

test('a body over MAX_BODY characters is dropped without parsing', () => {
  assert.equal(MAX_BODY, 4000);
  const long = '{"kind":"card","title":"x","text":"' + 'a'.repeat(MAX_BODY) + '"}';
  assert.equal(checkBlock(long), null);
  const ok = checkBlock('{"kind":"card","title":"x","text":"' + 'a'.repeat(300) + '"}');
  assert.equal(ok.text.length, 300);
});

test('progress: a decimal rounds to a whole number, and the value is kept between 0 and 100', () => {
  assert.equal(checkBlock('{"kind":"progress","label":"Steps","value":42.6}').value, 43);
  assert.equal(checkBlock('{"kind":"progress","label":"Steps","value":150}').value, 100);
  assert.equal(checkBlock('{"kind":"progress","label":"Steps","value":-5}').value, 0);
  assert.equal(checkBlock('{"kind":"progress","label":"Steps","value":"50"}'), null);
  assert.equal(checkBlock('{"kind":"progress","label":"Steps"}'), null);
  assert.equal(checkBlock('{"kind":"progress","label":"","value":5}'), null);
});

test('card: a bad tone becomes info, and a missing title drops the block', () => {
  assert.equal(checkBlock('{"kind":"card","title":"A","tone":"loud"}').tone, 'info');
  assert.equal(checkBlock('{"kind":"card","title":"A","tone":"warn"}').tone, 'warn');
  assert.equal(checkBlock('{"kind":"card","text":"no title"}'), null);
});

test('panel rows are checked one by one', () => {
  const ok = checkBlock('{"kind":"panel","title":"PC","rows":[{"key":"RAM","value":"32 GB"}]}');
  assert.deepEqual(ok.rows, [{ key: 'RAM', value: '32 GB' }]);
  assert.equal(checkBlock('{"kind":"panel","title":"PC","rows":[{"key":"RAM"}]}'), null);
  assert.equal(checkBlock('{"kind":"panel","title":"PC","rows":[]}'), null);
  assert.equal(checkBlock('{"kind":"panel","title":"PC","rows":["RAM"]}'), null);
});

test('form fields: type defaults to text, choice needs 2 to 6 options, unknown types are dropped', () => {
  const f = checkBlock('{"kind":"form","title":"Timer","fields":[{"label":"Minutes","type":"number","required":true},{"label":"Task"}]}');
  assert.equal(f.submit, 'Send');
  assert.deepEqual(f.fields.map((x) => [x.label, x.type, x.required]), [['Minutes', 'number', true], ['Task', 'text', false]]);
  assert.equal(checkBlock('{"kind":"form","fields":[{"label":"Size","type":"choice","options":["S"]}]}'), null);
  assert.equal(checkBlock('{"kind":"form","fields":[{"label":"A","type":"date"}]}'), null);
  assert.equal(checkBlock('{"kind":"form","fields":[{"label":"A","type":"choice","options":["S","M"]}]}').fields[0].options.length, 2);
});

test('long text is cut to the limit with one ellipsis, so the length is exact', () => {
  const title = checkBlock('{"kind":"card","title":"' + 'T'.repeat(200) + '"}').title;
  assert.equal(LIMITS.title, 80);
  assert.equal(title.length, 80);
  assert.equal(title.slice(-1), '…');
  assert.equal(title.slice(0, 79), 'T'.repeat(79));
});

test('more options, fields and rows than the limit keep the first ones', () => {
  const options = Array.from({ length: 9 }, (_, i) => ({ label: 'O' + i }));
  const c = checkBlock(JSON.stringify({ kind: 'choices', options }));
  assert.equal(MAX_OPTIONS, 6);
  assert.equal(c.options.length, 6);
  assert.equal(c.options[5].label, 'O5');
  const rows = Array.from({ length: 13 }, (_, i) => ({ key: 'k' + i, value: 'v' }));
  assert.equal(MAX_ROWS, 12);
  assert.equal(checkBlock(JSON.stringify({ kind: 'panel', title: 'P', rows })).rows.length, 12);
  const fields = Array.from({ length: 7 }, (_, i) => ({ label: 'f' + i }));
  assert.equal(MAX_FIELDS, 6);
  assert.equal(checkBlock(JSON.stringify({ kind: 'form', fields })).fields.length, 6);
});

test('a reply keeps at most MAX_BLOCKS blocks and counts the rest as rejected', () => {
  const one = fence('{"kind":"card","title":"n"}');
  const r = parse([one, one, one, one, one].join('\n'));
  assert.equal(MAX_BLOCKS, 4);
  assert.equal(r.blocks.length, 4);
  assert.equal(r.rejected, 1);
});

test('a block that never closes is pending, and nothing after its start is shown', () => {
  const r = parse('Working on it.\n```aether-ui\n{"kind":"progress","label":"Step');
  assert.equal(r.pending, true);
  assert.equal(r.text, 'Working on it.');
  assert.deepEqual(r.blocks, []);
});

test('an ordinary code fence in the reply is left alone', () => {
  const src = 'Here:\n```js\nconsole.log(1)\n```\nDone.';
  const r = parse(src);
  assert.equal(r.text, src);
  assert.deepEqual(r.blocks, []);
});

test('the fence needs its exact info string, and accepts spaces and CRLF line ends', () => {
  assert.deepEqual(parse('```aether-ui-x\n{"kind":"card","title":"a"}\n```').blocks, []);
  const crlf = '```aether-ui \r\n{"kind":"card","title":"a"}\r\n```\r\nok';
  const r = parse(crlf);
  assert.equal(r.blocks.length, 1);
  assert.equal(r.text, 'ok');
});

test('text in a field is kept as plain text, to be shown with textContent only', () => {
  const c = checkBlock('{"kind":"card","title":"<img src=x onerror=alert(1)>"}');
  assert.equal(c.title, '<img src=x onerror=alert(1)>');
});
