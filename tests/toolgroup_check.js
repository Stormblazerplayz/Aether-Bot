// Checks that tool lines in a reply fold into one collapsed "N steps" row that opens on a click.
//   python3 tools/build_preview.py && NODE_PATH=$(npm root -g) node tests/toolgroup_check.js
const path = require('path');
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const c = await b.newContext({ viewport: { width: 1100, height: 760 }, deviceScaleFactor: 2 });
  await c.addInitScript(() => localStorage.setItem('aether.welcome.hidden', '1'));
  const p = await c.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto('file://' + path.resolve(__dirname, '..', 'preview', 'aether-preview.html'));
  await p.waitForTimeout(2500);
  let ok = true;
  const check = (name, pass, d) => { console.log((pass ? 'PASS ' : 'FAIL ') + name + (pass || d === undefined ? '' : '  -> ' + JSON.stringify(d))); if (!pass) ok = false; };
  const text = "I'll look.\n\n_Used Claude Code's Bash tool._\n\n_Used Claude Code's Bash tool._\n\nI found it.\n\n_Searched the web for \"aurora\"._\n\n*I like this sentence in italics, it is not a tool.*\n\nDone.";
  await p.evaluate((t) => {
    const md = document.createElement('div');
    md.className = 'md';
    md.id = 'tg';
    md.style.cssText = 'position:fixed;left:200px;top:120px;width:520px;background:#0b1c28;padding:16px;z-index:99999';
    document.body.appendChild(md);
    window.AetherTest.fillMd(md, t);
  }, text);
  const info = await p.evaluate(() => {
    const md = document.getElementById('tg');
    const groups = [...md.querySelectorAll('details.toolgroup')];
    return { groups: groups.length, heads: groups.map((g) => g.querySelector('summary').textContent), open: groups.map((g) => g.open),
      items: groups.map((g) => g.querySelectorAll('li').length), italics: md.querySelectorAll(':scope > p > em').length,
      loose: [...md.querySelectorAll(':scope > p')].map((x) => x.textContent) };
  });
  check("the 'I'll look.' opening before the first tool is hidden", !info.loose.some((x) => x.includes("I'll look")), info.loose);
  check('what comes after the tools is kept', info.loose.some((x) => x.includes('I found it')) && info.loose.some((x) => x.includes('Done')), info.loose);
  check('two groups: the two Bash lines, then the search line', info.groups === 2, info);
  check('the first says "2 steps", the second "1 step"', info.heads[0] === '2 steps' && info.heads[1] === '1 step', info.heads);
  check('both start collapsed', info.open.every((o) => o === false), info.open);
  check('each holds its lines', info.items[0] === 2 && info.items[1] === 1, info.items);
  const long = await p.evaluate(() => { const md = document.createElement('div'); window.AetherTest.fillMd(md, 'Here is the real answer, a whole paragraph that is long. ' + 'x'.repeat(260) + "\n\n_Used Claude Code's Bash tool._\n\nDone."); return md.textContent.includes('real answer'); });
  check('a long first paragraph (a real answer) is never hidden', long);
  check('a real italic sentence is left alone', info.italics === 1 && info.loose.some((t) => t.includes('not a tool')), info);
  check('normal text is kept in order', info.loose.includes('I found it.') && info.loose.at(-1) === 'Done.', info.loose);
  await p.screenshot({ path: '/tmp/toolgroup-closed.png', clip: { x: 180, y: 100, width: 560, height: 300 } });
  await p.click('#tg details.toolgroup >> nth=0 >> summary');
  check('a click opens the group', await p.evaluate(() => document.querySelector('#tg details.toolgroup').open));
  await p.screenshot({ path: '/tmp/toolgroup-open.png', clip: { x: 180, y: 100, width: 560, height: 300 } });
  // streaming: the reply is redrawn on every piece; an open group stays open
  await p.evaluate((t) => window.AetherTest.fillMd(document.getElementById('tg'), t + '\n\nMore words.'), text);
  const after = await p.evaluate(() => [...document.querySelectorAll('#tg details.toolgroup')].map((g) => g.open));
  check('an opened group stays open while the reply streams', after[0] === true && after[1] === false, after);
  const lines = await p.evaluate(() => [...document.querySelectorAll('#tg details.toolgroup li')].map((x) => x.textContent));
  check("old chats' Claude Code tool names show in plain words", lines[0] === 'Ran a command.' && !lines.join(' ').includes('Claude Code'), lines);
  check('no page errors', errs.length === 0, errs);
  await b.close();
  console.log(ok ? 'TOOL GROUP OK' : 'TOOL GROUP FAILED');
  process.exit(ok ? 0 : 1);
})();
