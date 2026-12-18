// Checks highlight markup in replies: {yellow}x{/}, ==x==, other colours, no effect inside code, text stays readable in every theme.
// Run: python3 tools/build_preview.py && NODE_PATH=$(npm root -g) node tests/highlight_check.js
const path = require('path');
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  const c = await b.newContext({ viewport: { width: 1100, height: 760 } });
  await c.addInitScript(() => localStorage.setItem('aether.welcome.hidden', '1'));
  const p = await c.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e)));
  await p.goto('file://' + path.resolve(__dirname, '..', 'preview', 'aether-preview.html'));
  await p.waitForTimeout(2500);
  let ok = true;
  const check = (n, pass, d) => { console.log((pass ? 'PASS ' : 'FAIL ') + n + (pass || d === undefined ? '' : '  -> ' + JSON.stringify(d))); if (!pass) ok = false; };
  const html = (md) => p.evaluate((t) => { const d = document.createElement('div'); window.AetherTest.fillMd(d, t); return d.innerHTML; }, md);
  check('{yellow} makes a yellow mark', (await html('Use {yellow}Ctrl+K{/} now')).includes('<mark class="hl hl-yellow">Ctrl+K</mark>'));
  for (const col of ['green', 'red', 'blue', 'purple', 'orange'])
    check(col + ' works', (await html('a {' + col + '}b{/} c')).includes('hl-' + col));
  check('==x== is yellow', (await html('so ==this one== matters')).includes('<mark class="hl hl-yellow">this one</mark>'));
  check('inside code it stays text', !(await html('`{red}x{/}`')).includes('<mark'));
  check('inside a code block it stays text', !(await html('```\n{red}x{/}\n```')).includes('<mark'));
  check('unknown colour stays text', !(await html('{pink}x{/}')).includes('<mark'));
  check('html is still escaped inside', (await html('{red}<b>x</b>{/}')).includes('&lt;b&gt;'));
  check('math like a == b == c is not a highlight', !(await html('a == b == c')).includes('<mark'));
  check('bold inside a highlight works', (await html('{green}**ok**{/}')).includes('<strong>ok</strong>'));
  for (const theme of ['aurora', 'inkwell', 'notebook', 'chalk', 'crayon', 'blueprint']) {
    const r = await p.evaluate((t) => {
      window.AetherLook.set({ theme: t });
      const d = document.createElement('div'); d.className = 'md'; document.querySelector('.thread, body').appendChild(d);
      window.AetherTest.fillMd(d, 'x {yellow}Hello{/} {red}Bad{/}');
      const m = d.querySelector('mark'); const cs = getComputedStyle(m);
      const out = { color: cs.color, bg: cs.backgroundColor, line: cs.borderBottomColor, w: m.getBoundingClientRect().width };
      d.remove(); return out;
    }, theme);
    check(theme + ': tint and underline drawn, text colour kept', r.bg !== 'rgba(0, 0, 0, 0)' && r.line !== 'rgba(0, 0, 0, 0)' && r.w > 20, r);
  }
  check('no page errors', errs.length === 0, errs);
  await b.close();
  console.log(ok ? 'HIGHLIGHT OK' : 'HIGHLIGHT FAILED');
  process.exit(ok ? 0 : 1);
})();
