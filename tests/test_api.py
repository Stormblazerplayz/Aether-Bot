"""Black-box tests of Aether.exe --serve, with fake_anthropic standing in for Claude.

Run from the project folder:  python -m unittest discover -s tests -t . -v
AETHER_EXE picks the exe (default build\\Release\\Aether.exe). Nothing leaves this PC.
"""
import base64
import http.client
import json
import os
import re
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest
from pathlib import Path

from tests.fake_anthropic import UTF8_TEXT, FakeAnthropic

ROOT = Path(__file__).resolve().parent.parent
EXE = Path(os.environ.get("AETHER_EXE") or ROOT / "build" / "Release" / "Aether.exe")
KEY = "sk-ant-test-0123456789abcdefghij"
LIGHTNING_ID = "0" * 31 + "1"
CLAUDE_ID = "0" * 31 + "2"
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)
fake = None
temp_root = None


def lightning_text():
    return (ROOT / "presets" / "lightning.txt").read_text(encoding="utf-8").strip()


def setUpModule():
    global fake, temp_root
    assert EXE.is_file(), "build Aether first: %s is missing" % EXE
    fake = FakeAnthropic()
    temp_root = Path(tempfile.mkdtemp(prefix="aether-api-tests-"))


def tearDownModule():
    fake.close()
    shutil.rmtree(temp_root, ignore_errors=True)


class Server:
    """One Aether.exe --serve with its own data folder."""

    def __init__(self, data=None, api_base=None):
        self.data = Path(data or tempfile.mkdtemp(dir=temp_root))
        env = dict(os.environ, AETHER_API_BASE=api_base or fake.url)
        self.proc = subprocess.Popen([str(EXE), "--serve", "--data", str(self.data)], env=env)
        run_file = self.data / "run.json"
        deadline = time.time() + 20
        while True:
            try:
                run = json.loads(run_file.read_text(encoding="utf-8"))
                if run["pid"] == self.proc.pid:
                    break
            except (OSError, ValueError, KeyError):
                pass
            assert self.proc.poll() is None, "Aether exited: %s" % self.proc.returncode
            assert time.time() < deadline, "Aether did not start"
            time.sleep(0.03)
        self.port = int(re.search(r":(\d+)/", run["url"]).group(1))
        self.page = self.request("GET", "/", token=False)
        self.token = re.search(r'name="aether-token" content="([^"]+)"', self.page[2].decode()).group(1)

    def connect(self):
        return http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)

    def request(self, method, path, body=None, headers=None, token=True, host=None):
        conn = self.connect()
        all_headers = {}
        if token and getattr(self, "token", None):
            all_headers["X-Aether-Token"] = self.token
        all_headers.update(headers or {})
        conn.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
        conn.putheader("Host", host or "127.0.0.1:%d" % self.port)
        if body is not None:
            conn.putheader("Content-Length", str(len(body)))
        for name, value in all_headers.items():
            conn.putheader(name, value)
        conn.endheaders(body)
        res = conn.getresponse()
        data = res.read()
        conn.close()
        return res.status, {k.lower(): v for k, v in res.getheaders()}, data

    def api(self, method, path, obj=None):
        body = None if obj is None else json.dumps(obj).encode("utf-8")
        status, _, data = self.request(method, path, body if method == "POST" else None)
        return status, json.loads(data.decode("utf-8"))

    def post(self, path, obj=None):
        return self.api("POST", path, {} if obj is None else obj)

    def get(self, path):
        return self.api("GET", path)

    def open_stream(self, chat_id, payload):
        conn = self.connect()
        conn.request(
            "POST",
            "/api/chats/%s/messages" % chat_id,
            body=json.dumps(payload).encode(),
            headers={"X-Aether-Token": self.token, "Content-Type": "application/json"},
        )
        return conn, conn.getresponse()

    def stream(self, chat_id, payload):
        conn, res = self.open_stream(chat_id, payload)
        raw = res.read().decode("utf-8")
        conn.close()
        if res.getheader("Content-Type", "").startswith("application/x-ndjson"):
            return res.status, [json.loads(line) for line in raw.splitlines() if line.strip()]
        return res.status, json.loads(raw)

    def ask(self, chat_id, text, **extra):
        status, events = self.stream(chat_id, dict({"text": text}, **extra))
        assert status == 200, (status, events)
        return events

    def new_chat(self, **body):
        status, chat = self.post("/api/chats", body)
        assert status == 200, chat
        return chat["id"]

    def chat(self, chat_id):
        status, chat = self.get("/api/chats/" + chat_id)
        assert status == 200, chat
        return chat

    def save_key(self, key=KEY):
        status, body = self.post("/api/key", {"key": key})
        assert status == 200, body

    def upload(self, data, name="shot.png"):
        return self.post("/api/uploads", {"name": name, "data": base64.b64encode(data).decode()})

    def close(self):
        self.proc.terminate()
        self.proc.wait(10)


def text_of(events):
    return "".join(e["text"] for e in events if e["t"] == "delta")


class ServerCase(unittest.TestCase):
    key = True

    @classmethod
    def setUpClass(cls):
        cls.app = Server()
        if cls.key:
            cls.app.save_key()

    @classmethod
    def tearDownClass(cls):
        cls.app.close()


class PageTests(ServerCase):
    key = False

    def test_page_has_token_and_security_headers(self):
        status, headers, data = self.app.page
        self.assertEqual(status, 200)
        self.assertNotIn(b"__TOKEN__", data)
        self.assertIn("script-src 'self'", headers["content-security-policy"])
        self.assertIn("frame-ancestors 'none'", headers["content-security-policy"])
        self.assertEqual(headers["x-content-type-options"], "nosniff")
        self.assertEqual(headers["cache-control"], "no-store")
        self.assertGreaterEqual(len(self.app.token), 40)

    def test_static_files(self):
        for name, kind in [("app.js", "javascript"), ("lib.js", "javascript"), ("orb.js", "javascript"), ("styles.css", "text/css")]:
            status, headers, data = self.app.request("GET", "/static/" + name, token=False)
            self.assertEqual(status, 200, name)
            self.assertIn(kind, headers["content-type"])
            self.assertEqual(data, (ROOT / "web" / name).read_bytes(), name + " matches web/")
        for bad in ["/static/index.html", "/static/..%2Fpresets%2Flightning.txt", "/static/%2e%2e/api-key.bin",
                    "/nope", "/data/settings.json"]:
            self.assertEqual(self.app.request("GET", bad)[0], 404, bad)

    def test_only_the_apps_own_addresses(self):
        for host in ["evil.example", "127.0.0.1", "127.0.0.1:1", "aether.localhost:%d" % self.app.port]:
            self.assertEqual(self.app.request("GET", "/", host=host)[0], 403, host)
            self.assertEqual(self.app.request("GET", "/api/state", host=host)[0], 403, host)
        self.assertEqual(self.app.request("GET", "/api/state", host="localhost:%d" % self.app.port)[0], 200)

    def test_cross_site_requests_refused(self):
        status, _, _ = self.app.request("GET", "/api/state", headers={"Origin": "https://evil.example"})
        self.assertEqual(status, 403)
        own = "http://127.0.0.1:%d" % self.app.port
        self.assertEqual(self.app.request("GET", "/api/state", headers={"Origin": own})[0], 200)

    def test_api_needs_the_token(self):
        self.assertEqual(self.app.request("GET", "/api/state", token=False)[0], 403)
        status, _, _ = self.app.request("GET", "/api/state", token=False, headers={"X-Aether-Token": "wrong"})
        self.assertEqual(status, 403)
        status, _, _ = self.app.request("POST", "/api/key/clear", b"{}", token=False)
        self.assertEqual(status, 403)

    def test_bad_requests(self):
        for method in ["PUT", "DELETE", "OPTIONS"]:
            self.assertEqual(self.app.request(method, "/api/state")[0], 405, method)
        for body in [b"{nope", b"[1,2]", b'"text"', b"\xff\xfe"]:
            self.assertEqual(self.app.request("POST", "/api/chats", body)[0], 400, body)
        status, _, data = self.app.request("POST", "/api/chats", b"x" * (13 * 1024 * 1024))
        self.assertEqual(status, 413, data)
        status, _, _ = self.app.request("POST", "/api/chats", headers={"Transfer-Encoding": "chunked"})
        self.assertEqual(status, 411)
        self.assertEqual(self.app.request("GET", "/%zz")[0], 400)

    def test_reachable_only_on_this_pc(self):
        lan = socket.gethostbyname(socket.gethostname())
        if lan.startswith("127."):
            self.skipTest("no network address to try")
        with socket.socket() as probe:
            probe.settimeout(2)
            self.assertNotEqual(probe.connect_ex((lan, self.app.port)), 0)


