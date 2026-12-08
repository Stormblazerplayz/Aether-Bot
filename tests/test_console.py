"""Black-box tests of Lightning's Claude Console agent in Aether.exe --serve. A bot with the console on answers
through a Managed Agent. fake_anthropic stands in for the Console: its Managed Agents routes sit on the same address
as the Messages API, so the AETHER_API_BASE override is the only hook these tests need.

Run from the project folder:  python -m unittest discover -s tests -t . -v
AETHER_EXE picks the exe (default build\\Release\\Aether.exe). Nothing leaves this PC.
"""
import base64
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

    def __init__(self, data=None):
        """data: an existing data folder to start on again (a restart); a new one when None."""
        self.data = Path(data) if data else Path(tempfile.mkdtemp(dir=temp_root))
        (self.data / "run.json").unlink(missing_ok=True)  # the last run's address must not be mistaken for this one's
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

    def send(self, chat_id, text, **extra):
        """Sends a message to a chat (extra: edit=True, regenerate=True and the like). Returns (status, reply events) when
        the reply streams, else (status, answer)."""
        status, headers, data = self.request("POST", "/api/chats/%s/messages" % chat_id, dict({"text": text}, **extra))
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

    def test_an_edit_or_regenerate_starts_a_new_session_that_is_told_the_kept_messages(self):
        # Both take replies back, and the session still remembers them, so the next turn makes a new session and
        # catches it up on the messages that are kept. A plain message after that goes on in the session it has.
        app = self.app
        chat = new_chat(app, self.bot)
        self.assertEqual(text_of(app.send(chat, "one")[1]), "You said: one.")
        self.assertEqual(text_of(app.send(chat, "two")[1]), "You said: two.")

        def turn(text, **extra):
            """One turn: the reply text, the sessions it made, and the message it posted to the agent."""
            made, mark = fake.sessions_made, fake.console_mark()
            status, events = app.send(chat, text, **extra)
            self.assertEqual((status, events[-1]["t"]), (200, "done"), events)
            posted = [c for c in fake.console_since(mark) if c["method"] == "POST" and c["path"].endswith("/events")]
            self.assertEqual(len(posted), 1)
            return text_of(events), fake.sessions_made - made, posted[0]

        reply, made, post = turn("two, better", edit=True)
        self.assertEqual((reply, made, post["texts"]), ("You said: two, better.", 1, ["two, better"]))
        self.assertEqual(len(post["earlier"]), 1)
        self.assertIn("Person: one\nYou: You said: one.\n", post["earlier"][0])
        self.assertNotIn("two", post["earlier"][0])  # the words the edit replaced, and their reply, are not told
        self.assertEqual(len(post["briefings"]), 1)  # the new session is briefed again
        reply, made, post = turn("", regenerate=True)
        self.assertEqual((reply, made, post["texts"]), ("You said: two, better.", 1, ["two, better"]))
        self.assertEqual(len(post["earlier"]), 1)
        self.assertIn("Person: one\nYou: You said: one.\n", post["earlier"][0])
        self.assertNotIn("better", post["earlier"][0])
        reply, made, post = turn("three")  # a plain message goes on in the session the regenerate made
        self.assertEqual((reply, made, post["earlier"], post["briefings"]), ("You said: three.", 0, [], []))


PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)
SECOND_AGENT = {"id": "agent_011CZxSecond", "name": "Second", "archived_at": None}
DEFAULT_OFF = {"allBots": False, "agentId": "", "environmentId": "", "agentName": ""}
DEFAULT_ON = {"allBots": True, "agentId": LIVE_AGENT["id"], "environmentId": LIVE_ENVIRONMENT["id"],
              "agentName": LIVE_AGENT["name"]}


