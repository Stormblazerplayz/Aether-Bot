/* Typing that switches between Aether's 3 typing sounds. Three ways to switch:
 *   Take turns: 1, 2, 3, 1, 2, 3 ...     (how replies are written today)
 *   Random:     any of the 3, never the same one twice in a row
 *   By key:     letters tap (2), the space bar thocks (1), Enter ticks (3), a quick run of letters rotates through all three
 * Below, a sound can be edited as plain numbers and played at once, to try a new one before it goes into Aether. */
const { el } = Lab;
const root = Lab.stage;
root.classList.add('ts');
const NAMES = ['typing1', 'typing2', 'typing3'];
const WORDS = ['soft muted thock', 'light tap', 'gentle low tick'];

root.appendChild(el('h2', '', 'Typing sounds'));
root.appendChild(el('p', 'note', 'Type in the box. Each key press plays one of the 3 sounds. Pick how it switches.'));

const modes = [['turns', 'Take turns'], ['random', 'Random'], ['key', 'By key']];
const state = { mode: 'turns', n: 0, last: -1, lastAt: 0, played: [] };
const row = el('div', 'row');
const modeBtns = modes.map(([id, label]) => { const b = el('button', 'pill', label); b.type = 'button'; b.addEventListener('click', () => { state.mode = id; state.n = 0; state.lastAt = 0; paintModes(); box.focus(); }); row.appendChild(b); return b; });
function paintModes() { modeBtns.forEach((b, i) => b.classList.toggle('on', modes[i][0] === state.mode)); }
const box = el('textarea'); box.placeholder = 'Type here...'; box.setAttribute('aria-label', 'Type to hear the sounds');
const keys = el('div', 'keys');
const caps = NAMES.map((name, i) => {
  const c = el('button', 'cap'); c.type = 'button';
  c.append(el('b', '', 'Sound ' + (i + 1)), el('span', '', WORDS[i]));
  c.addEventListener('click', () => play(i));
  keys.appendChild(c);
  return c;
});
const log = el('div', 'log');
log.setAttribute('aria-live', 'off');
root.append(row, box, keys, log);

function play(i) {
  state.last = i;
  state.played.push(i + 1);
  if (state.played.length > 40) state.played.shift();
  Lab.sound(NAMES[i]);
  caps[i].classList.add('hit');
  setTimeout(() => caps[i].classList.remove('hit'), 90);
  log.textContent = 'played: ' + state.played.join(' ');
}

function pickFor(event) {
  if (state.mode === 'random') { let i; do { i = Math.floor(Math.random() * 3); } while (i === state.last); return i; }
  if (state.mode === 'key') {
    if (event.key === ' ') return 0;
    if (event.key === 'Enter') return 2;
    // a quick run of letters rotates (so fast typing does not repeat one tap); a slow letter is the light tap
    const fast = performance.now() - state.lastAt < 160;
    if (!fast) return 1;
    state.n += 1;
    return [1, 2, 1, 0][state.n % 4];
  }
  const i = state.n % 3; state.n += 1; return i;
}

box.addEventListener('keydown', (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
  const printable = event.key.length === 1 || event.key === 'Enter' || event.key === 'Backspace';
  if (!printable) return;
  play(event.key === 'Backspace' ? 2 : pickFor(event));
  state.lastAt = performance.now();
});

// ---- edit a sound live ----------------------------------------------------------------------------------------------
root.appendChild(el('h3', '', 'Make a new sound'));
root.appendChild(el('p', 'note', 'A sound is a list of notes: [start seconds, pitch Hz or [from, to], length seconds, loudness, brightness, optional fade speed]. Change a number and press Play.'));
const edit = el('div', 'edit');
const area = el('textarea');
area.spellcheck = false;
area.value = JSON.stringify({ peak: 0.12, notes: [[0, [520, 430], 0.05, 1, 0.05, 6.5]] }, null, 1);
area.setAttribute('aria-label', 'Sound definition');
const bad = el('div', 'bad');
const playBtn = el('button', 'pill on', 'Play it'); playBtn.type = 'button';
function playEdited() {
  try {
    const def = JSON.parse(area.value);
    if (!def || !Array.isArray(def.notes) || !def.notes.length) throw new Error('It needs a "notes" list.');
    for (const n of def.notes) if (!Array.isArray(n) || n.length < 4 || n.slice(0, 4).some((v, i) => i !== 1 && typeof v !== 'number')) throw new Error('Each note needs at least 4 numbers.');
    bad.textContent = '';
    Lab.soundDef(def);
  } catch (err) { bad.textContent = err.message; }
}
playBtn.addEventListener('click', playEdited);
area.addEventListener('keydown', (e) => { if (e.ctrlKey && e.key === 'Enter') playEdited(); });
const presets = el('div', 'row');
[['Soft thock', { peak: 0.14, notes: [[0, [190, 105], 0.07, 1, 0.08, 5.5]] }], ['Light tap', { peak: 0.1, notes: [[0, [2100, 1700], 0.03, 1, 0, 7]] }], ['Low tick', { peak: 0.12, notes: [[0, [520, 430], 0.05, 1, 0.05, 6.5]] }], ['Marble', { peak: 0.1, notes: [[0, [1500, 900], 0.06, 1, 0.3, 6], [0.012, [2300, 1800], 0.03, 0.4, 0.1, 8]] }]].forEach(([name, def]) => {
  const b = el('button', 'pill', name); b.type = 'button';
  b.addEventListener('click', () => { area.value = JSON.stringify(def, null, 1); playEdited(); });
  presets.appendChild(b);
});
edit.append(presets, area, bad, playBtn);
root.appendChild(edit);
paintModes();
box.focus();
window.__ts = { state, play, pickFor };  // a handle for the automatic checks