class KeyTests(ServerCase):
    key = False

    def test_key_life_cycle(self):
        app = self.app
        status, state = app.get("/api/state")
        self.assertFalse(state["hasKey"])
        self.assertIsNone(state["keyError"])
        self.assertEqual(app.post("/api/key/test")[0], 412)
        chat = app.new_chat()
        status, body = app.stream(chat, {"text": "hi"})
        self.assertEqual((status, body["code"]), (412, "no_key"))
        self.assertEqual(app.chat(chat)["messages"], [])

        for bad in ["", "nope", "sk-ant-short", "sk-ant-has space-0123456789", "sk-ant-é0123456789012345",
                    "sk-ant-" + "x" * 400, 12345]:
            status, body = app.post("/api/key", {"key": bad})
            self.assertEqual((status, body["code"]), (400, "bad_key"), bad)

        status, body = app.post("/api/key", {"key": "  " + KEY + "  \n"})
        self.assertEqual((status, body), (200, {"hasKey": True}))
        stored = (app.data / "api-key.bin").read_bytes()
        self.assertNotIn(b"sk-ant", stored)
        self.assertNotIn(KEY.encode()[7:], stored)
        _, headers, data = app.request("GET", "/api/state")
        self.assertNotIn(KEY.encode(), data)
        self.assertTrue(json.loads(data)["hasKey"])

        before = len(fake.calls)
        status, body = app.post("/api/key/test", {"model": "claude-opus-5-5"})
        self.assertEqual((status, body), (200, {"ok": True, "model": "claude-opus-5-5"}))
        ping = fake.calls[before]
        self.assertEqual((ping["keyLen"], ping["stream"], ping["version"]), (len(KEY), False, "2023-06-01"))

        # The saved key survives a restart.
        again = Server(data=app.data)
        try:
            self.assertTrue(again.get("/api/state")[1]["hasKey"])
            self.assertEqual(again.post("/api/key/test")[0], 200)
        finally:
            again.close()

        app.post("/api/key", {"key": "sk-ant-test-reject-0000000000"})
        status, body = app.post("/api/key/test")
        self.assertEqual((status, body["code"]), (502, "auth"))
        self.assertIn("rejected", body["error"])

        self.assertEqual(app.post("/api/key/clear")[1], {"hasKey": False})
        self.assertFalse((app.data / "api-key.bin").exists())
        self.assertFalse(app.get("/api/state")[1]["hasKey"])

    def test_unreadable_key_file(self):
        data = Path(tempfile.mkdtemp(dir=temp_root))
        (data / "api-key.bin").write_bytes(b"not encrypted by this PC")
        app = Server(data=data)
        try:
            state = app.get("/api/state")[1]
            self.assertFalse(state["hasKey"])
            self.assertIn("Save it again", state["keyError"])
            status, body = app.stream(app.new_chat(), {"text": "hi"})
            self.assertEqual((status, body["code"]), (500, "key_unreadable"))
        finally:
            app.close()