class AllBotsTests(unittest.TestCase):
    """The Console agent that answers every bot (Settings, Console): the saved choice, which chats it answers, and the
    briefing that tells the agent who the bot is. Each test starts from a fresh data folder."""

    def setUp(self):
        self.app = App()
        self.addCleanup(self.app.close)
        status, body = self.app.call("POST", "/api/key", {"key": KEY})
        assert status == 200, body
        fake.console_agents[:] = [dict(a) for a in CONSOLE_AGENTS] + [dict(SECOND_AGENT)]
        self.addCleanup(lambda: fake.console_agents.__setitem__(slice(None), [dict(a) for a in CONSOLE_AGENTS]))

    def default(self, **fields):
        status, body = self.app.call("POST", "/api/console/default", fields)
        return status, body

    def switch_on(self, agent=LIVE_AGENT):
        status, body = self.default(allBots=True, agentId=agent["id"], environmentId=LIVE_ENVIRONMENT["id"],
                                    agentName=agent["name"])
        self.assertEqual(status, 200, body)

    def bot(self, name="Nova", **fields):
        status, bot = self.app.call("POST", "/api/bots", dict({"name": name, "instructions": "Always rhyme."}, **fields))
        self.assertEqual(status, 200, bot)
        return bot["id"]

    def note(self, bot_id, text):
        status, body = self.app.call("POST", "/api/bots/%s/notes" % bot_id, {"change": "add", "text": text})
        self.assertEqual(status, 200, body)

    def say(self, chat, text):
        """Sends a message. Returns (reply text, the Console calls it made)."""
        mark = fake.console_mark()
        status, events = self.app.send(chat, text)
        self.assertEqual(status, 200, events)
        self.assertEqual(events[-1]["t"], "done", events)
        return text_of(events), fake.console_since(mark)

    @staticmethod
    def posts(calls):
        return [c for c in calls if c["method"] == "POST" and c["path"].endswith("/events")]

    def test_it_starts_off_and_the_page_is_told(self):
        self.assertEqual(self.app.call("GET", "/api/console/default"), (200, DEFAULT_OFF))
        status, state = self.app.call("GET", "/api/state")
        self.assertEqual((status, state["consoleDefault"]), (200, DEFAULT_OFF))

    def test_the_choice_is_checked_and_kept(self):
        reasons = [
            ({"allBots": True}, "Choose an agent first."),
            ({"allBots": True, "agentId": "agent_x"}, "Choose an environment first."),
            ({"allBots": True, "agentId": "env_x", "environmentId": "env_y"},
             "An agent id starts with agent_, then letters, digits, - or _ (up to 100 of them)."),
            ({"allBots": True, "agentId": "agent_x", "environmentId": "env bad"},
             "An environment id starts with env_, then letters, digits, - or _ (up to 100 of them)."),
            ({"allBots": "yes"}, 'The "allBots" setting must be on or off.'),
            ({"agentName": 5}, 'The "agentName" setting must be text.'),
            ({"agentName": "n" * 61}, "That agent name is too long."),
        ]
        for patch, why in reasons:
            status, body = self.default(**patch)
            self.assertEqual((status, body["error"]), (400, why), patch)
        self.assertEqual(self.app.call("GET", "/api/console/default"), (200, DEFAULT_OFF))  # nothing was saved
        self.switch_on()
        self.assertEqual(self.app.call("GET", "/api/console/default"), (200, DEFAULT_ON))
        self.assertEqual(self.app.call("GET", "/api/state")[1]["consoleDefault"], DEFAULT_ON)
        status, body = self.default(allBots=False)  # off keeps the agent for next time
        self.assertEqual((status, body["allBots"], body["agentId"]), (200, False, LIVE_AGENT["id"]))

    def test_the_choice_is_still_there_after_a_restart(self):
        self.switch_on()
        data = self.app.data
        self.app.close()
        again = App(data)
        self.addCleanup(again.close)
        status, key = again.call("GET", "/api/state")
        self.assertEqual((status, key["consoleDefault"]), (200, DEFAULT_ON))
        self.assertEqual(again.call("GET", "/api/console/default"), (200, DEFAULT_ON))

    def test_with_it_off_a_bot_answers_through_claude_not_the_console(self):
        chat = new_chat(self.app, self.bot())
        reply, calls = self.say(chat, "hello")
        self.assertEqual((reply, calls), ("You said: hello.", []))

    def test_with_it_on_any_bot_answers_through_the_agent_and_is_briefed_once(self):
        self.switch_on()
        nova = self.bot()
        self.note(nova, "likes cats")
        chat = new_chat(self.app, nova)
        sessions = fake.sessions_made
        reply, calls = self.say(chat, "hi")
        self.assertEqual(reply, "You said: hi.")  # the agent answers the person's words, not the briefing
        created = [c for c in calls if c["method"] == "POST" and c["path"] == "/v1/sessions"]
        self.assertEqual([(c["agent"], c["environment"]) for c in created], [(LIVE_AGENT["id"], LIVE_ENVIRONMENT["id"])])
        post = self.posts(calls)
        self.assertEqual([c["texts"] for c in post], [["hi"]])
        self.assertEqual(len(post[0]["briefings"]), 1)
        briefing = post[0]["briefings"][0]
        self.assertIn("the bot called Nova. Answer as Nova.", briefing)
        self.assertIn("Always rhyme.", briefing)
        self.assertIn("- likes cats", briefing)
        self.assertIn("<next>", briefing)  # the proactive rules ride along
        self.assertEqual(post[0]["earlier"], [])
        # the second message in the same chat: the same session, and no second briefing
        reply, calls = self.say(chat, "again")
        self.assertEqual(reply, "You said: again.")
        post = self.posts(calls)
        self.assertEqual((post[0]["texts"], post[0]["briefings"], post[0]["earlier"]), (["again"], [], []))
        self.assertEqual(fake.sessions_made - sessions, 1)
        self.assertEqual({c["keyLen"] for c in calls}, {len(KEY)})

    def test_a_new_note_is_told_to_the_agent_in_the_next_message_only(self):
        self.switch_on()
        nova = self.bot()
        chat = new_chat(self.app, nova)
        self.say(chat, "one")
        self.note(nova, "is learning the cello")
        _, calls = self.say(chat, "two")
        briefings = self.posts(calls)[0]["briefings"]
        self.assertEqual(len(briefings), 1)
        self.assertIn("- is learning the cello", briefings[0])
        _, calls = self.say(chat, "three")
        self.assertEqual(self.posts(calls)[0]["briefings"], [])

    def test_the_agent_is_not_told_it_has_only_the_tools_aether_lists(self):
        """A role's words say a bot has only the tools Aether lists for it. The agent works in its own environment, with
        the tools that gives it, so its briefing swaps that one line and keeps every other word of the role."""
        self.switch_on()
        coder = self.bot("Cody", instructions=None, role="coder", lightning=False)  # a bot that does not build on Lightning
        _, calls = self.say(new_chat(self.app, coder), "hi")
        briefing = self.posts(calls)[0]["briefings"][0]
        self.assertIn("As a coder", briefing)  # the role's words are what the agent is told to follow
        self.assertIn("- You have the tools your own environment gives you, and no others. A tool you do not have is "
                      "not there: do not pretend to run code, open a file, browse a page or send a message.", briefing)
        self.assertNotIn("Aether lists", briefing)
        self.assertNotIn("further down", briefing)
        # The person's own words are told as they are.
        own = self.bot("Owner", instructions="Always rhyme.")
        _, calls = self.say(new_chat(self.app, own), "hi")
        briefing = self.posts(calls)[0]["briefings"][0]
        self.assertIn("Always rhyme.", briefing)
        self.assertNotIn("your own environment gives you", briefing)

    def test_lightning_is_briefed_with_only_its_rules(self):
        """Lightning is the agent's own prompt, so it is never told who it is or given words of its own. With the
        proactive rules off, the only thing it is briefed with is the autonomy rules every bot follows."""
        self.switch_on()
        status, view = self.app.call("POST", "/api/bots/%s/update" % ("0" * 31 + "1"), {"proactive": False})
        self.assertEqual(status, 200, view)
        chat = new_chat(self.app, "0" * 31 + "1")
        _, calls = self.say(chat, "hello")
        post = self.posts(calls)[0]
        self.assertEqual(post["texts"], ["hello"])
        self.assertEqual(len(post["briefings"]), 1)
        briefing = post["briefings"][0]
        self.assertIn("Autonomy: Big stuff only.", briefing)
        self.assertIn("spending money (buying, subscribing or paid services)", briefing)
        self.assertNotIn("Answer as", briefing)
        self.assertNotIn("The person gave this bot these instructions", briefing)
        self.assertNotIn("<next>", briefing)  # the proactive rules are off, so they are not in it

    def test_a_bot_with_its_own_agent_keeps_it(self):
        self.switch_on()
        own = self.bot("Own")
        status, view = self.app.call("POST", "/api/bots/%s/update" % own, {"consoleAgent": {
            "on": True, "agentId": SECOND_AGENT["id"], "environmentId": LIVE_ENVIRONMENT["id"], "agentName": "Second"}})
        self.assertEqual(status, 200, view)
        _, calls = self.say(new_chat(self.app, own), "hi")
        created = [c for c in calls if c["path"] == "/v1/sessions"]
        self.assertEqual([c["agent"] for c in created], [SECOND_AGENT["id"]])

    def test_a_team_chat_and_a_model_on_this_pc_keep_their_own_way(self):
        self.switch_on()
        status, team = self.app.call("POST", "/api/teams", {"name": "Crew", "bots": [self.bot("Lead"), self.bot("Mate")]})
        self.assertEqual(status, 200, team)
        status, chat = self.app.call("POST", "/api/teams/%s/chats" % team["id"], {})
        self.assertEqual(status, 200, chat)
        self.assertEqual(chat.get("team"), team["id"], chat)
        reply, calls = self.say(chat["id"], "hello team")
        self.assertEqual((reply, calls), ("You said: hello team.", []))
        status, local = self.app.call("POST", "/api/chats", {"botId": self.bot("Local"), "model": "local:qwen3:4b"})
        self.assertEqual(status, 200, local)
        mark = fake.console_mark()
        self.app.send(local["id"], "hello local")  # no Ollama here: it fails, but never through the Console
        self.assertEqual(fake.console_since(mark), [])

    def test_a_picture_is_refused_with_the_way_out(self):
        self.switch_on()
        status, up = self.app.call("POST", "/api/uploads", {"name": "shot.png", "data": base64.b64encode(PNG).decode()})
        self.assertEqual(status, 200, up)
        chat = new_chat(self.app, self.bot())
        status, body = self.app.call("POST", "/api/chats/%s/messages" % chat, {"text": "see", "attachments": [up]})
        self.assertEqual(status, 400, body)
        self.assertIn("Settings, Console", body["error"])
        self.assertIn("cannot see pictures", body["error"])

    def test_an_older_chat_is_caught_up_when_the_agent_joins_it(self):
        nova = self.bot()
        chat = new_chat(self.app, nova)
        self.assertEqual(self.say(chat, "one")[0], "You said: one.")  # through Claude
        self.switch_on()
        reply, calls = self.say(chat, "two")
        self.assertEqual(reply, "You said: two.")
        post = self.posts(calls)[0]
        self.assertEqual(post["texts"], ["two"])
        self.assertEqual(len(post["earlier"]), 1)
        self.assertIn("Person: one\nYou: You said: one.\n", post["earlier"][0])
        self.assertNotIn("two", post["earlier"][0])
        self.assertEqual(len(post["briefings"]), 1)

    def test_a_different_agent_starts_a_new_session_and_is_told_everything_again(self):
        self.switch_on()
        chat = new_chat(self.app, self.bot())
        self.say(chat, "one")
        sessions = fake.sessions_made
        self.switch_on(SECOND_AGENT)
        reply, calls = self.say(chat, "two")
        self.assertEqual(reply, "You said: two.")
        self.assertEqual(fake.sessions_made - sessions, 1)
        created = [c for c in calls if c["path"] == "/v1/sessions"]
        self.assertEqual([c["agent"] for c in created], [SECOND_AGENT["id"]])
        post = self.posts(calls)[0]
        self.assertEqual(len(post["briefings"]), 1)
        self.assertIn("Person: one", post["earlier"][0])
        # and the same agent after that keeps the new session
        _, calls = self.say(chat, "three")
        self.assertEqual((self.posts(calls)[0]["briefings"], [c for c in calls if c["path"] == "/v1/sessions"]), ([], []))

    def test_switching_it_off_sends_the_next_message_through_claude(self):
        self.switch_on()
        chat = new_chat(self.app, self.bot())
        self.say(chat, "one")
        self.default(allBots=False)
        reply, calls = self.say(chat, "two")
        self.assertEqual((reply, calls), ("You said: two.", []))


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
