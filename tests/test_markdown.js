// Tests for web/lib.js: the Markdown renderer and the streamed-line parser.
// Run from the project folder:  node --test tests/test_markdown.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { renderMarkdown: md, safeHref, createLineParser } = require('../web/lib.js');

test('every character of a reply is escaped', () => {
  const html = md('<script>alert(1)</script> <img src=x onerror=alert(2)> & "q" \'s\'');
  assert.doesNotMatch(html, /<script|<img/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&amp; &quot;q&quot; &#39;s&#39;/);
  assert.doesNotMatch(md('# <b>x</b>\n\n> <i>y</i>\n\n- <u>z</u>\n\n|<a>|\n|-|\n|<p>|'), /<(b|i|u|a)>/);
  assert.equal(md('```\n</code></pre><script>\n```').includes('<script>'), false);
  assert.equal(md('```"><img>\nx\n```').includes('<img>'), false);
});

test('only web and mail links become links', () => {
  for (const url of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,x', 'file:///c:/x',
    'vbscript:x', '//evil.example', ' javascript:x']) {
    assert.equal(safeHref(url), null, url);
    assert.doesNotMatch(md('[click](' + url.trim() + ')'), /<a /, url);
  }
  assert.match(md('[docs](https://example.com/a?b=1&c=2)'),
    /<a href="https:\/\/example\.com\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">docs<\/a>/);
  assert.match(md('[mail](mailto:someone@example.com)'), /href="mailto:someone@example\.com"/);
  assert.doesNotMatch(md('[x](https://a.example/"onmouseover="alert(1))'), /onmouseover="/);
});

test('bare links leave the punctuation outside', () => {
  assert.match(md('See https://example.org/page.'), /href="https:\/\/example\.org\/page"[^>]*>[^<]*<\/a>\./);
  assert.match(md('(see https://example.org/a)'), /href="https:\/\/example\.org\/a"[^>]*>[^<]*<\/a>\)/);
  const wiki = 'https://en.wikipedia.org/wiki/Mercury_(planet)';
  assert.match(md('(' + wiki + ')'), new RegExp('href="' + wiki.replace(/[()]/g, '\\$&') + '"'));
  assert.match(md('[Mercury](' + wiki + ')'), /href="https:\/\/en\.wikipedia\.org\/wiki\/Mercury_\(planet\)"[^>]*>Mercury</);
  assert.match(md('**https://example.org**'), /<strong><a href="https:\/\/example\.org"/);
});

test('bold, italic, strike and code', () => {
  assert.equal(md('**b** *i* _j_ __k__ ~~s~~ `c*d*`'),
    '<p><strong>b</strong> <em>i</em> <em>j</em> <strong>k</strong> <del>s</del> <code>c*d*</code></p>');
  assert.equal(md('2 * 3 * 4 = 24'), '<p>2 * 3 * 4 = 24</p>');
  assert.equal(md('x ** y ** z'), '<p>x ** y ** z</p>');
  assert.equal(md('snake_case_name and a*b*c'), '<p>snake_case_name and a*b*c</p>');
  assert.equal(md('line one\nline two'), '<p>line one<br>line two</p>');
  assert.equal(md('\u00000\u0000 `x`'), '<p>0 <code>x</code></p>');
});

test('headings keep a # that belongs to the words', () => {
  assert.equal(md('# C#'), '<h2>C#</h2>');
  assert.equal(md('## Title ##'), '<h3>Title</h3>');
  assert.equal(md('### About F# and C#'), '<h4>About F# and C#</h4>');
  assert.equal(md('#hashtag'), '<p>#hashtag</p>');
  assert.equal(md('---'), '<hr>');
});

