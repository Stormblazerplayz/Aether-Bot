// Checks the themes, the orb choice and the pen-drawn outlines on the preview page (run tools/build_preview.py first).
//   NODE_PATH=$(npm root -g) node tests/look_check.js [--shots folder]
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');

const PAGE = 'file://' + path.resolve(__dirname, '..', 'preview', 'aether-preview.html');
const shotsAt = process.argv.indexOf('--shots') > -1 ? process.argv[process.argv.indexOf('--shots') + 1] : null;
let checks = 0, failed = 0;
function check(name, ok, detail) { checks += 1; if (!ok) failed += 1; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + JSON.stringify(detail))); }

async function open(browser, size) {
  const page = await browser.newPage({ viewport: size || { width: 1280, height: 800 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(PAGE);
  await page.waitForTimeout(900);
  for (let i = 0; i < 6; i++) { const sk = await page.$('#welcome-skip:visible'); if (!sk) break; await sk.click(); await page.waitForTimeout(350); }
  page.errs = errs;
  return page;
}

// Every drawn outline must cover exactly its box (the bug this guards against: a viewBox squeezed into a smaller svg).
const fitScript = () => Array.from(document.querySelectorAll('.ink-svg')).filter((v) => getComputedStyle(v).display !== 'none').map((v) => {
  const host = v.parentElement, hr = host.getBoundingClientRect(), vr = v.getBoundingClientRect(), vb = v.viewBox.baseVal;
  const bb = v.querySelector('.f1 .ink-line').getBBox();
  return { host: host.id || host.className, dw: Math.abs(vr.width - hr.width), dh: Math.abs(vr.height - hr.height), dx: Math.abs(vr.left - hr.left), dy: Math.abs(vr.top - hr.top),
    vbw: Math.abs(vb.width - hr.width), vbh: Math.abs(vb.height - hr.height), inside: bb.x >= -1.5 && bb.y >= -1.5 && bb.x + bb.width <= hr.width + 1.5 && bb.y + bb.height <= hr.height + 1.5 };
});

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  let page = await open(browser);

  // 1 Aurora: nothing changes
  const a = await page.evaluate(() => ({ theme: document.body.dataset.theme || '', hd: document.body.classList.contains('hd'), ink: document.querySelectorAll('.ink-svg').length, orb: document.body.classList.contains('orb-alt') }));
  check('aurora is the default and draws nothing extra', a.theme === '' && !a.hd && a.ink === 0 && !a.orb, a);

  // 2 Settings has the section with 6 themes and 8 orbs
  await page.click('#btn-settings'); await page.waitForTimeout(300);
  const counts = await page.evaluate(() => [document.querySelectorAll('#look-themes .look-chip').length, document.querySelectorAll('#look-orbs .look-chip').length]);
  check('Settings lists 6 themes and 8 orbs', counts[0] === 6 && counts[1] === 8, counts);
  await page.click('#look-themes [data-theme="inkwell"]'); await page.waitForTimeout(500);
  const b = await page.evaluate(() => ({ theme: document.body.dataset.theme, hd: document.body.classList.contains('hd'), on: document.querySelector('#look-themes .on').dataset.theme, ink: document.querySelectorAll('.ink-svg').length,
    hdBox: document.getElementById('look-hd').checked, saved: JSON.parse(localStorage.getItem('aether.look')) }));
  check('clicking Midnight notebook sets the theme and turns the pen lines on', b.theme === 'inkwell' && b.hd && b.on === 'inkwell' && b.hdBox && b.ink >= 4 && b.saved.theme === 'inkwell', b);
  await page.click('#settings [data-close]'); await page.waitForTimeout(300);

  const fonts = await page.evaluate(async () => { await document.fonts.ready; return [document.fonts.check('18px "Aether Patrick"'), document.fonts.check('24px "Aether Caveat"'), getComputedStyle(document.body).fontFamily.split(',')[0], getComputedStyle(document.querySelector('.chat-title')).fontFamily.split(',')[0]]; });
  check('the bundled handwriting fonts load and are used', fonts[0] && fonts[1] && /Aether Patrick/.test(fonts[2]) && /Aether Caveat/.test(fonts[3]), fonts);
  const many = await page.evaluate(() => document.querySelectorAll('.ink-svg').length);
  check('inner cards, pills and buttons are inked too (' + many + ' outlines)', many >= 20, many);
  const hatch = await page.evaluate(() => getComputedStyle(document.querySelector('#tasks')).backgroundImage);
  check('the big boxes have the pencil hatch fill', /repeating-linear-gradient/.test(hatch), hatch);

  // 3 outlines fit their boxes, one edge only
  const fit = await page.evaluate(fitScript);
  const bad = fit.filter((f) => f.dw > 0.6 || f.dh > 0.6 || f.vbw > 0.6 || f.vbh > 0.6 || !f.inside);
  check('every outline covers its box and stays inside it (' + fit.length + ' boxes)', fit.length >= 4 && bad.length === 0, bad.slice(0, 3));
  const edge = await page.evaluate(() => ['#composer', '#tasks', '#sidebar'].map((s) => { const c = getComputedStyle(document.querySelector(s)); return [c.borderTopColor, c.boxShadow]; }));
  check('the box border and shadow are off, so there is no second edge', edge.every((e) => /rgba\(0, 0, 0, 0\)|transparent/.test(e[0]) && e[1] === 'none'), edge);
  const widths = await page.evaluate(() => { const p = document.querySelector('#composer > .ink-svg .f1 .ink-line'); const n = p.getTotalLength(); return { n, d: p.getAttribute('d').length }; });
  check('the outline is one closed filled stroke', widths.n > 600 && /Z$/.test(await page.evaluate(() => document.querySelector('#composer > .ink-svg .f1 .ink-line').getAttribute('d'))), widths);

  // 4 the three frames differ a little, and still mode stops the shiver
  const fr = await page.evaluate(() => Array.from(document.querySelectorAll('#composer > .ink-svg .ink-line')).map((p) => p.getAttribute('d')));
  check('three frames, all different', fr.length === 3 && new Set(fr).size === 3, fr.length);
  const anim = await page.evaluate(() => getComputedStyle(document.querySelector('#composer > .ink-svg .f2')).animationName);
  check('frames animate while shiver is on', /ink-f2/.test(anim), anim);
  await page.evaluate(() => AetherLook.set({ shiver: false })); await page.waitForTimeout(150);
  const still = await page.evaluate(() => ['f1', 'f2', 'f3'].map((f) => { const e = document.querySelector('#composer > .ink-svg .' + f); const c = getComputedStyle(e); return c.animationName + '/' + c.visibility; }));
  check('shiver off shows only the first drawing', still[0] === 'none/visible' && still[1] === 'none/hidden' && still[2] === 'none/hidden', still);
  await page.evaluate(() => AetherLook.set({ shiver: true }));

  // 5 wobble: 0 is nearly straight, 6 moves more
  const dev = async (w) => { await page.evaluate((v) => AetherLook.set({ wob: v }), w); await page.waitForTimeout(300);
    return page.evaluate(() => { const p = document.querySelector('#composer > .ink-svg .f1 .ink-line'); const n = p.getTotalLength(), top = {};
      for (let l = 0; l < n; l += 2) { const q = p.getPointAtLength(l); if (q.y < 14 && q.x > 80 && q.x < 700) { const k = Math.floor(q.x / 20); top[k] = Math.min(top[k] === undefined ? 99 : top[k], q.y); } }
      const v = Object.values(top); return Math.max(...v) - Math.min(...v); }); };
  const d0 = await dev(0), d6 = await dev(6);
  check('wobble 0 is straighter than wobble 6 (' + d0.toFixed(2) + ' vs ' + d6.toFixed(2) + ' px)', d0 < 2.4 && d6 > d0 + 1.5, [d0, d6]);
  await page.evaluate(() => AetherLook.set({ wob: 3 }));

  // 6 a new message gets its outline, and a resize re-fits it
  await page.fill('#input', 'A short test message for the pen lines'); await page.keyboard.press('Enter'); await page.waitForTimeout(3500);
  const msgs = await page.evaluate(() => [!!document.querySelector('.msg.user .bubble > .ink-svg'), !!document.querySelector('.msg:not(.user) .reply-body > .ink-svg')]);
  check('new bubbles are drawn too', msgs[0] && msgs[1], msgs);
  await page.setViewportSize({ width: 900, height: 700 }); await page.waitForTimeout(600);
  const fit2 = (await page.evaluate(fitScript)).filter((f) => f.dw > 0.6 || f.dh > 0.6 || f.vbw > 0.6 || f.vbh > 0.6 || !f.inside);
  check('after a window resize every outline still fits', fit2.length === 0, fit2.slice(0, 3));
  await page.setViewportSize({ width: 1280, height: 800 });

  // 7 orb choice is separate from the theme
  const orbs = {};
  for (const [theme, orb] of [['aurora', 'auto'], ['inkwell', 'auto'], ['notebook', 'auto'], ['chalk', 'auto'], ['crayon', 'auto'], ['blueprint', 'auto'], ['inkwell', 'neon'], ['aurora', 'planet']]) {
    await page.evaluate(([t, o]) => AetherLook.set({ theme: t, orb: o }), [theme, orb]); await page.waitForTimeout(200);
    orbs[theme + '/' + orb] = await page.evaluate(() => document.body.dataset.orbStyle);
  }
  const want = { 'aurora/auto': 'water', 'inkwell/auto': 'water', 'notebook/auto': 'pencil', 'chalk/auto': 'chalk', 'crayon/auto': 'crayon', 'blueprint/auto': 'blueprint', 'inkwell/neon': 'neon', 'aurora/planet': 'planet' };
  check('Match theme picks the theme\'s orb; a chosen orb wins on any theme', JSON.stringify(orbs) === JSON.stringify(want), orbs);
  const alt = await page.evaluate(() => ({ g: !!document.querySelector('#orb-alt-g .orb-f3'), cls: document.body.classList.contains('orb-alt'), dots: Array.from(document.querySelectorAll('.aether-dot')).map((d) => d.classList.contains('alt') && !!d.querySelector('.orb-f1')),
    water: getComputedStyle(document.getElementById('orb-waves') || document.body).display }));
  check('a drawn orb replaces the water orb and the little avatars', alt.g && alt.cls && alt.dots.length >= 1 && alt.dots.every(Boolean) && alt.water === 'none', alt);
  await page.evaluate(() => AetherLook.set({ theme: 'aurora', orb: 'auto' })); await page.waitForTimeout(200);
  const back = await page.evaluate(() => ({ orb: document.body.classList.contains('orb-alt'), dots: Array.from(document.querySelectorAll('.aether-dot')).every((d) => !d.classList.contains('alt')), theme: document.body.dataset.theme || '' }));
  check('back to Aurora and Water restores the original orb', !back.orb && back.dots && back.theme === '', back);

  // 8 pen lines can be turned off alone; a bad saved value is ignored; the choice survives a reload
  await page.evaluate(() => AetherLook.set({ theme: 'chalk', hd: false })); await page.waitForTimeout(200);
  const off = await page.evaluate(() => ({ shown: Array.from(document.querySelectorAll('.ink-svg')).some((v) => getComputedStyle(v).display !== 'none'), border: getComputedStyle(document.querySelector('#composer')).borderTopColor, hd: document.body.classList.contains('hd') }));
  check('pen lines off: chalk colours stay, no outlines, real borders back', !off.hd && !off.shown && !/rgba\(0, 0, 0, 0\)/.test(off.border), off);
  await page.evaluate(() => AetherLook.set({ theme: 'crayon', hd: null, orb: 'crayon', wob: 5, shiver: false }));
  await page.waitForTimeout(300);
  await page.reload(); await page.waitForTimeout(1200);
  const re = await page.evaluate(() => ({ theme: document.body.dataset.theme, orb: document.body.dataset.orbStyle, still: document.body.classList.contains('still'), ink: document.querySelectorAll('.ink-svg').length }));
  check('theme, orb, shiver and pen lines are still there after a reload', re.theme === 'crayon' && re.orb === 'crayon' && re.still && re.ink >= 3, re);
  await page.evaluate(() => { localStorage.setItem('aether.look', '{"theme":"nope","orb":7,"wob":99,"hd":"yes"}'); });
  await page.reload(); await page.waitForTimeout(900);
  const junk = await page.evaluate(() => ({ theme: document.body.dataset.theme || '', look: AetherLook.get() }));
  check('a damaged saved value falls back to the defaults', junk.theme === '' && junk.look.theme === 'aurora' && junk.look.wob === 3 && junk.look.orb === 'auto', junk);

  // 9 every theme: a picture, and light themes keep dark text on light paper
  if (shotsAt) fs.mkdirSync(shotsAt, { recursive: true });
  const contrast = {}, welcome = {};
  for (const t of ['inkwell', 'notebook', 'chalk', 'crayon', 'blueprint']) {   // the first-run welcome page is still up here
    await page.evaluate((x) => AetherLook.set({ theme: x, hd: null }), t); await page.waitForTimeout(250);
    welcome[t] = await page.evaluate(() => { const e = document.querySelector('.welcome-title'); if (!e || !e.offsetWidth) return 99;
      const c = (x) => x.match(/[\d.]+/g).map(Number); const lum = (r) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r[0]) + 0.7152 * f(r[1]) + 0.0722 * f(r[2]); };
      const cs = getComputedStyle(e), fill = cs.webkitTextFillColor || cs.color; const l1 = lum(c(fill)), l2 = lum(c(getComputedStyle(document.body).backgroundColor)); return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 10) / 10; });
  }
  check('the welcome title is readable on every theme (' + JSON.stringify(welcome) + ')', Object.values(welcome).every((v) => v >= 7), welcome);
  for (let i = 0; i < 6; i++) { const sk = await page.$('#welcome-skip:visible'); if (!sk) break; await sk.click(); await page.waitForTimeout(350); }
  await page.fill('#input', 'Can you tidy my Documents folder? Put the reports and the photos in their own folders.'); await page.keyboard.press('Enter'); await page.waitForTimeout(3500);
  for (const t of ['inkwell', 'notebook', 'chalk', 'crayon', 'blueprint']) {
    await page.evaluate((x) => AetherLook.set({ theme: x, orb: 'auto', hd: null, shiver: false }), t); await page.waitForTimeout(500);
    contrast[t] = await page.evaluate(() => { const c = (s) => s.match(/[\d.]+/g).map(Number); const lum = (rgb) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]); };
      const bg = c(getComputedStyle(document.body).backgroundColor), fg = c(getComputedStyle(document.body).color);
      const l1 = lum(bg), l2 = lum(fg); return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 10) / 10; });
    if (shotsAt) await page.screenshot({ path: path.join(shotsAt, t + '.png') });
  }
  check('text on every theme has a contrast of at least 7 (' + JSON.stringify(contrast) + ')', Object.values(contrast).every((v) => v >= 7), contrast);

  check('no page errors', page.errs.length === 0, page.errs.slice(0, 3));
  await browser.close();
  console.log(checks + ' checks, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
