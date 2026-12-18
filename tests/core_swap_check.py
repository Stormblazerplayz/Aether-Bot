#!/usr/bin/env python3
"""Proves that swapping Aether's core keeps the same window, process, port and session.

Runs the real host (Aether.exe, off-screen, no page) with real core DLLs, so it needs no WebView2 and works under wine
on Linux as well as on Windows. It never touches the real data folder.

  python3 tests/core_swap_check.py --exe DIR_WITH_AETHER_EXE --coreA A.dll --coreB B.dll --coreF F.dll --probe probe.exe
    DIR_WITH_AETHER_EXE holds Aether.exe and aether_hwnd_probe.exe. coreA/coreB report core-A / core-B as their build;
    coreF is built with -DAETHER_TEST_FAIL_START=ON and refuses to start. Use --wine to run under wine.
"""
import argparse, json, os, re, shutil, subprocess, sys, tempfile, time, urllib.request, urllib.error

ap = argparse.ArgumentParser()
ap.add_argument('--exe', required=True)
ap.add_argument('--coreA', required=True)
ap.add_argument('--coreB', required=True)
ap.add_argument('--coreF', required=True)
ap.add_argument('--wine', action='store_true')
ap.add_argument('--fake', help='path to tests/fake_anthropic.py: also checks that a swap waits for a reply in progress')
args = ap.parse_args()

checks = []
def check(name, ok, detail=''):
    checks.append((name, bool(ok)))
    print(('PASS ' if ok else 'FAIL ') + name + (('  [' + str(detail) + ']') if detail and not ok else ''), flush=True)

def winpath(p):
    return ('Z:' + p.replace('/', '\\')) if args.wine else p

def launch(exe, *a):
    cmd = [exe, *a]
    env = dict(os.environ)
    if FAKE_URL: env['AETHER_API_BASE'] = FAKE_URL
    if args.wine:
        env.pop('TMPDIR', None); env.pop('TEMP', None); env.pop('TMP', None)
        env['WINEPREFIX'] = WINEPREFIX; env['WINEDEBUG'] = '-all'
        cmd = ['/usr/lib/wine/wine64'] + cmd
    return subprocess.Popen(cmd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)

def run_probe():
    p = launch(os.path.join(args.exe, 'aether_hwnd_probe.exe'))
    out = p.communicate(timeout=60)[0].decode(errors='replace')
    m = re.search(r'hwnd=(\d+) pid=(\d+) alive=(\d)', out)
    return (int(m.group(1)), int(m.group(2)), m.group(3) == '1') if m else (0, 0, False)

def wait(fn, secs, what):
    end = time.time() + secs
    while time.time() < end:
        try:
            v = fn()
            if v: return v
        except Exception:
            pass
        time.sleep(0.25)
    return None

def jread(path):
    with open(path) as f: return json.load(f)

def http(url, headers=None, body=None, method=None):
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None, headers=headers or {}, method=method)
    if body is not None: req.add_header('Content-Type', 'application/json')
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()

def stage(src, name, data):
    core = os.path.join(data, 'core'); os.makedirs(core, exist_ok=True)
    tmp = os.path.join(core, name + '.part'); shutil.copy(src, tmp); os.replace(tmp, os.path.join(core, name))

def request_swap(data, name):
    with open(os.path.join(data, 'core', 'pending.txt'), 'w') as f: f.write(name)

FAKE_URL = None
fake_proc = None
if args.fake:
    fake_proc = subprocess.Popen([sys.executable, args.fake], stdout=subprocess.PIPE, text=True)
    FAKE_URL = fake_proc.stdout.readline().strip()
WINEPREFIX = os.path.join(tempfile.gettempdir(), 'aether-wine-swap')
work = tempfile.mkdtemp(prefix='swapcheck-')
host_dir = os.path.join(work, 'host'); data = os.path.join(work, 'data')
shutil.copytree(args.exe, host_dir)
shutil.copy(args.coreA, os.path.join(host_dir, 'Aether.core.dll'))
exe = os.path.join(host_dir, 'Aether.exe')
args.exe = host_dir
procs = []

def start_host():
    try: os.remove(os.path.join(data, 'host-state.json'))   # a killed host leaves its state file behind
    except OSError: pass
    p = launch(exe, '--offscreen', '--no-webview', '--data', winpath(data)); procs.append(p)
    st = wait(lambda: (lambda s: s if s.get('hwnd') and s.get('url') else None)(jread(os.path.join(data, 'host-state.json'))), 90, 'host up')
    return p, st

