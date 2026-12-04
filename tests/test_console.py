"""Black-box tests of Lightning's Claude Console agent in Aether.exe --serve. A bot with the console on answers
through a Managed Agent. fake_anthropic stands in for the Console: its Managed Agents routes sit on the same address
as the Messages API, so the AETHER_API_BASE override is the only hook these tests need.

Run from the project folder:  python -m unittest discover -s tests -t . -v
AETHER_EXE picks the exe (default build\\Release\\Aether.exe). Nothing leaves this PC.
"""
import http.client
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

from tests.fake_anthropic import CONSOLE_AGENTS, CONSOLE_ENVIRONMENTS, FakeAnthropic

ROOT = Path(__file__).resolve().parent.parent
EXE = Path(os.environ.get("AETHER_EXE") or ROOT / "build" / "Release" / "Aether.exe")
KEY = "sk-ant-test-0123456789abcdefghij"
REJECTED_KEY = "sk-ant-test-reject-0000000000"  # the fake Console answers 401 to any key that says "reject"
REJECTED = "Claude rejected this API key. Check it in Settings."
NO_KEY = "Add your API key in Settings first."
LIVE_AGENT = CONSOLE_AGENTS[0]
RETIRED_AGENT = CONSOLE_AGENTS[1]
LIVE_ENVIRONMENT = CONSOLE_ENVIRONMENTS[0]
fake = None
temp_root = None


def setUpModule():
    global fake, temp_root
    assert EXE.is_file(), "build Aether first: %s is missing" % EXE
    fake = FakeAnthropic()
    temp_root = Path(tempfile.mkdtemp(prefix="aether-console-tests-"))


def tearDownModule():
    fake.close()
    shutil.rmtree(temp_root, ignore_errors=True)


class App:
    """One Aether.exe --serve with its own data folder, talking to the fake Console."""

    def __init__(self):
        self.data = Path(tempfile.mkdtemp(dir=temp_root))
        # Updates stay off, whatever the shell has set (the API tests do the same).
        env = {k: v for k, v in os.environ.items() if not k.startswith("AETHER_UPDATE")}
        env["AETHER_API_BASE"] = fake.url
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
        page = self.request("GET", "/", token=False)[2].decode("utf-8")
        self.token = re.search(r'name="aether-token" content="([^"]+)"', page).group(1)

    def request(self, method, path, obj=None, token=True):
        """One request. Returns (status, headers with lower-case names, body bytes)."""
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=60)
        headers = {"Content-Type": "application/json"}
        if token:
            headers["X-Aether-Token"] = self.token
        body = None if obj is None else json.dumps(obj).encode("utf-8")
        conn.request(method, path, body=body, headers=headers)
        res = conn.getresponse()
        data = res.read()
        conn.close()
        return res.status, {k.lower(): v for k, v in res.getheaders()}, data

    def call(self, method, path, obj=None):
        """A JSON call. Returns (status, parsed answer)."""
        status, _, data = self.request(method, path, obj)
        return status, json.loads(data.decode("utf-8"))

    def send(self, chat_id, text):
        """Sends a message to a chat. Returns (status, reply events) when the reply streams, else (status, answer)."""
        status, headers, data = self.request("POST", "/api/chats/%s/messages" % chat_id, {"text": text})
        if headers.get("content-type", "").startswith("application/x-ndjson"):
            return status, [json.loads(line) for line in data.decode("utf-8").splitlines() if line.strip()]
        return status, json.loads(data.decode("utf-8"))

    def close(self):
        self.proc.terminate()
        self.proc.wait(10)


def text_of(events):
    return "".join(e["text"] for e in events if e["t"] == "delta")


def reason(answer):
    """Why a message or a lookup was refused: the error in a JSON answer, or the error line of a reply stream."""
    if isinstance(answer, list):
        errors = [e["message"] for e in answer if e.get("t") == "error"]
        return errors[0] if errors else None
    return answer.get("error")


def console_bot(app, on=True):
    """A new bot with the Lightning agent and environment from the fake Console. Returns its id."""
    status, bot = app.call("POST", "/api/bots", {"name": "Console helper"})
    assert status == 200, bot
    status, view = app.call("POST", "/api/bots/%s/update" % bot["id"], {"consoleAgent": {
        "on": on, "agentId": LIVE_AGENT["id"], "environmentId": LIVE_ENVIRONMENT["id"],
        "agentName": LIVE_AGENT["name"]}})
    assert status == 200, view
    return bot["id"]


def new_chat(app, bot_id):
    status, chat = app.call("POST", "/api/chats", {"botId": bot_id})
    assert status == 200, chat
    return chat["id"]


