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


if __name__ == "__main__":
    unittest.main()
