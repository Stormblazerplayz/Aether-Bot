/* Runs one preview: loads lab/previews/<name>/preview.css and preview.js (as a module) into #stage.
 * The preview gets a global `Lab`:
 *   Lab.stage                    the element to build in
 *   Lab.sound('typing1')         play one of Aether's own sounds (names: AetherLib.sfxNames)
 *   Lab.soundDef({notes:[...]})  play a new sound made from notes, to try one before it is added
 *   Lab.three()                  Forge 3D's three.js, loaded when asked: const THREE = await Lab.three();
 *   Lab.forge()                  Forge 3D's own modelling code (Primitives, CSG, Mesh), loaded when asked
 *   Lab.library()                the model library: list, get, use, search, save, toThree, toOBJ (every Forge 3D model is kept there)
 *   Lab.el(tag, className, text) a small helper to build elements */
(function () {
  'use strict';
  const params = new URLSearchParams(location.search);
  const id = params.get('p') || '';
  const tell = (m) => { try { parent.postMessage(m, location.origin); } catch (err) { /* not inside the lab */ } };
  const stage = document.getElementById('stage');

  function fail(message) {
    tell({ lab: 'error', message });
    const box = document.createElement('div');
    box.className = 'err';
    box.textContent = message;
    stage.appendChild(box);
  }

  window.addEventListener('error', (e) => fail(e.message + (e.filename ? ' (' + e.filename.split('/').slice(-2).join('/') + ':' + e.lineno + ')' : '')));
  window.addEventListener('unhandledrejection', (e) => fail(String(e.reason && e.reason.message ? e.reason.message : e.reason)));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || ((e.ctrlKey || e.metaKey) && (e.key === 'r' || e.key === 'R'))) {
      if (e.key !== 'Escape') e.preventDefault();
      try { parent.labKey(e); } catch (err) { /* not inside the lab */ }
    }
  });

  window.Lab = {
    stage,
    sound: (name) => tell({ lab: 'sound', name }),
    soundDef: (def) => tell({ lab: 'soundDef', def }),
    three: () => import('/lab/forge/vendor/three.module.js'),
    forge: () => import('/lab/forge/engine.js'),
    library: () => import('/lab/library.js?v=1'),
    el(tag, className, text) {
      const n = document.createElement(tag);
      if (className) n.className = className;
      if (text !== undefined) n.textContent = text;
      return n;
    },
  };

  if (!/^[A-Za-z0-9_-]{1,60}$/.test(id)) { fail('No preview named "' + id + '".'); return; }
  const base = '/lab/previews/' + id + '/';
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = base + 'preview.css?t=' + Date.now();
  document.head.appendChild(css);
  import(base + 'preview.js?t=' + Date.now()).then(() => tell({ lab: 'ready' }), (err) => fail('preview.js failed: ' + (err && err.message ? err.message : err)));
})();
