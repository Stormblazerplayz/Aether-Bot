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
from tests.fake_github import FakeGitHub

ROOT = Path(__file__).resolve().parent.parent
EXE = Path(os.environ.get("AETHER_EXE") or ROOT / "build" / "Release" / "Aether.exe")
# The update tests that install need a second build of this same source with a newer version:
#   cmake -DAETHER_VERSION_OVERRIDE=99.0.0 ...   (build.ps1 -Test makes it). Without it they are skipped.
NEW_EXE = os.environ.get("AETHER_NEW_EXE")
# The exe's own bytes. (AETHER_REAL_EXE is only set by a runner whose AETHER_EXE is a launcher script.)
REAL_EXE = Path(os.environ.get("AETHER_REAL_EXE") or EXE)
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

    def __init__(self, data=None, api_base=None, env=None, command=None, attach=None):
        """Starts Aether. env adds environment variables; command replaces the exe's path.
        attach (a run.json) talks to a copy that is already running, such as one an update started."""
        self.data = Path(data or tempfile.mkdtemp(dir=temp_root))
        self.proc = None
        if attach is None:
            # Updates are off unless a test asks for a stand-in, whatever the shell has set.
            all_env = {k: v for k, v in os.environ.items() if not k.startswith("AETHER_UPDATE")}
            all_env["AETHER_API_BASE"] = api_base or fake.url
            all_env.update(env or {})
            run_file = self.data / "run.json"
            if run_file.exists():
                run_file.unlink()  # a copy that was killed leaves its file behind
            self.proc = subprocess.Popen((command or [str(EXE)]) + ["--serve", "--data", str(self.data)], env=all_env)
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
        else:
            run = attach
        self.pid = run["pid"]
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
        if self.proc is None:  # started by an update, not by us
            if os.name == "nt":
                subprocess.run(["taskkill", "/PID", str(self.pid), "/F", "/T"], capture_output=True)
            return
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
        for name, kind in [("app.js", "javascript"), ("lib.js", "javascript"), ("styles.css", "text/css")]:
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

    def test_state_lists_models_and_bots(self):
        state = self.app.get("/api/state")[1]
        self.assertEqual([m["id"] for m in state["models"]],
                         ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2"])
        self.assertEqual([(b["id"], b["name"], b["builtin"]) for b in state["bots"][:2]],
                         [(LIGHTNING_ID, "Lightning", "lightning"), (CLAUDE_ID, "Claude", "claude")])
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
            self.assertEqual(names[:2], ["Lightning", "Claude"])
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
            ({"text": "a", "attachments": [{"id": "0" * 32}] * 5}, 400, "bad_request"),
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


def wait_for_run(data, not_pid=None, timeout=40):
    """Waits for the run.json of an Aether that an update started (a different process than before)."""
    run_file = Path(data) / "run.json"
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            run = json.loads(run_file.read_text(encoding="utf-8"))
            if run["pid"] != not_pid:
                return run
        except (OSError, ValueError, KeyError):
            pass
        time.sleep(0.1)
    raise AssertionError("the updated Aether did not start")


def wait_until(test, what, timeout=20):
    deadline = time.time() + timeout
    while not test():
        assert time.time() < deadline, "timed out waiting for " + what
        time.sleep(0.1)


def runner_for(copy):
    """(command, env) that run `copy`, a copy of the exe under test."""
    if os.environ.get("AETHER_REAL_EXE"):  # AETHER_EXE is a launcher script that runs AETHER_REAL_EXE
        return [str(EXE)], {"AETHER_REAL_EXE": str(copy)}
    return [str(copy)], {}


class UpdateTests(unittest.TestCase):
    """Updating from GitHub, against fake_github.py. Nothing reaches the internet."""

    def setUp(self):
        self.gh = FakeGitHub()
        self.addCleanup(self.gh.close)

    def start(self, data=None, env=None, command=None):
        all_env = {"AETHER_UPDATE_BASE": self.gh.url}
        all_env.update(env or {})
        app = Server(data=data, env=all_env, command=command)
        self.addCleanup(app.close)
        return app

    def settle(self, app, timeout=60):
        deadline = time.time() + timeout
        while True:
            status, body = app.get("/api/update")
            self.assertEqual(status, 200, body)
            if body["state"] not in ("checking", "downloading"):
                return body
            self.assertLess(time.time(), deadline, "the update never finished: %r" % body)
            time.sleep(0.1)

    def check(self, app):
        status, body = app.post("/api/update/check")
        self.assertEqual(status, 200, body)
        return self.settle(app)

    def staged_files(self, app):
        folder = app.data / "update"
        return sorted(p.name for p in folder.glob("Aether-*")) if folder.exists() else []

    def assertNothingKept(self, app, body):
        self.assertFalse(body["ready"], body)
        self.assertEqual(self.staged_files(app), [])
        self.assertFalse((app.data / "update" / "staged.json").exists())

    # ---- what is offered

    def test_updates_are_off_unless_a_stand_in_is_named(self):
        app = Server()
        self.addCleanup(app.close)
        status, body = app.get("/api/update")
        self.assertEqual(status, 200)
        self.assertFalse(body["enabled"])
        self.assertEqual(body["state"], "off")
        status, body = app.post("/api/update/check")
        self.assertEqual((status, body["code"]), (409, "updates_off"))
        self.assertFalse(app.get("/api/state")[1]["update"]["enabled"])

    def test_the_state_reports_the_version_and_update_status(self):
        app = self.start()
        info = app.get("/api/state")[1]
        self.assertEqual(info["update"]["current"], info["version"])
        self.assertTrue(info["update"]["enabled"])
        self.assertEqual(info["update"]["state"], "idle")
        self.assertTrue(info["update"]["auto"])
        self.assertFalse(info["update"]["ready"])
        self.assertEqual(self.gh.count(), 0, "nothing is fetched until a check is asked for")

    def test_no_release_yet(self):
        app = self.start()
        body = self.check(app)
        self.assertEqual(body["state"], "ok")
        self.assertIn("No release", body["message"])
        self.assertNothingKept(app, body)

    def test_same_or_older_version_is_not_offered(self):
        app = self.start()
        current = app.get("/api/state")[1]["version"]
        for tag in ("v" + current, current, "v0.0.1"):
            self.gh.publish(tag, REAL_EXE.read_bytes())
            body = self.check(app)
            self.assertEqual((body["state"], body["message"]), ("ok", ""), tag)
            self.assertNothingKept(app, body)
        self.assertEqual(self.gh.exe_downloads(), 0, "nothing was downloaded")

    def test_drafts_prereleases_and_odd_tags_are_skipped(self):
        app = self.start()
        for options in ({"draft": True}, {"prerelease": True}, {}):
            tag = "nightly" if not options else "v99.0.0"
            self.gh.publish(tag, b"x" * 200000, **options)
            body = self.check(app)
            self.assertEqual(body["state"], "ok", tag)
            self.assertNothingKept(app, body)
        self.assertEqual(self.gh.exe_downloads(), 0)

    def test_github_problems_are_explained(self):
        app = self.start()
        self.gh.publish_status(403)
        body = self.check(app)
        self.assertEqual(body["state"], "error")
        self.assertIn("limiting", body["message"])
        self.gh.publish_status(500)
        body = self.check(app)
        self.assertEqual(body["state"], "error")
        self.assertIn("HTTP 500", body["message"])
        self.assertNothingKept(app, body)

    def test_a_release_still_being_built_is_reported(self):
        app = self.start()
        self.gh.publish("v99.0.0", assets=False)
        body = self.check(app)
        self.assertEqual(body["state"], "ok")
        self.assertIn("not uploaded yet", body["message"])
        self.assertNothingKept(app, body)

    def test_a_release_without_a_checksum_is_not_installed(self):
        app = self.start()
        self.gh.publish("v99.0.0", b"x" * 200000, sha="none")
        body = self.check(app)
        self.assertIn("no checksum", body["message"])
        self.assertNothingKept(app, body)
        self.assertEqual(self.gh.exe_downloads(), 0)

    # ---- what is refused

    def refused(self, app, expect, **publish):
        self.gh.publish("v99.0.0", **publish)
        body = self.check(app)
        self.assertEqual(body["state"], "error", body)
        self.assertIn(expect, body["message"])
        self.assertNothingKept(app, body)

    def test_a_download_that_does_not_match_its_checksum_is_thrown_away(self):
        self.refused(self.start(), "did not match", exe=REAL_EXE.read_bytes(), sha="bad")

    def test_a_checksum_for_another_file_is_refused(self):
        self.refused(self.start(), "checksum file is not valid", exe=REAL_EXE.read_bytes(), sha="other")

    def test_checksums_that_disagree_are_refused(self):
        self.refused(self.start(), "disagree", exe=REAL_EXE.read_bytes(), sha="split")

    def test_an_error_page_is_not_installed_even_with_a_matching_checksum(self):
        self.refused(self.start(), "not a 64-bit Windows program", exe=b"<html>not found</html>" * 10000)

    def test_a_tiny_download_is_refused(self):
        self.refused(self.start(), "too small", exe=b"MZ" + b"\0" * 5000)

    def test_a_download_cut_short_is_refused(self):
        app = self.start()
        self.gh.publish("v99.0.0", REAL_EXE.read_bytes(), exe_mode="short")
        body = self.check(app)
        self.assertEqual(body["state"], "error", body)
        self.assertNothingKept(app, body)

    def test_a_program_that_is_not_the_version_it_claims_is_refused(self):
        # This build is 1.0.0-something; labelled 99.0.0 it must fail its own start-up check.
        self.refused(self.start(), "start-up check", exe=REAL_EXE.read_bytes())

    def test_addresses_outside_github_are_refused(self):
        for address in ("http://127.0.0.1:1/Aether.exe", "https://evil.example.com/Aether.exe",
                        "http://localhost:%d/x" % self.gh.port):
            app = self.start()
            self.refused(app, "will not download from", exe=REAL_EXE.read_bytes(), exe_url=address)
        self.assertEqual(self.gh.count("/download/"), 0, "not even the checksum is fetched for a refused address")

    def test_a_redirect_to_another_address_is_refused(self):
        self.refused(self.start(), "will not download from", exe=REAL_EXE.read_bytes(), exe_mode="away")

    # ---- settings and access

    def test_the_automatic_setting_is_kept(self):
        app = self.start()
        status, body = app.post("/api/update/settings", {"auto": False})
        self.assertEqual((status, body["auto"]), (200, False))
        self.assertEqual(app.post("/api/update/settings", {"auto": "yes"})[0], 400)
        self.assertEqual(app.post("/api/update/settings", {})[0], 400)
        app.close()
        again = self.start(data=app.data)
        self.assertFalse(again.get("/api/update")[1]["auto"])
        self.assertTrue(again.post("/api/update/settings", {"auto": True})[1]["auto"])

    def test_install_needs_a_downloaded_update(self):
        app = self.start()
        status, body = app.post("/api/update/install")
        self.assertEqual((status, body["code"]), (409, "no_update"))

    def test_update_routes_need_the_session_token(self):
        app = self.start()
        for method, path in (("GET", "/api/update"), ("POST", "/api/update/check"), ("POST", "/api/update/install"),
                             ("POST", "/api/update/settings")):
            body = b"{}" if method == "POST" else None
            self.assertEqual(app.request(method, path, body, token=False)[0], 403, path)

    def test_it_checks_by_itself_soon_after_starting(self):
        app = self.start(env={"AETHER_UPDATE_AUTO": "1"})
        current = app.get("/api/state")[1]["version"]
        self.gh.publish("v" + current, REAL_EXE.read_bytes())
        wait_until(lambda: app.get("/api/update")[1]["checkedAt"], "the first automatic check", 30)
        self.assertGreaterEqual(self.gh.count("/repos/"), 1)

    def test_automatic_checks_can_be_switched_off(self):
        data = Path(tempfile.mkdtemp(dir=temp_root))
        (data / "update").mkdir()
        (data / "update" / "settings.json").write_text('{"auto": false}')
        app = self.start(data=data, env={"AETHER_UPDATE_AUTO": "1"})
        time.sleep(6)  # longer than the start-up delay
        self.assertEqual(self.gh.count(), 0)
        self.assertEqual(app.get("/api/update")[1]["state"], "idle")

    # ---- installing (needs a second build, version 99.0.0)

    def new_bytes(self):
        return Path(NEW_EXE).read_bytes()

    def staged_ok(self, app, body):
        self.assertEqual(body["state"], "ok", body)
        self.assertTrue(body["ready"], body)
        self.assertEqual((body["readyVersion"], body["latest"]), ("99.0.0", "99.0.0"))
        self.assertEqual(self.staged_files(app), ["Aether-99.0.0.exe"])
        self.assertEqual((app.data / "update" / "Aether-99.0.0.exe").read_bytes(), self.new_bytes())

    @unittest.skipUnless(NEW_EXE, "set AETHER_NEW_EXE to a build of this source with version 99.0.0")
    def test_a_new_version_is_downloaded_checked_and_kept(self):
        app = self.start()
        self.gh.publish("v99.0.0", self.new_bytes(), notes="Faster chats.")
        body = self.check(app)
        self.staged_ok(app, body)
        self.assertEqual(body["notes"], "Faster chats.")
        self.assertTrue(body["pageUrl"].startswith("https://github.com/"))
        downloads = self.gh.exe_downloads()
        self.assertEqual(self.check(app)["readyVersion"], "99.0.0")
        self.assertEqual(self.gh.exe_downloads(), downloads, "the same version is not downloaded twice")
        self.assertEqual(app.get("/api/state")[1]["update"]["readyVersion"], "99.0.0")

    @unittest.skipUnless(NEW_EXE, "set AETHER_NEW_EXE to a build of this source with version 99.0.0")
    def test_github_digest_alone_or_with_the_file_is_enough(self):
        for sha in ("digest", "both"):
            app = self.start()
            self.gh.publish("v99.0.0", self.new_bytes(), sha=sha)
            self.staged_ok(app, self.check(app))

    @unittest.skipUnless(NEW_EXE, "set AETHER_NEW_EXE to a build of this source with version 99.0.0")
    def test_a_redirect_inside_the_stand_in_is_followed(self):
        app = self.start()
        self.gh.publish("v99.0.0", self.new_bytes(), exe_mode="redirect")
        self.staged_ok(app, self.check(app))
        self.assertGreaterEqual(self.gh.count("/blob/"), 1)

    @unittest.skipUnless(NEW_EXE, "set AETHER_NEW_EXE to a build of this source with version 99.0.0")
    def test_a_newer_release_replaces_a_downloaded_one(self):
        app = self.start()
        self.gh.publish("v98.0.0", self.new_bytes())  # wrong label for these bytes: refused at the start-up check
        self.assertEqual(self.check(app)["state"], "error")
        self.gh.publish("v99.0.0", self.new_bytes())
        self.staged_ok(app, self.check(app))
        # A bad later release never throws away the good download.
        self.gh.publish("v99.0.1", REAL_EXE.read_bytes(), sha="bad")
        body = self.check(app)
        self.assertEqual(body["state"], "error")
        self.assertTrue(body["ready"])
        self.assertEqual(self.staged_files(app), ["Aether-99.0.0.exe"])

    @unittest.skipUnless(NEW_EXE, "set AETHER_NEW_EXE to a build of this source with version 99.0.0")
    def test_install_waits_for_a_reply_in_progress(self):
        app = self.start()
        app.save_key()
        self.gh.publish("v99.0.0", self.new_bytes())
        self.staged_ok(app, self.check(app))
        chat = app.new_chat()
        conn, res = app.open_stream(chat, {"text": "[long] wait"})
        res.readline()
        status, body = app.post("/api/update/install")
        self.assertEqual((status, body["code"]), (409, "busy"))
        app.post("/api/chats/%s/stop" % chat)
        res.read()
        conn.close()
        self.assertTrue(app.get("/api/update")[1]["ready"], "still there to install later")

    def copy_of_the_exe(self):
        folder = Path(tempfile.mkdtemp(dir=temp_root))
        copy = folder / "Aether.exe"
        shutil.copy2(REAL_EXE, copy)
        return copy

    def assertUpdatedInPlace(self, copy, data, not_pid=None):
        run = wait_for_run(data, not_pid)
        new = Server(data=data, attach=run)
        self.addCleanup(new.close)
        info = new.get("/api/state")[1]
        self.assertEqual(info["version"], "99.0.0")
        self.assertTrue(info["update"]["justUpdated"])
        self.assertFalse(info["update"]["ready"], "the downloaded copy is used up")
        self.assertEqual(copy.read_bytes(), self.new_bytes(), "the exe on disk is the new one")
        wait_until(lambda: not list(copy.parent.glob("Aether.exe.old*")), "the old exe to be cleaned up")
        wait_until(lambda: not list((data / "update").glob("Aether-*")), "the downloaded copy to be cleaned up")
        self.assertFalse((data / "update" / "staged.json").exists())
        return new

    @unittest.skipUnless(NEW_EXE, "set AETHER_NEW_EXE to a build of this source with version 99.0.0")
    def test_restart_to_update_swaps_the_exe_and_starts_the_new_one(self):
        copy = self.copy_of_the_exe()
        command, extra = runner_for(copy)
        data = Path(tempfile.mkdtemp(dir=temp_root))
        old = self.start(data=data, env=extra, command=command)
        chat = old.new_chat()
        old.post("/api/chats/%s/update" % chat, {"title": "Keep me"})
        self.gh.publish("v99.0.0", self.new_bytes())
        self.staged_ok(old, self.check(old))
        before = old.pid
        status, body = old.post("/api/update/install")
        self.assertEqual((status, body), (200, {"ok": True}))
        new = self.assertUpdatedInPlace(copy, data, not_pid=before)
        self.assertNotEqual(new.pid, before)
        old.proc.wait(30)  # the old copy closed itself
        titles = [c["title"] for c in new.get("/api/chats")[1]["chats"]]
        self.assertIn("Keep me", titles, "chats survive the update")

    @unittest.skipUnless(NEW_EXE, "set AETHER_NEW_EXE to a build of this source with version 99.0.0")
    def test_a_downloaded_update_is_installed_when_aether_starts_next(self):
        copy = self.copy_of_the_exe()
        command, extra = runner_for(copy)
        data = Path(tempfile.mkdtemp(dir=temp_root))
        old = self.start(data=data, env=extra, command=command)
        self.gh.publish("v99.0.0", self.new_bytes())
        self.staged_ok(old, self.check(old))
        old.close()  # the user closes Aether without restarting
        self.assertEqual(copy.read_bytes(), REAL_EXE.read_bytes(), "nothing changes until the next start")
        env = dict(os.environ, AETHER_API_BASE=fake.url, AETHER_UPDATE_BASE=self.gh.url, **extra)
        (data / "run.json").unlink(missing_ok=True)
        starter = subprocess.Popen(command + ["--serve", "--data", str(data)], env=env)
        self.addCleanup(lambda: starter.poll() is None and starter.kill())
        self.assertUpdatedInPlace(copy, data)

    @unittest.skipUnless(NEW_EXE, "set AETHER_NEW_EXE to a build of this source with version 99.0.0")
    def test_a_damaged_download_is_never_installed(self):
        copy = self.copy_of_the_exe()
        command, extra = runner_for(copy)
        data = Path(tempfile.mkdtemp(dir=temp_root))
        old = self.start(data=data, env=extra, command=command)
        self.gh.publish("v99.0.0", self.new_bytes())
        self.staged_ok(old, self.check(old))
        staged = data / "update" / "Aether-99.0.0.exe"
        staged.write_bytes(staged.read_bytes()[:-1] + b"!")  # damaged on disk after the check
        status, body = old.post("/api/update/install")
        self.assertEqual(status, 500, body)
        self.assertIn("damaged", body["error"])
        self.assertEqual(copy.read_bytes(), REAL_EXE.read_bytes(), "the running exe was not touched")
        after = old.get("/api/update")[1]
        self.assertFalse(after["ready"])
        self.assertEqual(after["state"], "error")
        self.assertEqual(old.get("/api/state")[0], 200, "and Aether keeps running")


if __name__ == "__main__":
    unittest.main()