def api(st, path, token, method=None, body=None):
    return http(st['url'].rstrip('/') + path, {'X-Aether-Token': token}, body, method)

def page_token(st):
    status, html = http(st['url'])
    m = re.search(r'name="aether-token"\s+content="([^"]+)"', html)
    return m.group(1) if m else ''

try:
    # ---- start on core A
    p, s0 = start_host()
    check('host starts on core A with a window', s0 and s0['build'] == 'core-A' and s0['hwnd'] != 0, s0)
    h0, pid0, alive0 = run_probe()
    check('outside probe sees the same window as the host reports', h0 == s0['hwnd'] and alive0 and pid0 == s0['pid'], (h0, s0))
    token = page_token(s0)
    check('page token read', len(token) > 20)
    st, body = api(s0, '/api/state', token)
    check('core A answers /api/state as core-A', st == 200 and json.loads(body).get('core') == 'core-A', body[:200])
    st, body = api(s0, '/api/chats', token, 'POST', {})
    chat_id = json.loads(body).get('id') if st == 200 else None
    check('a chat is saved before the swap', chat_id is not None, (st, body[:200]))

    if FAKE_URL:
        # A reply in progress is not cut off: the swap waits until it is finished.
        import threading
        st, _ = api(s0, '/api/key', token, 'POST', {'key': 'sk-ant-test-0123456789abcdefghij'})
        result = {}
        def talk():
            r = urllib.request.Request(s0['url'].rstrip('/') + '/api/chats/%s/messages' % chat_id, data=json.dumps({'text': '[long] keep going'}).encode(),
                                       headers={'X-Aether-Token': token, 'Content-Type': 'application/json'})
            with urllib.request.urlopen(r, timeout=60) as resp:
                result['status'] = resp.status; result['raw'] = resp.read().decode()
        t = threading.Thread(target=talk); t.start()
        time.sleep(1.0)
        stage(args.coreB, 'aether-core-B.dll', data); request_swap(data, 'aether-core-B.dll')
        time.sleep(2.5)
        mid = jread(os.path.join(data, 'host-state.json'))
        check('the swap waits while a reply is being written', t.is_alive() and mid['swaps'] == 0, (t.is_alive(), mid))
        t.join(timeout=60)
        events = [json.loads(l) for l in result.get('raw', '').splitlines() if l.strip().startswith('{')]
        kinds = [e.get('t') for e in events]
        check('the reply in progress finished whole (last event is done)', result.get('status') == 200 and kinds and kinds[-1] == 'done', kinds[-3:])
        check('and the reply has no error event', 'error' not in kinds, kinds[-5:])
    # ---- swap A -> B (file staged, then pending.txt, the way build.ps1 does it)
    if not FAKE_URL:
        stage(args.coreB, 'aether-core-B.dll', data); request_swap(data, 'aether-core-B.dll')
    s1 = wait(lambda: (lambda s: s if s.get('swaps') == 1 else None)(jread(os.path.join(data, 'host-state.json'))), 60, 'swap 1')
    check('swap to core B happened', s1 is not None, jread(os.path.join(data, 'host-state.json')))
    h1, pid1, alive1 = run_probe()
    check('SAME WINDOW handle after swap (outside probe)', h1 == h0 and alive1, (h0, h1))
    check('SAME WINDOW handle after swap (host state)', s1['hwnd'] == s0['hwnd'], (s0['hwnd'], s1['hwnd']))
    check('same process after swap', pid1 == pid0 and s1['pid'] == s0['pid'] and p.poll() is None, (pid0, pid1))
    check('same address (port) after swap', s1['url'] == s0['url'], (s0['url'], s1['url']))
    check('page files unchanged, so no page reload was needed', s1['assets'] == s0['assets'], (s0['assets'], s1['assets']))
    st, body = api(s1, '/api/state', token)
    check('the OLD session token still works on core B (the open page carries on)', st == 200, (st, body[:200]))
    check('core B is the one answering', st == 200 and json.loads(body).get('core') == 'core-B', body[:200])
    st, body = api(s1, '/api/chats', token)
    check('the chat saved before the swap is still there', st == 200 and chat_id in body, (st, body[:200]))
    check('pending.txt was consumed', not os.path.exists(os.path.join(data, 'core', 'pending.txt')))
    check('active.txt names core B', open(os.path.join(data, 'core', 'active.txt')).read().strip() == 'aether-core-B.dll')
    check('run.json still has the same pid and url', jread(os.path.join(data, 'run.json')) == {'url': s0['url'], 'pid': pid0})

    # ---- a junk file is refused; nothing changes
    stage(__file__, 'bad.dll', data); request_swap(data, 'bad.dll')
    s2 = wait(lambda: (lambda s: s if s.get('swapError') else None)(jread(os.path.join(data, 'host-state.json'))), 30, 'bad refused')
    check('a junk core file is refused with a reason', s2 is not None and 'not' in s2['swapError'].lower() or (s2 and 'could not be loaded' in s2['swapError']), s2)
    h2, _, alive2 = run_probe()
    st, body = api(s2 or s1, '/api/state', token)
    check('after the refusal: same window, core B still serving', h2 == h0 and alive2 and st == 200 and json.loads(body).get('core') == 'core-B', (h2, st))
    check('after the refusal: no swap was counted', (s2 or {}).get('swaps') == 1)

    # ---- a core that loads but refuses to start: rolled back
    stage(args.coreF, 'aether-core-F.dll', data); request_swap(data, 'aether-core-F.dll')
    s3 = wait(lambda: (lambda s: s if 'refuse' in s.get('swapError', '') else None)(jread(os.path.join(data, 'host-state.json'))), 60, 'F refused')
    check('a core that will not start is reported', s3 is not None, jread(os.path.join(data, 'host-state.json')))
    h3, _, alive3 = run_probe()
    st, body = api(s1, '/api/state', token)
    check('rolled back: same window, same address, same token, core B again', h3 == h0 and alive3 and st == 200 and json.loads(body).get('core') == 'core-B' and (s3 or {}).get('url') == s0['url'], (h3, st, body[:120]))
    check('rolled back: swap count unchanged', (s3 or {}).get('swaps') == 1)

    # ---- the page's own swap button: POST /api/core/swap
    st, _ = api(s1, '/api/core/swap', token, 'POST', {'file': '../evil.dll'})
    check('/api/core/swap refuses a path', st == 400, st)
    st, _ = api(s1, '/api/core/swap', token, 'POST', {'file': 'missing.dll'})
    check('/api/core/swap refuses a file that is not there', st == 400, st)
    st, _ = api(s1, '/api/core/swap', '', 'POST', {'file': 'aether-core-A2.dll'})
    check('/api/core/swap needs the token', st in (401, 403), st)
    stage(args.coreA, 'aether-core-A2.dll', data)
    st, _ = api(s1, '/api/core/swap', token, 'POST', {'file': 'aether-core-A2.dll'})
    check('/api/core/swap accepts a staged core', st == 202, st)
    s4 = wait(lambda: (lambda s: s if s.get('swaps') == 2 else None)(jread(os.path.join(data, 'host-state.json'))), 60, 'swap 2')
    h4, pid4, alive4 = run_probe()
    st, body = api(s4 or s1, '/api/state', token)
    check('swap through the API: same window and process, core A answers again', s4 is not None and h4 == h0 and pid4 == pid0 and alive4 and json.loads(body).get('core') == 'core-A', (h4, body[:100]))

    # ---- control: the old way (close and reopen) does NOT keep the window, so the check above can fail
    p.terminate(); p.wait(timeout=60)
    time.sleep(1)
    check('control: the window is gone when the process ends', run_probe()[2] is False)
    stage(args.coreB, 'aether-core-B3.dll', data); request_swap(data, 'aether-core-B3.dll')   # staged while closed
    p2, s5 = start_host()
    h5, pid5, alive5 = run_probe()
    check('control: a restart gives a different process', s5 and pid5 != pid0, (pid0, pid5))
    check('a core staged while closed is the one that starts', s5 and s5['build'] == 'core-B' and s5['swaps'] == 0, s5)
    check('the port survives a restart too (saved page choices stay)', s5 and s5['url'] == s0['url'], (s0['url'], s5 and s5['url']))
finally:
    if fake_proc: fake_proc.terminate()
    for q in procs:
        if q.poll() is None: q.terminate()
    for q in procs:
        try: q.wait(timeout=20)
        except Exception: q.kill()
    shutil.rmtree(work, ignore_errors=True)

bad = [n for n, ok in checks if not ok]
print('\n%d checks, %d passed, %d failed' % (len(checks), len(checks) - len(bad), len(bad)))
sys.exit(1 if bad else 0)