class ChatTests(ServerCase):
    def test_voice_session_is_its_own_chat_with_web_search_only(self):
        app = self.app
        app.save_key()
        main = app.new_chat()
        status, first = app.post("/api/chats/%s/voice" % main)
        self.assertEqual(status, 200, first)
        self.assertTrue(first["created"])
        voice_id = first["id"]
        self.assertNotEqual(voice_id, main)
        # The same chat gets the same voice session for every call.
        status, again = app.post("/api/chats/%s/voice" % main)
        self.assertEqual((status, again["id"], again["created"]), (200, voice_id, False))
        other = app.new_chat()
        self.assertNotEqual(app.post("/api/chats/%s/voice" % other)[1]["id"], voice_id)
        # It is kept out of the chat list and is tied to its chat.
        listed = [c["id"] for c in app.get("/api/chats")[1]["chats"]]
        self.assertNotIn(voice_id, listed)
        voice = app.chat(voice_id)
        self.assertEqual((voice["voiceFor"], voice["toolsOnly"]), (main, ["web_search"]))
        self.assertEqual(app.chat(main)["voiceChatId"], voice_id)
        # A voice session has no voice session of its own, and an unknown chat has none.
        self.assertEqual(app.post("/api/chats/%s/voice" % voice_id)[0], 400)
        self.assertEqual(app.post("/api/chats/%s/voice" % ("f" * 32))[0], 404)

        before = len(fake.calls)
        app.ask(voice_id, "what is the weather like")
        call = fake.calls[before]
        self.assertEqual(call["tools"], ["web_search"])
        self.assertIn("[[main]]", call["system"])
        self.assertIn("voice call", call["system"])
        self.assertNotIn("aetherToolsOnly", json.dumps(call))
        # The main chat keeps every tool that is switched on.
        before = len(fake.calls)
        app.ask(main, "hello main")
        self.assertGreater(len(fake.calls[before]["tools"]), 3)
        self.assertNotIn("voice call", fake.calls[before]["system"] or "")
        # The voice session always runs on Haiku 5.5, whatever model the chat uses.
        self.assertEqual(app.post("/api/chats/%s/update" % main, {"model": "claude-sonnet-5-5"})[0], 200)
        app.post("/api/chats/%s/voice" % main)
        self.assertEqual(app.chat(voice_id)["model"], "claude-haiku-5-5")  # with an API key and the key's model
        self.assertEqual(app.post("/api/chats/%s/update" % main, {"model": "claude-plan:claude-opus-5-5"})[0], 200)
        app.post("/api/chats/%s/voice" % main)
        self.assertEqual(app.chat(voice_id)["model"], "claude-plan:claude-haiku-5-5")  # on the Claude plan, Haiku on the plan
        # Deleting the chat takes its voice session with it.
        self.assertEqual(app.post("/api/chats/%s/delete" % main)[0], 200)
        self.assertEqual(app.get("/api/chats/" + voice_id)[0], 404)

    def test_own_system_prompt_is_saved_and_sent_with_every_reply(self):
        app = self.app
        app.save_key()
        status, data = app.get("/api/settings")
        self.assertEqual(status, 200)
        self.assertEqual(data["systemPrompt"], "")
        status, _ = app.post("/api/settings", {"systemPrompt": "  Answer like a pirate.\r\nNever use lists.  "})
        self.assertEqual(status, 200)
        self.assertEqual(app.get("/api/settings")[1]["systemPrompt"], "Answer like a pirate.\nNever use lists.")
        chat = app.new_chat()
        before = len(fake.calls)
        self.assertEqual(app.ask(chat, "hello")[-1]["t"], "done")
        self.assertIn("Answer like a pirate.\nNever use lists.", fake.calls[before]["system"].replace("\r\n", "\n"))
        # it sits beside the About you lines, not instead of them
        self.assertEqual(app.post("/api/settings", {"profile": {"name": "Sam", "use": "", "style": ""}})[0], 200)
        before = len(fake.calls)
        self.assertEqual(app.ask(chat, "again")[-1]["t"], "done")
        system = fake.calls[before]["system"]
        self.assertIn("pirate", system)
        self.assertIn("Sam", system)
        # too long, or not text: refused and the saved one stays
        self.assertEqual(app.post("/api/settings", {"systemPrompt": "x" * 20001})[0], 400)
        self.assertEqual(app.post("/api/settings", {"systemPrompt": 5})[0], 400)
        self.assertEqual(app.get("/api/settings")[1]["systemPrompt"], "Answer like a pirate.\nNever use lists.")
        # empty goes back to nothing
        self.assertEqual(app.post("/api/settings", {"systemPrompt": ""})[0], 200)
        before = len(fake.calls)
        self.assertEqual(app.ask(chat, "third")[-1]["t"], "done")
        self.assertNotIn("pirate", fake.calls[before]["system"] or "")

    def test_live_hello_comes_from_the_model(self):
        app = self.app
        app.save_key()
        status, _ = app.post("/api/settings", {"profile": {"name": "Sam", "use": "coding", "style": "casual"}})
        self.assertEqual(status, 200)
        chat_id = app.new_chat()
        status, chat = app.post("/api/chats/%s/hello" % chat_id, {"live": True})
        self.assertEqual(status, 200, chat)
        msgs = chat["messages"]
        self.assertEqual([m["role"] for m in msgs], ["user", "assistant"])
        self.assertTrue(msgs[0].get("hidden"))
        self.assertIn("Sam", msgs[0]["text"])
        # The fake model echoes what it was sent, so this text can only have come from the model call.
        self.assertTrue(msgs[1]["text"].startswith("You said: "), msgs[1]["text"])
        self.assertIn("coding", msgs[0]["text"])  # the hidden request carries the onboarding answers
        self.assertNotIn("You told me what you want help with", msgs[1]["text"])
        self.assertTrue(chat.get("helloed"))
        # A second hello is refused: the chat already has messages.
        self.assertEqual(app.post("/api/chats/%s/hello" % chat_id, {"live": True})[0], 409)

    def test_model_can_react_to_a_message(self):
        app = self.app
        app.save_key()
        chat_id = app.new_chat()
        events = app.ask(chat_id, "I won! [react]")
        done = [e for e in events if e.get("t") == "done"][0]
        self.assertEqual(done.get("reaction"), "laugh")
        self.assertFalse(done.get("silent"))
        chat = app.chat(chat_id)
        user, reply = chat["messages"][-2], chat["messages"][-1]
        self.assertEqual(user.get("reaction"), "laugh")
        self.assertEqual(reply["text"], "Congrats on that!")  # the directive is not part of the text
        # The model also saw that rule in its instructions.
        self.assertIn("[[no_reply]]", fake.calls[-1]["system"])

    def test_model_can_choose_not_to_reply(self):
        app = self.app
        app.save_key()
        chat_id = app.new_chat()
        events = app.ask(chat_id, "ok thanks [quiet]")
        done = [e for e in events if e.get("t") == "done"][0]
        self.assertTrue(done.get("silent"))
        self.assertEqual(done.get("reaction"), "thumbsup")
        chat = app.chat(chat_id)
        self.assertEqual([m["role"] for m in chat["messages"]], ["user"])  # no empty bubble was saved
        self.assertEqual(chat["messages"][0].get("reaction"), "thumbsup")
        # The next message still works: nothing is left half-done.
        events = app.ask(chat_id, "Hello again")
        self.assertTrue(any(e.get("t") == "done" and not e.get("silent") for e in events))

    def test_call_notes_are_saved_and_read_by_the_model(self):
        app = self.app
        app.save_key()
        chat_id = app.new_chat()
        status, note = app.post("/api/chats/%s/note" % chat_id, {"text": "Voice call started"})
        self.assertEqual(status, 200, note)
        self.assertTrue(note["note"])
        self.assertEqual(app.post("/api/chats/%s/note" % chat_id, {"text": "   "})[0], 400)
        self.assertEqual(app.post("/api/chats/%s/note" % chat_id, {"text": "x" * 201})[0], 400)
        self.assertEqual(app.post("/api/chats/%s/note" % ("f" * 32), {"text": "hi"})[0], 404)
        app.ask(chat_id, "Did we just talk?")
        chat = app.chat(chat_id)
        self.assertEqual([m.get("note", False) for m in chat["messages"]], [True, False, False])
        sent = json.dumps(fake.calls[-1])
        self.assertIn("Voice call started", sent)  # the model was told the call happened

    def test_live_hello_falls_back_to_the_template(self):
        app = self.app
        status, _ = app.post("/api/settings", {"profile": {"name": "Sam", "use": "coding", "style": ""}})
        self.assertEqual(status, 200)
        self.assertEqual(app.post("/api/key/clear")[0], 200)  # no key: no model can answer
        chat_id = app.new_chat()
        status, chat = app.post("/api/chats/%s/hello" % chat_id, {"live": True})
        self.assertEqual(status, 200, chat)
        visible = [m for m in chat["messages"] if not m.get("hidden")]
        self.assertEqual(len(visible), 1)
        self.assertEqual(visible[0]["role"], "assistant")
        self.assertTrue(visible[0]["text"].startswith("Hi Sam, I am Aether."), visible[0]["text"])
        self.assertIn("You told me what you want help with", visible[0]["text"])
        self.assertNotIn("mostly use me for", visible[0]["text"])
        self.assertEqual(len(chat["messages"]), 2)

    def test_create_list_update_delete(self):
        app = self.app
        status, chat = app.post("/api/chats")
        self.assertEqual(status, 200)
        self.assertEqual((chat["title"], chat["model"], chat["botId"], chat["messages"]),
                         ("New chat", "claude-haiku-5-5", LIGHTNING_ID, []))
        second = app.new_chat(model="claude-sonnet-5-5", botId=CLAUDE_ID)
        rows = app.get("/api/chats")[1]["chats"]
        self.assertEqual((rows[0]["id"], rows[0]["botId"], rows[0]["count"]), (second, CLAUDE_ID, 0))

        for bad in [{"model": "gpt-9"}, {"botId": "f" * 32}, {"model": None}, {"botId": 3}]:
            self.assertEqual(app.post("/api/chats", bad)[0], 400, bad)

        def update(**patch):
            return app.post("/api/chats/%s/update" % second, patch)

        self.assertEqual(update(title="  My \n  chat\t name ")[1]["title"], "My chat name")
        self.assertEqual(len(update(title="\u00e9" * 300)[1]["title"]), 120)
        self.assertEqual(update(title="   ")[1]["title"], "New chat")
        self.assertEqual(update(model="claude-fable-5-2")[1]["model"], "claude-fable-5-2")
        for bad in [{"title": 5}, {"model": "x"}]:
            self.assertEqual(update(**bad)[0], 400, bad)

        self.assertEqual(app.post("/api/chats/%s/delete" % second)[1], {"ok": True})
        self.assertEqual(app.get("/api/chats/" + second)[0], 404)
        self.assertEqual(app.post("/api/chats/%s/delete" % second)[0], 404)
        self.assertEqual(app.get("/api/chats/" + "0" * 32)[0], 404)
        self.assertEqual(app.get("/api/chats/..%5Csettings")[0], 404)
        self.assertEqual(app.post("/api/chats/%s/explode" % chat["id"])[0], 404)

    def test_status_file_refreshes_on_its_own_timer(self):
        # No page polls /api/state here: the timer thread alone must write status.json and keep refreshing it.
        path = self.app.data / "status.json"
        deadline = time.time() + 10
        while not path.exists() and time.time() < deadline:
            time.sleep(0.2)
        self.assertTrue(path.exists(), "status.json was never written")
        first = json.loads(path.read_text(encoding="utf-8"))["updated"]
        time.sleep(6.5)
        second = json.loads(path.read_text(encoding="utf-8"))["updated"]
        self.assertGreater(second, first, "status.json did not refresh without a page")

    def test_agent_threads_and_permissions(self):
        app = self.app
        status, board = app.get("/api/agent")
        self.assertEqual(status, 200)
        self.assertEqual(board["threads"], [])
        app.post("/api/agent/running", {"on": False})  # this test is about the board, not the steps
        self.assertEqual(board["permissions"]["delete"], "ask")
        self.assertEqual(board["needsYou"], 0)
        # Bad input is refused.
        self.assertEqual(app.post("/api/agent/threads", {"goal": "", "model": "claude-haiku-5-5"})[0], 400)
        self.assertEqual(app.post("/api/agent/threads", {"goal": "x", "model": "gpt-9"})[0], 400)
        self.assertEqual(app.post("/api/agent/nonsense", {})[0], 404)
        # Create, switch the model, message silently.
        status, board = app.post("/api/agent/threads", {"goal": "Watch my notes", "model": "claude-haiku-5-5"})
        self.assertEqual(status, 200)
        tid = board["result"]
        self.assertEqual(board["threads"][0]["title"], "Watch my notes")
        status, board = app.post("/api/agent/model", {"id": tid, "model": "claude-sonnet-5-5"})
        self.assertEqual(board["threads"][0]["model"], "claude-sonnet-5-5")
        status, board = app.post("/api/agent/message", {"id": tid, "text": "check Friday"})
        self.assertEqual(board["threads"][0]["inbox"][0]["text"], "check Friday")
        self.assertEqual(board["needsYou"], 0)  # a silent message never asks for the person
        # A new thread is due at once.
        deadline = time.time() + 12
        while time.time() < deadline:
            board = app.get("/api/agent")[1]
            if board["due"] == [tid]:
                break
            time.sleep(0.3)
        self.assertEqual(board["due"], [tid])
        # Delete asks first; the thread is still there; approving archives it.
        status, board = app.post("/api/agent/delete", {"id": tid})
        self.assertTrue(board["asked"])
        self.assertEqual(len(board["threads"]), 1)
        self.assertEqual(board["needsYou"], 1)
        pid = board["result"]
        archived_before = len(app.get("/api/agent")[1]["archived"])
        status, board = app.post("/api/agent/resolve", {"id": pid, "approve": True})
        self.assertEqual(board["threads"], [])
        self.assertEqual(len(board["archived"]), archived_before + 1)
        self.assertEqual(board["needsYou"], 0)
        # The board is saved on disk and survives the page.
        saved = json.loads((app.data / "agent.json").read_text(encoding="utf-8"))
        self.assertEqual(len(saved["archived"]), archived_before + 1)

    def test_agent_steps_run_only_when_switched_on(self):
        app = self.app
        self.assertEqual(app.post("/api/key", {"key": KEY})[0], 200)
        self.assertTrue(app.get("/api/agent")[1]["running"])  # on by default
        self.assertFalse(app.post("/api/agent/running", {"on": False})[1]["running"])
        board = app.post("/api/agent/threads", {"goal": "Write one line about tea", "model": "claude-haiku-5-5"})[1]
        tid = board["result"]
        self.assertFalse(board["running"])
        time.sleep(7)  # a tick or more: nothing may run while steps are off
        thread = [t for t in app.get("/api/agent")[1]["threads"] if t["id"] == tid][0]
        self.assertEqual(thread["steps"], 0)
        calls = len(fake.calls)
        self.assertTrue(app.post("/api/agent/running", {"on": True})[1]["running"])
        deadline = time.time() + 20
        thread = None
        while time.time() < deadline:
            thread = [t for t in app.get("/api/agent")[1]["threads"] if t["id"] == tid][0]
            if thread["steps"] >= 1:
                break
            time.sleep(0.4)
        app.post("/api/agent/running", {"on": False})
        self.assertGreaterEqual(thread["steps"], 1, thread)
        self.assertTrue(thread["notes"][0].startswith("You said:"), thread["notes"])
        self.assertTrue(thread["chatId"])
        self.assertEqual(thread["errors"], 0)
        self.assertGreater(len(fake.calls), calls)
        self.assertIn("Write one line about tea", json.dumps(fake.calls[calls]))
        # The step ran in its own chat, not the main one.
        chat = app.chat(thread["chatId"])
        self.assertEqual(chat["messages"][-1]["role"], "assistant")
        # Switching steps off again stops new ones.
        steps = thread["steps"]
        time.sleep(7)
        again = [t for t in app.get("/api/agent")[1]["threads"] if t["id"] == tid][0]
        self.assertEqual(again["steps"], steps)
        # Leave the board empty for the next test (approve the delete request once; the rule itself is unchanged).
        pid = app.post("/api/agent/delete", {"id": tid})[1]["result"]
        self.assertEqual(app.post("/api/agent/resolve", {"id": pid, "approve": True})[1]["threads"], [])

    def test_state_lists_models_and_bots(self):
        state = self.app.get("/api/state")[1]
        self.assertEqual([m["id"] for m in state["models"]],
                         ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2"])
        self.assertEqual([(b["id"], b["name"], b["builtin"]) for b in state["bots"][:2]],
                         [(LIGHTNING_ID, "Aether", "lightning"), (CLAUDE_ID, "Claude", "claude")])
        self.assertIsNone(state["bots"][0]["instructions"])
        self.assertEqual(state["bots"][0]["defaultInstructions"], lightning_text())
        self.assertEqual(state["bots"][1]["defaultInstructions"], "")
        self.assertIn("rose", state["colors"])
        self.assertEqual(state["version"], "1.0.0")

    def test_uploads(self):
        app = self.app
        status, up = app.upload(PNG, "My‮ shot\n.png")
        self.assertEqual(status, 200)
        self.assertEqual((up["mediaType"], up["name"]), ("image/png", "My shot.png"))
        status, headers, data = app.request("GET", "/api/uploads/" + up["id"])
        self.assertEqual((status, headers["content-type"], data), (200, "image/png", PNG))
        for data, kind in [(b"\xff\xd8\xff\xe0aaaa", "image/jpeg"), (b"GIF89a....", "image/gif"),
                           (b"RIFF\x00\x00\x00\x00WEBPVP8 ", "image/webp")]:
            self.assertEqual(app.upload(data)[1]["mediaType"], kind)
        self.assertEqual(app.upload(b"hello text file")[0], 415)
        self.assertEqual(app.upload(PNG + b"\x00" * (5 * 1024 * 1024))[0], 413)
        self.assertEqual(app.post("/api/uploads", {"data": "***"})[0], 400)
        self.assertEqual(app.post("/api/uploads", {"name": "x"})[0], 400)
        self.assertEqual(app.request("GET", "/api/uploads/" + "f" * 32)[0], 404)
        self.assertEqual(app.request("GET", "/api/uploads/..%2Fsettings.json")[0], 404)


class BotTests(ServerCase):
    def make_bot(self, **fields):
        status, bot = self.app.post("/api/bots", fields)
        self.assertEqual(status, 200, bot)
        return bot

    def system_sent(self, chat, text="hello"):
        before = len(fake.calls)
        self.assertEqual(self.app.ask(chat, text)[-1]["t"], "done")
        system = fake.calls[before]["system"]
        return None if system is None else system.replace("\r\n", "\n")

    def roster(self):
        return {b["id"]: b for b in self.app.get("/api/state")[1]["bots"]}

    def test_create_and_validate(self):
        bot = self.make_bot(name="  Pixel\n  bot ", color="rose", model="claude-sonnet-5-5",
                            instructions="Be a pixel.\r\nAlways.")
        self.assertEqual((bot["name"], bot["color"], bot["model"], bot["builtin"]),
                         ("Pixel bot", "rose", "claude-sonnet-5-5", ""))
        self.assertEqual(bot["instructions"], "Be a pixel.\nAlways.")
        plain = self.make_bot(name="Plainer")
        self.assertEqual((plain["model"], plain["instructions"]), ("claude-haiku-5-5", ""))
        self.assertIn(plain["color"], self.app.get("/api/state")[1]["colors"])
        self.assertEqual(self.roster()[bot["id"]]["name"], "Pixel bot")
        for bad in [{}, {"name": "  "}, {"name": 5}, {"name": "x", "color": "pink"}, {"name": "x", "model": "gpt"},
                    {"name": "x", "instructions": "y" * 20001}, {"name": "x", "instructions": 7}]:
            status, body = self.app.post("/api/bots", bad)
            self.assertEqual((status, body["code"]), (400, "bad_request"), str(bad)[:60])
            self.assertEqual(self.app.post("/api/bots/%s/update" % bot["id"], bad or {"name": None})[0], 400)
        self.assertEqual(self.roster()[bot["id"]]["name"], "Pixel bot")

    def test_instructions_follow_the_bot(self):
        bot = self.make_bot(name="Pirate", model="claude-opus-5-5", instructions="  Talk like a pirate.  ")
        chat = self.app.new_chat(botId=bot["id"])
        self.assertEqual(self.app.chat(chat)["model"], "claude-opus-5-5")
        self.assertEqual(self.system_sent(chat), "Talk like a pirate.")
        # An edit reaches the bot's older chats.
        self.app.post("/api/bots/%s/update" % bot["id"], {"instructions": "Talk like a robot."})
        self.assertEqual(self.system_sent(chat, "again"), "Talk like a robot.")
        self.app.post("/api/bots/%s/update" % bot["id"], {"instructions": None})
        self.assertIsNone(self.system_sent(chat, "and again"))

        lightning = self.app.new_chat()
        self.addCleanup(self.app.post, "/api/bots/%s/update" % LIGHTNING_ID, {"instructions": None})
        self.app.post("/api/bots/%s/update" % LIGHTNING_ID, {"instructions": "My own Lightning."})
        self.assertEqual(self.system_sent(lightning), "My own Lightning.")
        status, restored = self.app.post("/api/bots/%s/update" % LIGHTNING_ID, {"instructions": None})
        self.assertIsNone(restored["instructions"])
        self.assertEqual(self.system_sent(lightning, "back"), lightning_text())

    def test_delete_takes_its_chats(self):
        app = self.app
        bot = self.make_bot(name="Temporary")
        up = app.upload(PNG)[1]
        first = app.new_chat(botId=bot["id"])
        app.ask(first, "keep?", attachments=[{"id": up["id"], "name": "x.png"}])
        second = app.new_chat(botId=bot["id"])
        keep = app.new_chat()
        status, body = app.post("/api/bots/%s/delete" % bot["id"])
        self.assertEqual((status, body), (200, {"ok": True, "deletedChats": 2}))
        self.assertNotIn(bot["id"], self.roster())
        for chat in (first, second):
            self.assertEqual(app.get("/api/chats/" + chat)[0], 404)
        self.assertEqual(app.request("GET", "/api/uploads/" + up["id"])[0], 404)
        self.assertEqual(app.get("/api/chats/" + keep)[0], 200)
        self.assertEqual(app.post("/api/bots/%s/delete" % bot["id"])[0], 404)
        self.assertEqual(app.post("/api/bots/%s/update" % bot["id"], {"name": "x"})[0], 404)
        status, body = app.post("/api/bots/%s/delete" % LIGHTNING_ID)
        self.assertEqual((status, body["code"]), (400, "bad_request"))
        self.assertIn(LIGHTNING_ID, self.roster())
        self.assertEqual(app.post("/api/bots/%s/explode" % LIGHTNING_ID)[0], 404)

    def test_delete_while_it_is_answering(self):
        app = self.app
        bot = self.make_bot(name="Busy")
        chat = app.new_chat(botId=bot["id"])
        conn, res = app.open_stream(chat, {"text": "[long] bye"})
        res.readline()
        self.assertEqual(app.post("/api/bots/%s/delete" % bot["id"])[0], 200)
        started = time.time()
        res.read()
        conn.close()
        self.assertLess(time.time() - started, 2.0)
        self.assertEqual(app.get("/api/chats/" + chat)[0], 404)

    def test_bots_survive_a_restart(self):
        bot = self.make_bot(name="Lasting", color="violet")
        again = Server(data=self.app.data)
        try:
            names = [b["name"] for b in again.get("/api/state")[1]["bots"]]
            self.assertEqual(names[:2], ["Aether", "Claude"])
            self.assertIn("Lasting", names)
        finally:
            again.close()


class ReplyTests(ServerCase):
    def test_a_reply_streams_and_is_saved(self):
        app = self.app
        chat = app.new_chat()
        before = len(fake.calls)
        events = app.ask(chat, "  ## Hello there  ")
        self.assertEqual(events[0]["t"], "start")
        self.assertEqual(events[0]["model"], "claude-haiku-5-5")
        self.assertEqual(events[-1]["t"], "done")
        self.assertEqual(events[-1]["usage"], {"input": 42, "output": 6, "stopReason": "end_turn"})
        self.assertEqual(text_of(events), "You said: ## Hello there.")
        saved = app.chat(chat)
        self.assertEqual(saved["title"], "Hello there")
        user, reply = saved["messages"]
        self.assertEqual((user["role"], user["text"]), ("user", "## Hello there"))
        self.assertEqual((reply["role"], reply["text"]), ("assistant", "You said: ## Hello there."))
        self.assertEqual(reply["id"], events[0]["assistantId"])
        self.assertEqual(reply["usage"]["output"], 6)

        call = fake.calls[before]
        self.assertEqual(call["system"].replace("\r\n", "\n"), lightning_text())
        self.assertEqual((call["maxTokens"], call["stream"], call["version"]), (16000, True, "2023-06-01"))
        self.assertEqual(call["contentType"], "application/json")
        self.assertEqual(call["keyLen"], len(KEY))

    def test_the_bot_chooses_the_system_prompt(self):
        app = self.app
        chat = app.new_chat(botId=CLAUDE_ID)
        before = len(fake.calls)
        app.ask(chat, "no instructions")
        self.assertIsNone(fake.calls[before]["system"])
        chat = app.new_chat(botId=CLAUDE_ID, model="claude-sonnet-5-5")
        before = len(fake.calls)
        app.ask(chat, "which model")
        self.assertEqual(fake.calls[before]["model"], "claude-sonnet-5-5")

    def test_history_goes_back_to_claude(self):
        app = self.app
        chat = app.new_chat()
        app.ask(chat, "first question")
        before = len(fake.calls)
        app.ask(chat, "second question")
        call = fake.calls[before]
        self.assertEqual(call["roles"], ["user", "assistant", "user"])
        self.assertIn("You said: first question.", call["textsAll"])

    def test_attachments(self):
        app = self.app
        chat = app.new_chat()
        up = app.upload(PNG)[1]
        before = len(fake.calls)
        events = app.ask(chat, "", attachments=[{"id": up["id"], "name": "shot.png"}])
        self.assertEqual(events[-1]["t"], "done")
        call = fake.calls[before]
        self.assertEqual((call["images"], call["imageTypes"]), (1, ["image/png"]))
        saved = app.chat(chat)
        self.assertEqual(saved["title"], "Image: shot.png")
        self.assertEqual(saved["messages"][0]["attachments"],
                         [{"id": up["id"], "name": "shot.png", "mediaType": "image/png"}])
        # Only the last four user messages send their images again.
        for i in range(4):
            app.ask(chat, "more %d" % i)
        self.assertEqual(fake.calls[-1]["imagesAll"], 0)
        self.assertIn("[image from an earlier message left out: shot.png]", fake.calls[-1]["textsAll"])
        app.post("/api/chats/%s/delete" % chat)
        self.assertEqual(app.request("GET", "/api/uploads/" + up["id"])[0], 404)

    def test_pins_on_an_image_are_kept_clamped_and_capped(self):
        app = self.app
        chat = app.new_chat()
        up = app.upload(PNG)[1]
        pins = [{"x": 84.04, "y": 56}, {"x": -5, "y": 250, "note": "  far corner  "}, {"x": "no", "y": 1}]
        pins += [{"x": 1, "y": 1, "note": "n" * 400}] * 12
        events = app.ask(chat, "📍 Pin 1", attachments=[{"id": up["id"], "name": "shot.png", "pins": pins}])
        self.assertEqual(events[-1]["t"], "done")
        kept = app.chat(chat)["messages"][0]["attachments"][0]["pins"]
        self.assertEqual(len(kept), 10)  # the bad one is dropped, the rest capped at ten
        self.assertEqual(kept[0], {"x": 84.0, "y": 56.0, "note": ""})
        self.assertEqual(kept[1], {"x": 0.0, "y": 100.0, "note": "far corner"})
        self.assertEqual(len(kept[2]["note"]), 300)

    def test_a_refused_image_does_not_stick_to_the_chat(self):
        app = self.app
        chat = app.new_chat()
        up = app.upload(PNG)[1]
        events = app.ask(chat, "[error-bad] look", attachments=[{"id": up["id"], "name": "shot.png"}])
        self.assertEqual((events[-1]["t"], events[-1]["kind"]), ("error", "bad_request"))
        self.assertEqual(app.ask(chat, "never mind")[-1]["t"], "done")
        call = fake.calls[-1]
        self.assertEqual(call["imagesAll"], 0)
        self.assertIn("[error-bad] look", call["textsAll"])
        self.assertIn("[image left out because Claude refused that message: shot.png]", call["textsAll"])

    def test_message_rules(self):
        app = self.app
        chat = app.new_chat()
        for payload, status, code in [
            ({"text": "   "}, 400, "bad_request"),
            ({"text": 5}, 400, "bad_request"),
            ({"text": "x" * 60001}, 413, "too_large"),
            ({"text": "a", "attachments": [{"id": "0" * 32}] * 25}, 400, "bad_request"),
            ({"text": "a", "attachments": "nope"}, 400, "bad_request"),
            ({"text": "a", "attachments": [{"id": "0" * 32}]}, 400, "bad_attachment"),
            ({"regenerate": True}, 400, "bad_request"),
        ]:
            got, body = app.stream(chat, payload)
            self.assertEqual((got, body["code"]), (status, code), str(payload)[:60])
        self.assertEqual(app.chat(chat)["messages"], [])
        self.assertEqual(app.stream("0" * 32, {"text": "hi"})[0], 404)

    def test_one_reply_at_a_time_then_free(self):
        app = self.app
        chat = app.new_chat()
        fake.rearm()
        conn, res = app.open_stream(chat, {"text": "[hold] busy"})
        self.assertEqual(json.loads(res.readline())["t"], "start")
        status, body = app.stream(chat, {"text": "second"})
        self.assertEqual((status, body["code"]), (409, "busy"))
        fake.release()
        events = [json.loads(line) for line in res.read().splitlines() if line]
        conn.close()
        self.assertEqual(events[-1]["t"], "done")
        self.assertEqual(app.ask(chat, "after")[-1]["t"], "done")
        self.assertEqual(len(app.chat(chat)["messages"]), 4)

    def test_stop_keeps_what_was_written(self):
        app = self.app
        chat = app.new_chat()
        self.assertEqual(app.post("/api/chats/%s/stop" % chat)[1], {"ok": False})
        conn, res = app.open_stream(chat, {"text": "[long] count"})
        for _ in range(4):
            res.readline()
        self.assertEqual(app.post("/api/chats/%s/stop" % chat)[1], {"ok": True})
        rest = [json.loads(line) for line in res.read().splitlines() if line]
        conn.close()
        self.assertEqual(rest[-1]["t"], "stopped")
        reply = app.chat(chat)["messages"][-1]
        self.assertTrue(reply["stopped"])
        self.assertTrue(reply["text"].startswith("Part 00"))
        self.assertLess(len(reply["text"]), 80 * 25)
        self.assertNotIn("usage", reply)
        self.assertNotIn("error", reply)

    def test_stop_works_while_claude_is_silent(self):
        app = self.app
        chat = app.new_chat()
        fake.rearm()
        conn, res = app.open_stream(chat, {"text": "[hold] silent"})
        res.readline()
        started = time.time()
        app.post("/api/chats/%s/stop" % chat)
        rest = [json.loads(line) for line in res.read().splitlines() if line]
        conn.close()
        self.assertEqual(rest[-1]["t"], "stopped")
        self.assertLess(time.time() - started, 2.0)
        fake.release()
        self.assertEqual(app.ask(chat, "next")[-1]["t"], "done")

    def test_page_closing_mid_reply_saves_it(self):
        app = self.app
        chat = app.new_chat()
        conn, res = app.open_stream(chat, {"text": "[long] leave"})
        for _ in range(3):
            res.readline()
        res.close()
        conn.close()
        deadline = time.time() + 10
        while time.time() < deadline and len(app.chat(chat)["messages"]) < 2:
            time.sleep(0.1)
        reply = app.chat(chat)["messages"][-1]
        self.assertTrue(reply["stopped"])
        self.assertTrue(reply["text"].startswith("Part 00"))
        self.assertEqual(app.ask(chat, "back")[-1]["t"], "done")

    def test_delete_during_a_reply(self):
        app = self.app
        chat = app.new_chat()
        conn, res = app.open_stream(chat, {"text": "[long] delete me"})
        res.readline()
        self.assertEqual(app.post("/api/chats/%s/delete" % chat)[0], 200)
        res.read()
        conn.close()
        self.assertEqual(app.get("/api/chats/" + chat)[0], 404)
        self.assertNotIn(chat, [c["id"] for c in app.get("/api/chats")[1]["chats"]])

    def test_regenerate_replaces_the_answer(self):
        app = self.app
        chat = app.new_chat()
        first = app.ask(chat, "again please")
        before = len(fake.calls)
        second = app.ask(chat, "", regenerate=True)
        self.assertEqual(second[-1]["t"], "done")
        self.assertNotEqual(first[0]["assistantId"], second[0]["assistantId"])
        messages = app.chat(chat)["messages"]
        self.assertEqual([m["role"] for m in messages], ["user", "assistant"])
        self.assertEqual(messages[1]["id"], second[0]["assistantId"])
        self.assertEqual(fake.calls[before]["roles"], ["user"])

    def test_errors_are_explained_and_saved(self):
        app = self.app
        cases = [("auth", "auth", 1), ("forbidden", "forbidden", 1), ("model", "model", 1), ("rate", "rate", 3),
                 ("large", "too_large", 1), ("bad", "bad_request", 1), ("server", "server", 3),
                 ("overloaded", "server", 3)]
        for name, kind, attempts in cases:
            chat = app.new_chat()
            text = "[error-%s] %s" % (name, chat[:6])
            events = app.ask(chat, text)
            self.assertEqual(events[-1]["t"], "error", name)
            self.assertEqual(events[-1]["kind"], kind, name)
            self.assertNotIn(KEY, events[-1]["message"])
            reply = app.chat(chat)["messages"][-1]
            self.assertEqual((reply["errorKind"], reply["text"]), (kind, ""), name)
            self.assertEqual(len(fake.calls_with(text)), attempts, name)
        self.assertEqual(app.ask(app.new_chat(), "[error-bad] why")[-1]["message"],
                         "Claude refused the request: messages: something is wrong")

    def test_a_failed_turn_is_not_sent_back(self):
        app = self.app
        chat = app.new_chat()
        app.save_key("sk-ant-test-reject-0000000000")
        self.addCleanup(app.save_key)
        self.assertEqual(app.ask(chat, "lost the first time")[-1]["kind"], "auth")
        app.save_key()
        before = len(fake.calls)
        self.assertEqual(app.ask(chat, "try again")[-1]["t"], "done")
        call = fake.calls[before]
        self.assertEqual(call["roles"], ["user"])  # both user messages are joined, the error is left out
        self.assertIn("lost the first time", call["textsAll"])
        self.assertIn("try again", call["textsAll"])
        self.assertEqual([m["role"] for m in app.chat(chat)["messages"]], ["user", "assistant", "user", "assistant"])

    def test_retry_after_a_busy_server(self):
        app = self.app
        events = app.ask(app.new_chat(), "[flaky] please")
        self.assertEqual(events[-1]["t"], "done")
        self.assertEqual(len(fake.calls_with("[flaky] please")), 2)

    def test_failures_mid_reply_keep_the_text(self):
        app = self.app
        for marker, kind, partial in [("[midstream]", "server", "Partial before the error. "),
                                      ("[drop]", "network", "Partial before the cut. ")]:
            chat = app.new_chat()
            events = app.ask(chat, marker + " go")
            self.assertEqual((events[-1]["t"], events[-1]["kind"]), ("error", kind), marker)
            self.assertEqual(text_of(events), partial)
            reply = app.chat(chat)["messages"][-1]
            self.assertEqual((reply["text"], reply["errorKind"]), (partial, kind))

    def test_thinking_stays_hidden(self):
        events = self.app.ask(self.app.new_chat(), "[thinking] hm")
        self.assertEqual(text_of(events), "You said: [thinking] hm.")
        self.assertNotIn("SECRET", json.dumps(events))

    def test_unicode_split_across_chunks(self):
        app = self.app
        chat = app.new_chat()
        events = app.ask(chat, "[utf8] Ünïcødé \U0001F600")
        self.assertEqual(text_of(events), UTF8_TEXT)
        saved = app.chat(chat)
        self.assertEqual(saved["messages"][1]["text"], UTF8_TEXT)
        self.assertEqual(saved["messages"][0]["text"], "[utf8] Ünïcødé \U0001F600")
        self.assertEqual(saved["title"], "[utf8] Ünïcødé \U0001F600")

    def test_stop_reasons_are_kept(self):
        app = self.app
        events = app.ask(app.new_chat(), "[max-tokens] go")
        self.assertEqual(events[-1]["usage"]["stopReason"], "max_tokens")
        events = app.ask(app.new_chat(), "[refusal] go")
        self.assertEqual((events[-1]["t"], events[-1]["usage"]["stopReason"], text_of(events)), ("done", "refusal", ""))


def wait_for(check, timeout, what):
    """Polls check() until it returns something true; fails with what after timeout seconds."""
    deadline = time.time() + timeout
    while True:
        value = check()
        if value:
            return value
        if time.time() > deadline:
            raise AssertionError("timed out after %ss waiting for %s" % (timeout, what))
        time.sleep(0.1)


class ToolTests(ServerCase):
    def tool_states(self):
        status, body = self.app.get("/api/tools")
        self.assertEqual(status, 200)
        return {t["name"]: t["on"] for t in body["tools"]}

    def test_tool_switches(self):
        app = self.app
        states = self.tool_states()
        self.assertEqual(len(states), 11)
        self.assertEqual([n for n, on in states.items() if not on], [])  # everything is on by default
        status, body = app.post("/api/tools", {"on": {"run_command": False, "notes": False}})
        self.assertEqual(status, 200)
        states = self.tool_states()
        self.assertFalse(states["run_command"])
        self.assertFalse(states["notes"])
        app.post("/api/tools", {"on": {"run_command": True, "notes": True}})
        for bad in [{"on": {"teleport": True}}, {"on": {"notes": "yes"}}, {"on": []},
                    {"workFolder": "relative\\folder"}, {"workFolder": str(temp_root / "missing-folder")}, {"workFolder": 5}]:
            status, body = app.post("/api/tools", bad)
            self.assertEqual(status, 400, bad)
            self.assertIn("error", body)
        status, body = app.post("/api/tools", {"workFolder": str(temp_root)})
        self.assertEqual((status, Path(body["workFolder"])), (200, temp_root))
        app.post("/api/tools", {"workFolder": "", "on": {"run_command": False, "notes": True}})
        self.assertEqual(Path(app.get("/api/tools")[1]["workFolder"]), app.data / "work")

    def test_switches_survive_a_restart(self):
        data = Path(tempfile.mkdtemp(dir=temp_root))
        first = Server(data)
        first.post("/api/tools", {"on": {"calculator": False}})
        first.close()
        second = Server(data)
        try:
            states = {t["name"]: t["on"] for t in second.get("/api/tools")[1]["tools"]}
            self.assertFalse(states["calculator"])
            self.assertTrue(states["web_search"])
        finally:
            second.close()

    def test_memory_budget_setting(self):
        app = self.app
        self.assertEqual(app.get("/api/settings")[1]["memoryBudgetMb"], 8192)
        self.assertEqual(app.post("/api/settings", {"memoryBudgetMb": 4096})[1]["memoryBudgetMb"], 4096)
        self.assertEqual(app.get("/api/settings")[1]["memoryBudgetMb"], 4096)
        for bad in [1234, -1, "8192"]:
            self.assertEqual(app.post("/api/settings", {"memoryBudgetMb": bad})[0], 400)
        self.assertEqual(app.post("/api/settings", {"memoryBudgetMb": 8192})[0], 200)

    def test_claude_uses_a_tool(self):
        app = self.app
        app.post("/api/tools", {"on": {"run_command": False}})
        self.addCleanup(app.post, "/api/tools", {"on": {"run_command": True}})
        chat = app.new_chat()
        before = len(fake.calls)
        events = app.ask(chat, "[tool-calc] what is six times seven?")
        self.assertEqual(events[-1]["t"], "done")
        text = text_of(events)
        self.assertIn("Let me work it out.", text)
        self.assertIn('_Worked out "6 * 7"._', text)
        self.assertIn("Tool said: 42.", text)
        calls = fake.calls[before:]
        self.assertEqual(len(calls), 2)
        self.assertIn("calculator", calls[0]["tools"])
        self.assertNotIn("run_command", calls[0]["tools"])  # switched off, so never offered
        self.assertEqual(calls[1]["toolResults"], ["42"])
        self.assertIn("Tool said: 42.", app.chat(chat)["messages"][-1]["text"])

    def test_a_switched_off_tool_is_not_offered(self):
        app = self.app
        app.post("/api/tools", {"on": {"calculator": False}})
        try:
            chat = app.new_chat()
            before = len(fake.calls)
            app.ask(chat, "plain question")
            self.assertNotIn("calculator", fake.calls[before]["tools"])
            self.assertIn("web_search", fake.calls[before]["tools"])
        finally:
            app.post("/api/tools", {"on": {"calculator": True}})


class WorkTests(unittest.TestCase):
    """Work mode end to end: it starts, keeps going on its own, stops on Stop and on the timer, and resumes after
    a restart. Each test has its own Aether so a run never leaks into the next."""

    def setUp(self):
        self.app = Server()
        self.app.save_key()
        status, chat = self.app.get("/api/chat")
        self.assertEqual(status, 200, chat)
        self.chat_id = chat["id"]
        self.app.post("/api/chats/%s/update" % self.chat_id, {"model": "claude-haiku-5-5"})

    def tearDown(self):
        try:
            self.app.post("/api/work/stop")
        except OSError:
            pass
        self.app.close()

    def work(self, app=None):
        status, body = (app or self.app).get("/api/work")
        self.assertEqual(status, 200)
        return body

    def start(self, goal, **when):
        status, body = self.app.post("/api/work/start", dict({"goal": goal}, **when))
        self.assertEqual(status, 200, body)
        self.assertTrue(body["active"])
        return body

    def step_calls(self, goal_word):
        return [c for c in fake.calls if c["text"].startswith("[Work mode, step") and goal_word in c["text"]]

    def test_rules(self):
        app = self.app
        self.assertEqual(self.work()["status"], "idle")
        self.assertEqual(app.post("/api/work/start", {"goal": "  "})[0], 400)
        self.assertEqual(app.post("/api/work/start", {"goal": "x", "minutes": 99999})[0], 400)
        self.assertEqual(app.post("/api/work/start", {"goal": "x", "minutes": -1})[0], 400)
        self.assertEqual(app.post("/api/work/start", {"goal": "x" * 4001})[0], 400)
        self.assertEqual(app.post("/api/work/say", {"text": "hi"})[0], 409)
        self.assertEqual(app.post("/api/work/extend", {"minutes": 30})[0], 409)
        self.start("rules goal", minutes=30)
        self.assertEqual(app.post("/api/work/start", {"goal": "second"})[0], 409)
        status, body = app.post("/api/work/extend", {"minutes": 0})
        self.assertEqual((status, body["endsAt"], body["timeLeftMs"]), (200, 0, -1))
        status, body = app.post("/api/work/extend", {"minutes": 30})
        self.assertEqual(status, 200)
        self.assertGreater(body["timeLeftMs"], 29 * 60000)

    def test_keeps_working_then_the_timer_ends_it(self):
        started = time.time()
        body = self.start("Timer goal planets", seconds=8)
        self.assertGreater(body["timeLeftMs"], 7000)
        # No messages from the test from here on: every step is Aether's own.
        wait_for(lambda: self.work()["steps"] >= 3, 20, "three steps on its own")
        mid = self.work()
        self.assertTrue(mid["active"])
        self.assertEqual(mid["status"], "working")
        self.assertEqual(mid["notes"][0]["summary"], "finished part 1 (bravo)")
        done = wait_for(lambda: (lambda w: w if not w["active"] else None)(self.work()), 20, "the timer to end it")
        self.assertEqual(done["status"], "finished")
        self.assertEqual(done["reason"], "Time is up.")
        self.assertLess(time.time() - started, 8 + 6)
        calls = len(self.step_calls("Timer goal planets"))
        # Every finished step was asked for once; a step the timer cut short was asked for but not counted.
        self.assertIn(calls, (done["steps"], done["steps"] + 1))
        self.assertGreaterEqual(done["steps"], 3)
        time.sleep(3)
        self.assertEqual(len(self.step_calls("Timer goal planets")), calls, "a step ran after the timer ended")
        # The chat holds every step: hidden prompts (never shown) and the replies.
        messages = self.app.get("/api/chat")[1]["messages"]
        prompts = [m for m in messages if m.get("hidden")]
        # The morning brief may land in this chat when the test runs in the brief hour; it is not a work step.
        replies = [m for m in messages if m["role"] == "assistant" and not m["text"].startswith("Good morning.")]
        self.assertEqual(len(prompts), calls)
        self.assertTrue(all(p["text"].startswith("[Work mode, step") for p in prompts))
        self.assertTrue(replies[0]["text"].startswith("Step 1: wrote part 1"), replies[0]["text"][:200])
        self.assertIn("- Step 1: finished part 1", self.step_calls("Timer goal planets")[1]["text"])

    def test_the_timer_ends_a_silent_step(self):
        # The model says nothing at all (thinking, or stuck): the timer must still end the run on time.
        fake.rearm()
        try:
            started = time.time()
            self.start("[hold] Silent goal", seconds=3)
            wait_for(lambda: len(self.step_calls("Silent goal")) >= 1, 10, "the first step to be asked for")
            done = wait_for(lambda: (lambda w: w if not w["active"] else None)(self.work()), 10, "the timer to end it")
            self.assertEqual(done["status"], "finished")
            self.assertEqual(done["reason"], "Time is up.")
            self.assertLess(time.time() - started, 3 + 2.5)
            self.assertEqual(done["steps"], 0)
        finally:
            fake.release()
        time.sleep(1)
        self.assertEqual(len(self.step_calls("Silent goal")), 1, "a step ran after the timer ended")

    def test_stop_ends_it_at_once(self):
        self.start("[slow-work] Stop goal", minutes=0)
        wait_for(lambda: self.work()["inStep"] and len(self.work()["live"]) > 20, 15, "a step to be writing")
        before = len(self.step_calls("Stop goal"))
        clicked = time.time()
        status, body = self.app.post("/api/work/stop")
        self.assertEqual(status, 200)
        self.assertLess(time.time() - clicked, 1.0)
        self.assertEqual((body["active"], body["status"], body["reason"]), (False, "stopped", "Stopped by you."))
        wait_for(lambda: not self.work()["inStep"], 3, "the step to stop")
        time.sleep(3)
        self.assertEqual(len(self.step_calls("Stop goal")), before, "a step started after Stop")
        last = self.app.get("/api/chat")[1]["messages"][-1]
        self.assertEqual(last["role"], "assistant")
        self.assertTrue(last.get("stopped"))
        self.assertTrue(last["text"].startswith("Slow piece 00"))
        self.assertLess(len(last["text"]), 60 * 16)

    def test_messages_sent_while_working_reach_it(self):
        self.start("Say goal moons", minutes=0)
        wait_for(lambda: self.work()["steps"] >= 1, 15, "the first step")
        status, body = self.app.post("/api/work/say", {"text": "Also cover Pluto please"})
        self.assertEqual(status, 200)
        wait_for(lambda: any("Also cover Pluto please" in c["textsAll"] for c in self.step_calls("Say goal moons")),
                 15, "the message to reach a step")
        shown = [m for m in self.app.get("/api/chat")[1]["messages"] if not m.get("hidden") and m["role"] == "user"]
        self.assertEqual(shown[-1]["text"], "Also cover Pluto please")
        self.assertEqual(self.work()["queued"], [])

    def test_resumes_after_a_restart(self):
        self.start("Restart goal comets", minutes=30)
        wait_for(lambda: self.work()["steps"] >= 2, 20, "two steps")
        self.app.proc.kill()  # a crash: no clean shutdown
        self.app.proc.wait(10)
        steps_before = self.work_file()["steps"]
        self.app = Server(self.app.data)
        again = self.work()
        self.assertTrue(again["active"])
        self.assertEqual(again["goal"], "Restart goal comets")
        self.assertGreaterEqual(again["steps"], steps_before)
        wait_for(lambda: self.work()["steps"] >= steps_before + 2, 20, "work to go on after the restart")
        numbers = [int(re.match(r"\[Work mode, step (\d+)\]", c["text"]).group(1))
                   for c in self.step_calls("Restart goal comets")]
        self.assertGreater(max(numbers), steps_before)
        self.assertEqual(self.app.post("/api/work/stop")[1]["status"], "stopped")

    def test_timer_that_ran_out_while_closed(self):
        self.start("Closed goal", seconds=4)
        wait_for(lambda: self.work()["steps"] >= 1, 15, "a step")
        self.app.proc.kill()
        self.app.proc.wait(10)
        time.sleep(5)
        calls = len(self.step_calls("Closed goal"))
        self.app = Server(self.app.data)
        state = self.work()
        self.assertEqual((state["active"], state["status"]), (False, "finished"))
        self.assertIn("while Aether was closed", state["reason"])
        time.sleep(2)
        self.assertEqual(len(self.step_calls("Closed goal")), calls)

    def test_stops_when_stuck(self):
        self.start("[repeat] Stuck goal", minutes=0)
        done = wait_for(lambda: (lambda w: w if not w["active"] else None)(self.work()), 40, "the stuck check")
        self.assertEqual(done["status"], "stuck")
        self.assertEqual(done["steps"], 7)  # one step that moved, then six repeats
        texts = [c["text"] for c in self.step_calls("Stuck goal")]
        self.assertIn("no clear progress", texts[2])
        self.assertIn("repeated themselves", texts[3])

    def test_an_error_that_waiting_cannot_fix_stops_it(self):
        self.start("[error-auth] Failing goal", minutes=0)
        done = wait_for(lambda: (lambda w: w if not w["active"] else None)(self.work()), 15, "the error to stop it")
        self.assertEqual(done["status"], "failed")
        self.assertEqual(len(self.step_calls("Failing goal")), 1)

    def test_a_normal_message_waits_while_working(self):
        self.start("[slow-work] Busy goal", minutes=0)
        wait_for(lambda: self.work()["inStep"], 15, "a step")
        status, body = self.app.stream(self.chat_id, {"text": "hello?"})
        self.assertEqual((status, body["code"]), (409, "busy"))

    def work_file(self):
        return json.loads((self.app.data / "work.json").read_text(encoding="utf-8"))


class OfflineTests(unittest.TestCase):
    def test_data_goes_to_the_user_folder_by_default(self):
        home = Path(tempfile.mkdtemp(dir=temp_root))
        env = dict(os.environ, AETHER_API_BASE=fake.url, LOCALAPPDATA=str(home))
        env.pop("AETHER_HOME", None)
        proc = subprocess.Popen([str(EXE), "--serve"], env=env)
        try:
            run_file = home / "Aether" / "run.json"
            deadline = time.time() + 20
            while not run_file.exists() and time.time() < deadline and proc.poll() is None:
                time.sleep(0.05)
            self.assertTrue(run_file.exists())
        finally:
            proc.kill()
            proc.wait(10)

    def test_a_stand_in_api_must_be_on_this_pc(self):
        for base in ["https://127.0.0.1:1", "http://192.0.2.1:80", "http://localhost.example.com", "nonsense"]:
            data = Path(tempfile.mkdtemp(dir=temp_root))
            env = dict(os.environ, AETHER_API_BASE=base)
            done = subprocess.run([str(EXE), "--serve", "--data", str(data)], env=env, timeout=20)
            self.assertEqual(done.returncode, 1, base)
            self.assertIn("127.0.0.1", (data / "startup-error.log").read_text(encoding="utf-8"), base)
            self.assertFalse((data / "run.json").exists(), base)

    def test_unreachable_api(self):
        with socket.socket() as spare:
            spare.bind(("127.0.0.1", 0))
            port = spare.getsockname()[1]
        app = Server(api_base="http://127.0.0.1:%d" % port)
        try:
            app.save_key()
            status, body = app.post("/api/key/test")
            self.assertEqual((status, body["code"]), (502, "network"))
            events = app.ask(app.new_chat(), "anyone there")
            self.assertEqual((events[-1]["t"], events[-1]["kind"]), ("error", "network"))
        finally:
            app.close()

    def test_chats_survive_a_restart(self):
        app = Server()
        app.save_key()
        chat = app.new_chat()
        app.ask(chat, "remember me")
        app.close()
        again = Server(data=app.data)
        try:
            saved = again.chat(chat)
            self.assertEqual([m["text"] for m in saved["messages"]], ["remember me", "You said: remember me."])
        finally:
            again.close()


if __name__ == "__main__":
    unittest.main()
