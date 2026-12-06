// Prefs: the page's own choices that have to survive a restart. They are the words typed and not sent, the work-time slider,
// the Think and Search switches, the voice and sound settings, and the hellos that still wait for a key.
//
// The page cannot keep these in its own storage. Aether serves the page from a port that is different at every start,
// and a browser keeps its storage for each address, so what was saved last time is out of reach this time. The engine
// keeps them instead (src/prefs.h). This file is the page's side. The page reads and writes through it as it would
// through local storage; it sends each change to the engine a moment later, and it loads the engine's copy when the page
// opens. Local storage stays as a copy for this visit, so a read never waits.
//
// A change that the engine has not confirmed yet is written down too (the "journal"). A page that reloads before its last
// change was sent then keeps that change, and does not take the engine's older text in its place. Nothing is sent until
// the engine's copy has been loaded once, so an old copy can never land on top of newer text.
// No page references: the same file runs under Node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AetherPrefs = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // The engine's rules (src/prefs.h), so that the page does not send what would be refused.
  const NAME = /^aether\.[a-z0-9._-]+$/;
  const MAX_NAME = 40;
  const MAX_VALUE = 1000000; // bytes in one choice
  const MAX_TOTAL = 2000000; // bytes in all of them, names included
  const MAX_PREFS = 24;

  const JOURNAL = 'aether.sync.v1'; // the names the engine has not confirmed; kept in this page only, never sent
  const WAIT_MS = 400; // a change is sent this long after the last change...
  const LONGEST_MS = 2000; // ...and no change waits longer than this, however long the typing goes on
  const RETRY_MS = [2000, 5000, 15000, 30000]; // the waits between tries while the engine does not answer
  const WARN_AFTER = 3; // failed tries in a row before the person is told
  const LOAD_MS = 4000; // the longest the page waits for the engine's copy
  const SAVE_MS = 10000; // the longest a send is waited for; after this it counts as failed
  const CLOSING_BYTES = 60000; // a send while the page closes can carry about this much (a browser's limit)

  // The names the page may use. The journal is not one of them: it is never sent.
  function validName(name) {
    return typeof name === 'string' && name.length <= MAX_NAME && NAME.test(name) && name !== JOURNAL;
  }

  // How many bytes the text takes in the engine's file (UTF-8).
  function byteLength(text) {
    const value = String(text);
    if (typeof TextEncoder === 'function') return new TextEncoder().encode(value).length;
    return value.length * 3; // the most it can be, for a browser without TextEncoder
  }

  function safe(fn, fallback) {
    try {
      return fn();
    } catch (err) {
      return fallback;
    }
  }

  // options:
  //   local   {get(name), set(name, text), remove(name)}: this page's own storage. It may throw (a blocked store).
  //   remote  {load() -> Promise of {name: text}, save(changes, {keepalive}) -> Promise}: the engine. A refusal for what
  //           the change holds rejects with status 400; any other rejection is "try again later".
  //   known   the names this page uses. One that the engine lacks and the page has is sent up.
  //   onProblem(text)  called when changes cannot be kept: once until the engine answers again, and once for each
  //           name that the engine refuses.
  //   timers {set(fn, ms), clear(id)} and now(): the clock, for tests.
  function create(options) {
    const opts = options || {};
    const local = opts.local || { get: () => null, set: () => {}, remove: () => {} };
    const remote = opts.remote || {
      load: () => Promise.reject(new Error('No engine.')),
      save: () => Promise.reject(new Error('No engine.')),
    };
    const known = (opts.known || []).filter(validName);
    const warn = typeof opts.onProblem === 'function' ? opts.onProblem : () => {};
    const timers = opts.timers || { set: (fn, ms) => setTimeout(fn, ms), clear: (id) => clearTimeout(id) };
    const clock = typeof opts.now === 'function' ? opts.now : () => Date.now();

    const cache = new Map(); // name -> text, or null for none: what the page sees, so a read never waits
    const pending = new Set(readJournal()); // names whose newest text the engine has not confirmed
    const refusedNames = new Set(); // names that the person has been told the engine refuses
    let ready = false; // the engine's copy has been loaded
    let loading = null; // the load that is on its way
    let loadTimer = null; // the wait before the next try at loading
    let loadFailures = 0;
    let sending = false;
    let closeAfter = false; // the page is closing: when the send on its way is done, send what is left
    let timer = null;
    let firstAt = 0; // when the oldest change that waits was made
    let retryAt = 0; // not before this moment, after a failed try
    let failures = 0;
    let told = false;

    function readJournal() {
      const text = safe(() => local.get(JOURNAL), null);
      const list = safe(() => JSON.parse(text), null);
      return Array.isArray(list) ? list.filter(validName).slice(0, MAX_PREFS) : [];
    }

    function saveJournal() {
      safe(() => (pending.size ? local.set(JOURNAL, JSON.stringify([...pending])) : local.remove(JOURNAL)));
    }

    function read(name) {
      if (cache.has(name)) return cache.get(name);
      const text = safe(() => local.get(name), null);
      const value = typeof text === 'string' ? text : null;
      cache.set(name, value);
      return value;
    }

    // null forgets the name.
    function write(name, text) {
      cache.set(name, text);
      safe(() => (text === null ? local.remove(name) : local.set(name, text)));
    }

    // Says that changes are not being kept, once, until the engine has answered again.
    function tell(text) {
      if (told) return;
      told = true;
      safe(() => warn(text));
    }

    // Says that the engine refused this name, once for each name.
    function tellRefused(name, text) {
      if (refusedNames.has(name)) return;
      refusedNames.add(name);
      safe(() => warn(text || 'Aether could not keep your latest settings.'));
    }

    function schedule(wait) {
      if (!ready || sending || pending.size === 0) return;
      if (timer !== null) timers.clear(timer);
      const now = clock();
      let delay = wait === undefined ? WAIT_MS : wait;
      if (wait === undefined && firstAt) delay = Math.min(delay, Math.max(0, firstAt + LONGEST_MS - now));
      delay = Math.max(delay, retryAt - now); // a try that failed is not hurried by the next change
      timer = timers.set(run, delay);
    }

    function run() {
      timer = null;
      send(false);
    }

    function mark(name) {
      if (!firstAt) firstAt = clock();
      pending.add(name);
      saveJournal();
      schedule();
    }

    function withTimeout(promise, ms) {
      return new Promise((resolve, reject) => {
        const id = timers.set(() => reject(new Error('The engine did not answer.')), ms);
        Promise.resolve(promise).then(
          (value) => {
            timers.clear(id);
            resolve(value);
          },
          (err) => {
            timers.clear(id);
            reject(err);
          }
        );
      });
    }

    // One call to the engine: kept, refused for what it holds (the engine says why), or failed (try again later).
    async function attempt(changes, closing) {
      // The size of the request as it goes over the wire: {"set":{"name":"text",...}} with every quote and line break
      // written out. A browser keeps a request going after the page closes only when it is small.
      let bytes = 8;
      for (const name of Object.keys(changes)) bytes += byteLength(JSON.stringify(name)) + 1 + byteLength(JSON.stringify(changes[name])) + 1;
      const keepalive = closing === true && bytes < CLOSING_BYTES;
      try {
        await withTimeout(remote.save(changes, { keepalive }), SAVE_MS);
        return { kind: 'kept', said: '' };
      } catch (err) {
        if (err && err.status === 400) return { kind: 'refused', said: err.message ? String(err.message).trim() : '' };
        return { kind: 'failed', said: '' };
      }
    }

    // Sends every name that waits, with its text as it is now (null for a name that was forgotten).
    async function send(closing) {
      if (!ready || sending || pending.size === 0) return;
      sending = true;
      firstAt = 0;
      const names = [...pending];
      const sent = {};
      for (const name of names) sent[name] = read(name);
      const settled = new Set(); // the names the engine has answered for: kept, or refused for good
      const refused = []; // [name, what the engine said]
      let failed = false;

      const whole = await attempt(sent, closing);
      if (whole.kind === 'kept') {
        for (const name of names) settled.add(name);
      } else if (whole.kind === 'refused' && names.length === 1) {
        settled.add(names[0]);
        refused.push([names[0], whole.said]);
      } else if (whole.kind === 'refused') {
        // The engine takes all of a change or none of it, so one refused name would hold back the others. They go one
        // at a time instead: what can be kept is kept, and the refused name is dropped.
        for (const name of names) {
          const one = await attempt({ [name]: sent[name] }, closing);
          if (one.kind === 'failed') {
            failed = true;
            break;
          }
          settled.add(name);
          if (one.kind === 'refused') refused.push([name, one.said]);
        }
      } else {
        failed = true;
      }
      sending = false;
      // A name that was changed while the send was on its way still waits.
      for (const name of settled) if (read(name) === sent[name]) pending.delete(name);
      saveJournal();
      if (failed) {
        failures += 1;
        retryAt = clock() + RETRY_MS[Math.min(failures, RETRY_MS.length) - 1];
        if (failures >= WARN_AFTER) tell('Aether could not save your settings on this PC just now. It keeps trying.');
      } else {
        failures = 0;
        retryAt = 0;
        told = false;
      }
      for (const [name, said] of refused) tellRefused(name, said);
      if (closeAfter) {
        closeAfter = false;
        if (!failed && pending.size > 0) return send(true);
      }
      schedule();
    }

    // One try at loading the engine's copy. The engine's text replaces the page's, except for a name whose newest text the
    // engine has not confirmed. False (never an error) when the engine did not answer; the page then works from its own
    // storage, sends nothing, and tries again a little later.
    async function load() {
      if (loadTimer !== null) {
        timers.clear(loadTimer);
        loadTimer = null;
      }
      let table = null;
      try {
        table = await withTimeout(remote.load(), LOAD_MS);
      } catch (err) {
        table = null;
      }
      if (!table || typeof table !== 'object' || Array.isArray(table)) {
        loadFailures += 1;
        if (loadFailures >= WARN_AFTER) tell('Aether could not read your saved settings from this PC just now. It keeps trying.');
        loadTimer = timers.set(() => {
          loadTimer = null;
          hydrate();
        }, RETRY_MS[Math.min(loadFailures, RETRY_MS.length) - 1]);
        return false;
      }
      for (const name of Object.keys(table)) {
        if (!validName(name) || typeof table[name] !== 'string' || pending.has(name)) continue;
        if (read(name) !== table[name]) write(name, table[name]);
      }
      for (const name of known) {
        // The page has it and the engine does not: it was never sent, so it goes up now.
        if (!Object.prototype.hasOwnProperty.call(table, name) && !pending.has(name) && read(name) !== null) {
          pending.add(name);
        }
      }
      loadFailures = 0;
      told = false;
      ready = true;
      saveJournal();
      schedule(0);
      return true;
    }

    // Loads the engine's copy once. True when it is loaded (now or before). Callers at the same time share one load.
    function hydrate() {
      if (ready) return Promise.resolve(true);
      if (!loading) {
        loading = load().then((done) => {
          loading = null;
          return done;
        });
      }
      return loading;
    }

    return {
      // The text kept under the name, or null.
      get(name) {
        return validName(name) ? read(name) : null;
      },
      // Keeps text under the name and sends it to the engine soon. False for a name or text that cannot be kept (the
      // text is more than the engine keeps for one choice); nothing changes then.
      set(name, text) {
        if (!validName(name) || typeof text !== 'string' || byteLength(text) > MAX_VALUE) return false;
        if (read(name) !== text) {
          write(name, text);
          mark(name);
        }
        return true;
      },
      // Forgets the name.
      remove(name) {
        if (!validName(name)) return false;
        if (read(name) !== null) {
          write(name, null);
          mark(name);
        }
        return true;
      },
      // Something else wrote this name in local storage (the sound settings do): take its text as it is now and send it.
      touch(name) {
        if (!validName(name)) return false;
        cache.delete(name);
        mark(name);
        return true;
      },
      hydrate,
      // Sends what waits, now. The page calls it when it closes or goes out of sight. A send that is on its way is
      // followed by one for what is left.
      flush() {
        if (timer !== null) {
          timers.clear(timer);
          timer = null;
        }
        if (sending) {
          closeAfter = true;
          return Promise.resolve();
        }
        return send(true);
      },
      isReady: () => ready,
      waiting: () => [...pending],
    };
  }

  return { create, validName, byteLength, MAX_NAME, MAX_VALUE, MAX_TOTAL, MAX_PREFS, JOURNAL, CLOSING_BYTES };
});
