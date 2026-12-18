// Checks autocorrect in the message box: typo fixes on space or punctuation, capital kept, "i" -> "I", Backspace and Ctrl+Z take a
// fix back, and it leaves code, links, paths, numbers and app names alone; the Settings box turns it off.
// Run: python3 tools/build_preview.py && NODE_PATH=$(npm root -g) node tests/autocorrect_check.js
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
  const typed = async (text) => { await p.fill('#input', ''); await p.focus('#input'); await p.keyboard.type(text, { delay: 5 }); return p.inputValue('#input'); };
  check('teh -> the on space', (await typed('teh ')) === 'the ');
  check('dont -> don\'t', (await typed('i dont know ')) === "I don't know ");
  check('a capital start is kept', (await typed('Teh cat ')) === 'The cat ');
  check('fixes on punctuation too', (await typed('its teh, ok')) === 'its the, ok');
  check('im -> I\'m', (await typed('im here ')) === "I'm here ");
  check('a word that is fine is left alone', (await typed('the cat ')) === 'the cat ');
  check('app names are left alone', (await typed('Aether and Aurora and Starx ')) === 'Aether and Aurora and Starx ');
  check('links and paths are left alone', (await typed('see teh/file and https://x.com/teh ')) === 'see teh/file and https://x.com/teh ');
  check('numbers and ids are left alone', (await typed('abc123 teh2 ')) === 'abc123 teh2 ');
  check('inline code is left alone', (await typed('use `teh ')) === 'use `teh ');
  await p.fill('#input', '```\n'); await p.focus('#input'); await p.keyboard.press('End'); await p.keyboard.type('teh ', { delay: 5 });
  check('a code block is left alone', (await p.inputValue('#input')) === '```\nteh ');
  check('a lone i inside a word is not touched', (await typed("it's i-beam ")) === "it's i-beam ");
  // Backspace right after a fix takes it back
  await typed('teh ');
  await p.keyboard.press('Backspace');
  check('Backspace right after a fix puts the typo back', (await p.inputValue('#input')) === 'teh ');
  await p.keyboard.type('x ');
  check('and typing goes on normally', (await p.inputValue('#input')) === 'teh x ');
  await typed('teh ');
  await p.keyboard.press('Control+z');
  check('Ctrl+Z right after a fix takes it back', (await p.inputValue('#input')) === 'teh ');
  await typed('teh ');
  await p.keyboard.type('a');
  await p.keyboard.press('Backspace');
  check('Backspace later only deletes a letter', (await p.inputValue('#input')) === 'the ');
  // the Settings box
  await p.click('#btn-settings');
  await p.uncheck('#autocorrect-on');
  await p.keyboard.press('Escape');
  check('turned off: nothing is fixed', (await typed('teh ')) === 'teh ');
  check('the choice is saved', (await p.evaluate(() => localStorage.getItem('aether.autocorrect'))) === '0');
  check('spellcheck squiggles are on in the box', (await p.getAttribute('#input', 'spellcheck')) === 'true');
  check('no page errors', errs.length === 0, errs);
  await b.close();
  process.exit(ok ? 0 : 1);
})();