class ConsoleTests(unittest.TestCase):
    """The console on, with a key the fake Console accepts."""

    @classmethod
    def setUpClass(cls):
        cls.app = App()
        status, body = cls.app.call("POST", "/api/key", {"key": KEY})
        assert status == 200, body
        cls.bot = console_bot(cls.app)

    @classmethod
    def tearDownClass(cls):
        cls.app.close()

    def test_lookup_lists_agents_and_environments(self):
        status, body = self.app.call("GET", "/api/console/lookup")
        self.assertEqual(status, 200, body)
        self.assertEqual(body["agents"], [{"id": LIVE_AGENT["id"], "name": LIVE_AGENT["name"]}])
        self.assertEqual(body["environments"], [{"id": LIVE_ENVIRONMENT["id"], "name": LIVE_ENVIRONMENT["name"]}])
        self.assertNotIn(RETIRED_AGENT["id"], json.dumps(body))  # an archived agent is not offered
        self.assertNotIn(KEY, json.dumps(body))

    def test_the_bot_keeps_its_console_settings(self):
        status, state = self.app.call("GET", "/api/state")
        self.assertEqual(status, 200, state)
        saved = {b["id"]: b for b in state["bots"]}[self.bot]["consoleAgent"]
        self.assertEqual(saved, {"on": True, "agentId": LIVE_AGENT["id"], "environmentId": LIVE_ENVIRONMENT["id"],
                                 "agentName": LIVE_AGENT["name"]})

    def test_ids_are_checked_when_the_console_is_on(self):
        bot = console_bot(self.app, on=False)
        for agent, environment in [("", LIVE_ENVIRONMENT["id"]), ("env_011CZxLightning", LIVE_ENVIRONMENT["id"]),
                                   (LIVE_AGENT["id"], "env_bad id")]:
            status, body = self.app.call("POST", "/api/bots/%s/update" % bot, {"consoleAgent": {
                "on": True, "agentId": agent, "environmentId": environment, "agentName": ""}})
            self.assertEqual(status, 400, (agent, environment, body))

    def test_streamed_text_reaches_the_reply(self):
        status, events = self.app.send(new_chat(self.app, self.bot), "hi there")
        self.assertEqual(status, 200, events)
        self.assertEqual(text_of(events), "You said: hi there.")
        self.assertEqual(events[-1]["t"], "done")
        self.assertNotIn(KEY, json.dumps(events))

    def test_session_is_made_once_and_reused(self):
        chat = new_chat(self.app, self.bot)
        sessions, mark = fake.sessions_made, fake.console_mark()
        status, first = self.app.send(chat, "first")
        self.assertEqual(status, 200, first)
        status, second = self.app.send(chat, "second")
        self.assertEqual(status, 200, second)
        self.assertEqual(text_of(first), "You said: first.")
        self.assertEqual(text_of(second), "You said: second.")
        calls = fake.console_since(mark)
        created = [c for c in calls if c["method"] == "POST" and c["path"] == "/v1/sessions"]
        posted = [c for c in calls if c["method"] == "POST" and c["path"].endswith("/events")]
        self.assertEqual(fake.sessions_made - sessions, 1)
        self.assertEqual(len(created), 1)
        self.assertEqual((created[0]["agent"], created[0]["environment"]),
                         (LIVE_AGENT["id"], LIVE_ENVIRONMENT["id"]))
        self.assertEqual([c["texts"] for c in posted], [["first"], ["second"]])
        self.assertEqual(len({c["session"] for c in posted}), 1)
        self.assertEqual({c["keyLen"] for c in calls}, {len(KEY)})  # the saved key, and only it, is sent


class RefusedKeyTests(unittest.TestCase):
    """A key the Console refuses with 401."""

    @classmethod
    def setUpClass(cls):
        cls.app = App()
        status, body = cls.app.call("POST", "/api/key", {"key": REJECTED_KEY})
        assert status == 200, body
        cls.bot = console_bot(cls.app)

    @classmethod
    def tearDownClass(cls):
        cls.app.close()

    def test_lookup_says_the_key_was_rejected(self):
        status, body = self.app.call("GET", "/api/console/lookup")
        self.assertEqual(status, 502, body)
        self.assertEqual(body["error"], REJECTED)

    def test_a_turn_says_the_key_was_rejected(self):
        _, answer = self.app.send(new_chat(self.app, self.bot), "hi")
        self.assertEqual(reason(answer), REJECTED)
        self.assertNotIn(REJECTED_KEY, json.dumps(answer))  # the key never reaches a message


class MissingKeyTests(unittest.TestCase):
    """No key saved yet."""

    @classmethod
    def setUpClass(cls):
        cls.app = App()
        cls.bot = console_bot(cls.app)

    @classmethod
    def tearDownClass(cls):
        cls.app.close()

    def test_lookup_asks_for_the_key(self):
        status, body = self.app.call("GET", "/api/console/lookup")
        self.assertEqual(status, 400, body)
        self.assertEqual(body["error"], NO_KEY)

    def test_a_turn_asks_for_the_key_and_calls_nothing(self):
        mark = fake.console_mark()
        _, answer = self.app.send(new_chat(self.app, self.bot), "hi")
        self.assertEqual(reason(answer), NO_KEY)
        self.assertEqual(fake.console_since(mark), [])
