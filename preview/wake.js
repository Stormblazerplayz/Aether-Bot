
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var KEY = 'aether-preview-v1';
  var saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { saved = {}; }
  function persist() { try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (e) { /* the preview works without it */ } }

  // ---- silent checking
  var THREADS = [
    { name: 'Make the menu', st: 'work', note: 'working' },
    { name: 'Fix the lag', st: 'ok', note: 'checked 1 time' },
    { name: 'Write the guide', st: 'ok', note: 'checked 2 times' }
  ];
  function drawThreads() {
    var host = $('th-list');
    host.textContent = '';
    THREADS.forEach(function (t) {
      var r = document.createElement('div'); r.className = 'thread';
      var d = document.createElement('span'); d.className = 'dot ' + t.st;
      var n = document.createElement('span'); n.textContent = t.name;
      var b = document.createElement('span'); b.className = 'badge' + (t.st === 'ok' ? ' ok' : ''); b.textContent = t.note;
      r.appendChild(d); r.appendChild(n); r.appendChild(b); host.appendChild(r);
    });
  }
  drawThreads();
  $('ck-rounds').addEventListener('input', function () { $('ck-rounds-n').textContent = $('ck-rounds').value; });

  var running = false, timers = [];
  function logLine(cls, text) {
    var log = $('ck-log');
    var empty = log.querySelector('.empty'); if (empty) log.removeChild(empty);
    var d = document.createElement('div'); d.className = cls; d.textContent = text; log.appendChild(d);
  }
  function main(text) {
    var c = $('ck-chat');
    if (c.firstChild && c.firstChild.textContent === 'Nothing yet.') c.textContent = '';
    var b = document.createElement('div'); b.className = 'bubble ai'; b.textContent = text; c.appendChild(b);
  }
  $('ck-run').addEventListener('click', function () {
    if (running) return;
    var rounds = parseInt($('ck-rounds').value, 10);
    var on = $('ck-on').checked, show = $('ck-show').checked;
    running = true; $('ck-run').disabled = true;
    $('ck-log').textContent = ''; $('ck-chat').textContent = ''; main('Nothing yet.');
    THREADS[0] = { name: 'Make the menu', st: 'work', note: 'working' }; drawThreads();
    var bar = $('ck-bar').value.trim() || 'what you asked for';
    var steps = [];
    steps.push(['', 'Thread: first result ready (no screenshots yet).', 'work']);
    if (!on) {
      steps.push(['good', 'Checking is off, so the result goes straight to you.', 'ok']);
    } else {
      steps.push(['silent', 'Aether checks it against: "' + bar.slice(0, 70) + (bar.length > 70 ? '...' : '') + '"', 'check']);
      steps.push(['silent', 'Does not meet it: no screenshots of the changed screens.', 'check']);
      if (rounds >= 2) {
        steps.push(['fix', 'Silent message to the thread: add screenshots of every changed screen, then look at each one closely.', 'work']);
        steps.push(['', 'Thread: second result ready (3 screenshots, one button looks cut off).', 'work']);
        steps.push(['silent', 'Check 2: nearly there, one button is clipped.', 'check']);
      }
      if (rounds >= 3) {
        steps.push(['fix', 'Silent message to the thread: fix the clipped button and show the picture again.', 'work']);
        steps.push(['', 'Thread: third result ready.', 'work']);
        steps.push(['good', 'Check 3: meets the bar. Delivered to you.', 'ok']);
      } else {
        steps.push(['silent', 'Round limit (' + rounds + ') reached. Delivered with a note about what is still weak.', 'ok']);
      }
    }
    var i = 0, checks = 0;
    function next() {
      if (i >= steps.length) { finish(); return; }
      var s = steps[i++];
      logLine(s[0], s[1]);
      if (s[2] === 'check') checks++;
      THREADS[0].st = s[2] === 'ok' ? 'ok' : s[2];
      THREADS[0].note = s[2] === 'check' ? 'checking' : s[2] === 'ok' ? (checks ? 'checked ' + checks + (checks === 1 ? ' time' : ' times') : 'not checked') : 'working';
      drawThreads();
      if (show && (s[0] === 'silent' || s[0] === 'fix')) main('[check] ' + s[1]);
      $('ck-state').textContent = s[2] === 'check' ? 'Aether is checking quietly...' : s[2] === 'ok' ? '' : 'The thread is working...';
      timers.push(setTimeout(next, 900));
    }
    function finish() {
      var checkedTotal = checks;
      $('ck-chat').textContent = '';
      main(on ? 'The menu is done. I checked it ' + (rounds >= 3 ? '3 times' : rounds + ' time' + (rounds > 1 ? 's' : '')) + ' before showing you. Pictures attached.' : 'The menu is done. Pictures attached.');
      $('ck-state').textContent = 'Done.';
      running = false; $('ck-run').disabled = false;
    }
    next();
  });

  // ---- wake-ups
  var WAKES = [
    ['', 'Looked at the list: nothing is due. No model call. Back to sleep.'],
    ['good', 'Morning brief is due (once a day). Wrote it into the chat: "Good morning. Two threads are working, one needs you."'],
    ['silent', 'The "Make the menu" thread reported done. Checking its result quietly against what you asked.'],
    ['fix', 'Check found a clipped button. Silent message to the thread: fix it and show the picture again. Nothing shown in the chat.'],
    ['', 'Looked at the list: the thread is still working. Nothing to do.'],
    ['good', 'Second check: meets the bar. Told you in the chat: "The menu is done, checked 2 times."'],
    ['silent', 'Chose to do something useful: "Tidy notes" thread would help, but starting threads needs permission, so it asks you once.'],
    ['', 'Waiting for your answer. Nothing else to do.']
  ];
  var wake = { i: 0, minutes: 7 * 60 };
  function clockText(m) {
    var h = Math.floor(m / 60) % 24, mm = m % 60, ap = h >= 12 ? 'pm' : 'am', hh = h % 12 || 12;
    return hh + ':' + (mm < 10 ? '0' : '') + mm + ' ' + ap;
  }
  function wakeLog(cls, t) {
    var log = $('wk-log'); var e = log.querySelector('.empty'); if (e) log.removeChild(e);
    var d = document.createElement('div'); d.className = cls; d.textContent = t; log.appendChild(d);
    log.scrollTop = log.scrollHeight;
  }
  function isQuiet(m) { var h = Math.floor(m / 60) % 24; return h >= 23 || h < 7; }
  $('wk-next').addEventListener('click', function () {
    var step = parseInt($('wk-int').value, 10);
    wake.minutes += step;
    var stamp = clockText(wake.minutes) + '  ';
    $('wk-clock').textContent = 'Pretend time: ' + clockText(wake.minutes);
    if ($('wk-quiet').checked && isQuiet(wake.minutes)) { wakeLog('', stamp + 'Quiet hours. Slept through. Nothing is written.'); return; }
    if (!$('wk-pick').checked) { wakeLog('', stamp + 'Choosing is off: only the morning brief and your own threads run. Nothing new started.'); return; }
    var w = WAKES[wake.i % WAKES.length]; wake.i++;
    wakeLog(w[0], stamp + w[1]);
    $('wk-sub').textContent = 'Next wake-up at ' + clockText(wake.minutes + step);
  });
  $('wk-reset').addEventListener('click', function () {
    wake = { i: 0, minutes: 7 * 60 };
    $('wk-clock').textContent = 'Pretend time: ' + clockText(wake.minutes);
    $('wk-log').innerHTML = '<div class="empty">Press "Skip to the next wake-up".</div>'; $('wk-sub').textContent = '';
  });
})();