test('code blocks keep their text and show their language', () => {
  const html = md('```python\ndef f(a):\n    return a < 1 and "x"\n```');
  assert.match(html, /<span class="lang">python<\/span>/);
  assert.match(html, /<button type="button" class="copy-code">Copy<\/button>/);
  assert.match(html, /<code>def f\(a\):\n {4}return a &lt; 1 and &quot;x&quot;<\/code>/);
  assert.match(md('```\nstill streaming'), /class="codeblock open"/);
  assert.match(md('~~~\n```\n~~~'), /<code>```<\/code>/);
  assert.equal(md('```inline``` word').startsWith('<p>'), true);
});

test('a code block under a list item stays a block, without the list indent', () => {
  const html = md('1. Install:\n   ```bash\n   npm install\n     --yes\n   ```\n2. Run it');
  assert.match(html, /<ol><li>Install:<\/li><\/ol>/);
  assert.match(html, /<code>npm install\n  --yes<\/code>/);
  assert.match(html, /<ol start="2"><li>Run it<\/li><\/ol>/);
});

test('lists: nesting, numbering and mixed markers', () => {
  assert.equal(md('- a\n- b\n  - c\n- d'), '<ul><li>a</li><li>b<ul><li>c</li></ul></li><li>d</li></ul>');
  assert.equal(md('1. a\n2. b'), '<ol><li>a</li><li>b</li></ol>');
  assert.equal(md('3. c\n4. d'), '<ol start="3"><li>c</li><li>d</li></ol>');
  assert.equal(md('1. a\n- b'), '<ol><li>a</li></ol><ul><li>b</li></ul>');
  assert.equal(md('- a\n    1. one\n  - two'), '<ul><li>a<ol><li>one</li></ol><ul><li>two</li></ul></li></ul>');
  assert.equal(md('- a\n  more of a\n\n- b'), '<ul><li>a<br>more of a</li><li>b</li></ul>');
});

test('tables with alignment, and a lone pipe is just text', () => {
  const html = md('| Name | N |\n|:-----|--:|\n| a \\| b | 3 |\n| c |');
  assert.match(html, /<th class="al-left">Name<\/th><th class="al-right">N<\/th>/);
  assert.match(html, /<td class="al-left">a \| b<\/td><td class="al-right">3<\/td>/);
  assert.match(html, /<td class="al-left">c<\/td><td class="al-right"><\/td>/);
  assert.equal(md('a | b'), '<p>a | b</p>');
});

test('quotes nest, but not without limit', () => {
  assert.equal(md('> a\n> > b'), '<blockquote><p>a</p>\n<blockquote><p>b</p></blockquote></blockquote>');
  const deep = md('>'.repeat(20000) + ' bottom');
  assert.equal(deep.split('<blockquote>').length - 1, 8);
});

test('odd and long input finishes quickly', () => {
  const started = Date.now();
  md('*'.repeat(3000));
  md('['.repeat(3000) + '(');
  md('a | b\n' + '- '.repeat(3000));
  md('# ' + ' '.repeat(3000) + 'x');
  md('https://a.example/' + ')'.repeat(3000));
  md(('word '.repeat(20) + '\n').repeat(2000));
  assert.ok(Date.now() - started < 3000, 'took ' + (Date.now() - started) + ' ms');
  assert.equal(md(''), '');
  assert.equal(md(null), '');
});

test('events arrive whole however the stream is cut', () => {
  const stream = '{"t":"start"}\n\n{"t":"delta","text":"a\\nb"}\n{"t":"done"}';
  for (const size of [1, 2, 5, 100]) {
    const seen = [];
    const parser = createLineParser((event) => seen.push(event));
    for (let i = 0; i < stream.length; i += size) parser.push(stream.slice(i, i + size));
    parser.end();
    assert.deepEqual(seen, [{ t: 'start' }, { t: 'delta', text: 'a\nb' }, { t: 'done' }], 'size ' + size);
  }
});

test('files Aether sent: its own pictures, sounds, videos and downloads show; nothing from elsewhere loads', () => {
  const id = 'abcdef0123456789abcdef0123456789';
  assert.equal(md('![shot](/api/uploads/' + id + ')'), '<p><img class="reply-img" data-upload="' + id + '" alt="shot"></p>');
  assert.ok(md('![s](/api/media/' + id + '.MP3)').includes('<audio class="reply-audio" data-media="' + id + '.mp3" controls'));
  assert.ok(md('![s](/api/media/' + id + '.webm)').includes('<video class="reply-video" data-media="' + id + '.webm" controls'));
  const card = md('![Report "Q3" <b>](/api/media/' + id + '.pdf)');
  assert.ok(card.includes('class="file-card"') && card.includes('data-media="' + id + '.pdf"') && card.includes('Report &quot;Q3&quot; &lt;b&gt;') && !card.includes('<b>'));
  // anything else stays plain text, never an <img>, <audio> or <video>
  for (const bad of ['![x](https://evil.example/t.png)', '![x](/api/uploads/short)', '![x](/api/uploads/' + id + '.png)', '![x](/api/media/' + id + ')',
                     '![x](/api/media/' + id + '.pdf/../x)', '![x](/api/other/' + id + '.png)', '![x](//evil.example/a.png)']) {
    const html = md(bad);
    assert.ok(!/<(img|audio|video)\b/.test(html), bad + ' -> ' + html);
  }
});
