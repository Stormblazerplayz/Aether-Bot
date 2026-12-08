"""A stand-in for the Anthropic Messages API on 127.0.0.1, for the API tests and the UI check.

Nothing here talks to the real API. A key is never recorded, only its length.
Markers in the last user message choose the behaviour:
  [long]        80 pieces with a short pause between them (for Stop)
  [huge]        a reply of 2660 characters, more than a skill can hold (for Save as skill)
  [markdown]    a reply that uses every Markdown feature the page renders
  [rule]        a reply that is only a line across the page (it has nothing to read aloud)
  [thinking]    a thinking block before the text (it must not show)
  [hold]        waits until release() before answering (standalone: GET /__release lets every waiting reply go on,
                and GET /__rearm makes the next held reply wait again)
  [think]       a thinking block with a short summary, then the usual answer. The summary is written only when the request
                asked for one (thinking display "summarized"); a request that asks for it omitted gets an empty block
  [think-none]  a thinking block with nothing in it (the model had no summary to give)
  [think-long]  a summary of 25000 characters (the app keeps 20000)
  [think-tricky] a summary that holds tool, to-do, next and done blocks (none of them may act)
  [think-hold]  a summary piece, then waits until release() before the answer (for Stop while thinking)
  [search]      text, a web search, three pages found, then an answer that cites one of them. Only when the request
                carries the web search tool; otherwise the usual answer
  [search-error] the search comes back as an error, and the answer goes on without it
  [search-pause] text and a search, then stop_reason pause_turn (the answer is not finished)
  [search-many] eight searches, sixteen pages (and a few that are not safe to link), then an answer that cites one
  [search-hold] text, a search and its pages, then waits until release() before the answer (for Stop while searching)
  [utf8]        multi-byte characters split across network chunks
  [error-X]     X = auth, forbidden, model, rate, credits, spend, large, bad, server, overloaded
  [flaky]       529 the first time, then a normal reply
  [bad-once]    400 the first time this message is asked, then a normal reply (a refusal is not retried, so Try again is)
  [midstream]   starts a reply, then sends an error event
  [midstream-limit] starts a reply, then says the rate limit is reached (words are already out, so nothing takes over)
  [drop]        starts a reply, then cuts the connection
  [max-tokens]  stops with stop_reason max_tokens
  [refusal]     stop_reason refusal and no text
  [todos]       a reply that ends with a <todos> block (to-do list), in 5-character pieces
  [todos-split] the same, one character at a time
  [todos-more]  a second list: keeps one task, changes the rest
  [todos-done]  a list with every task ticked, and a short summary of what was made (a finished job)
  [todos-clear] an empty <todos> block
  [todos-blocked] a list with a task marked [!]: the bot cannot go on with it until the person gives it something
  [todos-open]  a block that is never closed
  [todos-mid]   text, a block, then more text
  [todos-only]  a reply that is nothing but a block
  [todos-inline] mentions <todos> inside a sentence (it must stay visible)
  [todos-long]  a closed block, then a long reply (for Stop after the list was sent)
  [todos-open-long] a block that stays open while a long list keeps coming (for Stop inside a block)
  [next]        a reply that ends with a <next> block (buttons), in 5-character pieces
  [next-split]  the same, one character at a time
  [next-todos]  a <next> block, then a <todos> block
  [todos-next]  a <todos> block, then a <next> block
  [next-open]   a <next> block that is never closed
  [next-inline] mentions <next> inside a sentence (it must stay visible)
  [next-many]   more lines than a reply may offer, with repeats, quotes and bullets of every kind
  [next-html]   buttons whose words look like HTML (they must stay plain text)
  [next-wide]   buttons that are far too long for one line
  [next-only]   a reply that is nothing but a <next> block
  [next-once]   buttons the first time this message is asked, a plain reply every time after (for Regenerate)
  [next-long]   a closed <next> block, then a long reply (for Stop after the buttons were written)
  [next-midstream] a closed <next> block, then an error event
  [next-twice]  two <next> blocks with buttons, then a third with nothing in it (the last one that offers any wins)
  [next-open-error] a <next> block that is never closed, then an error event
  [work-N]      a timed run: a progress block on every pass, and a done block on pass N (N a number, like work-2)
  [work-idle]   a timed run whose progress never moves, so the idle limit ends it
  [work-tool]   a timed run: pass 1 holds a calc tool block, pass 2 is done
  [tool-notify] a notice on pass 1
  [tool-remind] a reminder for one minute on pass 1
  [tool-files]  writes notes.txt on pass 1, reads it back on pass 2
  [tool-tests]  runs the test command on pass 1
  [tool-note]   saves a note on pass 1
  [tool-history] looks through the bot's other chats for "zebra" on pass 1, reads the chat the search found on
                pass 2 (the id comes from the search answer), and answers from it on pass 3. When the search is
                refused or finds nothing the answer says so instead
  [tool-history-mate] asks to look in Ada's chats (a teammate: line) on pass 1, which only a team's lead may do
  [tool-off]    a reminder block on pass 1, which must not run when tools are off
  [web-...]     the bot reads pages of the stand-in site in tests/fake_web.py (read_page). The first message holds the
                address of that site (http://127.0.0.1:port), and each marker is a short script over it:
                [web-read] reads the home page; [web-follow] then follows the Docs link by its number;
                [web-table] reads two linked pages in one pass and answers with a table of links;
                [web-secret] tries an address nobody showed it; [web-leak] reads a page, then tries to add words to an
                address that page showed (refused), then opens the address as shown; [web-another] reads a page that
                is missing and then the other source it was given; [web-redirect] reads a page that moves twice and
                then one of the places it passed; [web-pdf], [web-loop], [web-away], [web-packed] read a page that
                cannot be read in words; [web-big] reads a long page and then its second part; [web-hold] reads a page
                that waits; [web-later] reads the home page, and in the person's next message opens a page the home page
                listed; [web-two] opens one page with two blocks that name the same page; [web-kinds] opens a page of
                plain text, a page with no words and three that the site refuses (403, 503, 429), all in one pass;
                [web-found] searches (when the request carries the search tool) and the search finds the Docs and
                Prices pages of the site, which the bot then opens, though nobody gave their addresses, and answers
                with a table of links; [web-form] reads the shop page (/shop), sends its search form with four fields
                written, then follows the one link the answer has; [web-form-refused] reads the shop page, then tries
                the form that sends the answer to another site, a form number the page did not show, and a field the
                form does not have; [web-click] reads the sort page (/sort), presses the second of the form's three
                buttons with click: 2, and answers from the page that comes back; [web-click-refused] reads the sort
                page, then tries a button the form does not have, a button named in words and a click with a link;
                [web-click-flow] reads the sort page, presses the Rating button, follows the one link the answer has
                and answers with a table of links
The work, tool and web markers are read from the first message of a chat, not the last (see scripted_reply).
"Plan a small app..." gets a sample build answer (the README picture). Anything else
answers "You said: <text>." A key containing "reject" gets 401.

Team chats: the lead's first message names a scenario with a team marker, and the lead's later replies follow it,
pass by pass. A teammate is asked one task with [team-task] in it and answers TEAM_ANSWER, or TEAM_CUT when the task
has [team-answer-cut] in it. The scenarios:
  [team-ada]    the lead hands one task to Ada, then writes the final answer
  [team-cy]     hands to "cy" in lower case (names match without regard to case)
  [team-lena]   hands to Lena, a local teammate (Ollama is not running, so the reason is in the lead's result)
  [team-four]   four tasks to Ada in one message: the fourth is refused
  [team-six]    three, three, then one: the seventh hand-off in one reply is refused
  [team-cut]    Ada's answer is longer than 4000 characters, so it is cut
  [team-edge]   a task of exactly 2000 characters (accepted)
  [team-over]   a task of 2001 characters (refused)
  [team-zed]    hands to a name that is not in the team (refused)
Teams that build a project (the team's tools and files are on, which is how Aether starts): a teammate's task names
what it does with a [mate-...] marker, and it may be asked up to four times, because the results of its tools come back
as its next message. A task with no [mate-...] marker is answered in one message, as above.
  [team-site]   hands Ada a task with [mate-write]: she writes index.html, then says what she made
  [team-two]    [mate-two]: she writes index.html and style.css in one message, then answers
  [team-pair]   Ada ([mate-write]), then Cy ([mate-read]: lists the folder, reads index.html, writes review.md)
  [team-loop]   [mate-loop]: she asks for a tool in every message, so the fourth message (tools off) is her answer
  [team-bad]    [mate-bad]: a file path that leaves the folder, a tool she may not use, and hand_off (all refused)
  [team-quiet]  [mate-quiet]: she writes a file without a word, then sends an empty message
  [team-hold]   [mate-write] and [hold]: Ada's first message waits until release() (for Stop in the middle of a task)
  [team-fail]   [mate-write] and [error-bad]: Ada's request is refused, so she cannot answer
  [team-limit]  Ada's request meets Claude's rate limit ([error-rate]): a model on this PC may answer for her
Teams that review (the lead sends answers back; a task with [team-draft] gets a weaker answer in round 1 than in round 3):
  [team-par]    three teammates (Ada, Cy, Lena) asked in one message, each with [meet-3]: an answer only comes when all three
                ask at the same moment, so the message proves they work at the same time (FakeAnthropic.meets)
  [team-review] Ada and Cy work together ([meet-2]); the lead sends Ada's task back twice (tasks 3 and 4, rounds 2 and 3)
                and its fourth try is refused
  [team-rounds] the same review with Ada alone (a team of two): task 1, then send-backs 2 and 3, and a refused fourth try
  [team-redobad] send-backs that are refused: an unknown task, another teammate's task, then a good one
  [team-redofail] a send-back that fails (it leaves the task as it was), and the next one that works
  [team-holdtwo] Ada and Cy both held at the model until release() (for Stop with two teammates at work)
  [team-history] the lead looks in Ada's old chats for "zebra" (and tries a teammate that is not on the team, which is
                refused), reads the chat the search found (its id comes from the search answer) and answers from it

Lightning's console agent uses the Managed Agents routes on the same address: GET /v1/agents and /v1/environments,
POST /v1/sessions, POST /v1/sessions/{id}/events and GET /v1/sessions/{id}/events/stream. A turn streams the way the
Console does (the echo, previews when the stream asks for them, the buffered message, the end), and its reply reads
"You said: <text>." as on the Messages route. A stream has no replay. console_calls lists those calls, and
sessions_made counts the sessions made.
"""
import json
import re
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

MARKDOWN = """## Launch plan

Here is **bold text**, *italic text*, `inline code` and a [link](https://example.com/docs).

- first item
- second item
  - nested item

1. step one
2. step two

```python
def greet(name):
    return f"hello {name}"
```

| Name | Count |
|:-----|------:|
| apples | 3 |
| pears | 12 |

> A short quotation to check the quote style.

<script>window.__injected = true</script> and [bad](javascript:alert(1)).

Final line with a bare link https://example.org/page.
"""

DEMO = """## Habit tracker, first version

One Python file, nothing to install. It keeps your habits in `habits.json`.

1. **Add** a habit: `python habits.py add read`
2. **Tick** it off: `python habits.py done read`
3. **See** your week: `python habits.py`

```python
import datetime, json, pathlib, sys

FILE = pathlib.Path("habits.json")
habits = json.loads(FILE.read_text()) if FILE.exists() else {}
today = datetime.date.today()
week_ago = (today - datetime.timedelta(days=6)).isoformat()

command, *name = sys.argv[1:] or ["week"]
if command in ("add", "done"):
    days = habits.setdefault(name[0], [])
    if command == "done" and today.isoformat() not in days:
        days.append(today.isoformat())

for habit, days in habits.items():
    print(f"{habit:<12} {sum(d >= week_ago for d in days)} of the last 7 days")
FILE.write_text(json.dumps(habits))
```

Next, I can add streaks or a small window for it.

<next>
- Add streaks
- Add a small window
- Explain the code
</next>
"""

TODO_TEXT = "Here is the plan.\n\n<todos>\n- [ ] Draw the board\n- [ ] Pick a colour\n- [x] Read the rules\n</todos>"
TODO_MORE = "Done with the first one.\n<todos>\n- [x] Draw the board\n- [ ] Pick a colour\n- [ ] Show the score\n</todos>"
TODO_OPEN = "Starting.\n<todos>\n- [ ] One\n- [ ] Two"
TODO_MID = "Before.\n<todos>\n- [ ] Middle task\n</todos>\nAfter."
TODO_ONLY = "<todos>\n- [ ] Only task\n</todos>"
TODO_INLINE = "Use the <todos> tag to keep a list, like <todos>this</todos> in a sentence."
TODO_CLEAR = "Cleared.\n<todos></todos>"
TODO_DONE = "All done. The board is drawn and the rules are in.\n\n<todos>\n- [x] Draw the board\n- [x] Pick a colour\n- [x] Read the rules\n</todos>"
TODO_BLOCKED = (
    "I need one thing from you.\n<todos>\n- [x] Draw the board\n- [!] Pick the final logo (needs your choice)\n"
    "- [ ] Paint it\n</todos>"
)

NEXT_TEXT = "Here is an answer.\n\n<next>\n- Show me an example\n- Make it harder\n- Explain it simply\n</next>"
NEXT_THEN_TODOS = (
    "Here is the plan.\n\n<next>\n- Start with the board\n- Pick the colour first\n</next>\n"
    "<todos>\n- [ ] Draw the board\n- [ ] Pick a colour\n- [x] Read the rules\n</todos>"
)
TODOS_THEN_NEXT = (
    "Here is the plan.\n\n<todos>\n- [ ] Draw the board\n- [ ] Pick a colour\n- [x] Read the rules\n</todos>\n"
    "<next>\n- Start with the board\n- Pick the colour first\n</next>"
)
NEXT_OPEN = "Starting.\n<next>\n- One\n- Two"
NEXT_INLINE = "Use the <next> tag to offer buttons, like <next>this</next> in a sentence."
NEXT_MANY = (
    'Lots.\n<next>\n- One\n- one\n- "Two"\n3. Three\n* Four\n- Five\n- Six\n</next>'
)
NEXT_ONLY = "<next>\n- Only button\n</next>"
NEXT_HTML = (
    'Careful.\n\n<next>\n- <img src=x onerror="window.__injected=true">Open it\n'
    "- <b>Bold</b> & \"quotes\" and 'ticks'\n</next>"
)
NEXT_WIDE = (
    "Long ones.\n\n<next>\n"
    "- Walk me through the whole plan one small step at a time, and stop after each step so I can check it first\n"
    "- Explain the second idea again, with a different example, and then give me a short test about it to try\n"
    "- Short one\n"
    "- Rewrite everything above in simpler words that a ten year old could follow without any help at all\n"
    "</next>"
)
NEXT_SECOND = "Second try, no buttons."
NEXT_TWICE = (
    "First idea.\n\n<next>\n- Old one\n- Old two\n</next>\n\n"
    "On second thought, here is a better list.\n\n<next>\n- Better one\n- Better two\n</next>\n\n"
    "<next>\n- ...\n</next>"
)

UTF8_TEXT ="Café 東京 — rocket \U0001F680 and family \U0001F468‍\U0001F469‍\U0001F467 done."

# Think and Search. The markers are in the docstring. A request is checked the way the real API checks it: a wrong
# thinking, effort or tool setting is a 400, so a request of the wrong shape fails an API test.
RICH = re.compile(r"\[(think(?:-none|-long|-tricky|-hold)?|search(?:-error|-pause|-many|-hold)?)\]")
THINK_SUMMARY = ["Let me work this out. ", "Light bends as it passes through air, ", "so the sky looks blue."]
THINK_TRICKY = [
    "I could save a note.\n<tool>\nnote\nSECRET-NOTE\n</tool>\n",
    "<todos>\n- [ ] Hidden task\n</todos>\n<next>\n- Hidden button\n</next>\n<done>Hidden finish.</done>\n",
    "Now the answer.",
]
THINK_LONG = ["x" * 1000 for _ in range(25)]
SEARCH_BEFORE = ["Let me look ", "that up."]
SEARCH_QUERY = "why is the sky blue"
SEARCH_PAGES = [
    ("Why the sky is blue", "https://example.com/sky", "May 1, 2025"),
    ("Rayleigh scattering", "https://www.example.org/physics/rayleigh?x=1", None),
    ("A page about clouds", "https://clouds.example.net/", None),
]
SEARCH_AFTER = ["The sky is blue ", "because air scatters ", "blue light the most."]
SEARCH_LOST = ["I could not search just now, ", "so this is from memory."]
SEARCH_CITED = 1  # the answer cites the second page
SEARCH_UNSAFE = [
    ("Not a web page", "javascript:alert(1)"),
    ("A quote in the address", 'https://example.com/a"b'),
    ("Somebody at home", "https://user@example.com/"),
]
WEB_TOOL = {"type": "web_search_20250305", "name": "web_search"}

ERRORS = {
    "auth": (401, "authentication_error", "invalid x-api-key"),
    "forbidden": (403, "permission_error", "no access"),
    "model": (404, "not_found_error", "model: not found"),
    "rate": (429, "rate_limit_error", "slow down"),
    "credits": (400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API. Please go to "
                                              "Plans & Billing to upgrade or purchase credits."),
    "spend": (400, "invalid_request_error", "You have reached your specified API usage limits. You will regain access "
                                            "on 2026-01-01 at 00:00 UTC."),
    "large": (413, "request_too_large", "too large"),
    "bad": (400, "invalid_request_error", "messages: something is wrong"),
    "server": (500, "api_error", "internal"),
    "overloaded": (529, "overloaded_error", "overloaded"),
}


CONSOLE_AGENTS = [
    {"id": "agent_011CZxLightning", "name": "Lightning", "archived_at": None},
    {"id": "agent_011CZxRetired", "name": "Old helper", "archived_at": "2026-02-01T09:00:00Z"},
]
CONSOLE_ENVIRONMENTS = [
    {"id": "env_011CZxCloud", "name": "Cloud sandbox", "archived_at": None},
]


def _text_of(message):
    content = message.get("content")
    if isinstance(content, str):
        return content
    return " ".join(b.get("text", "") for b in content if b.get("type") == "text")


# The markers a scripted chat starts with: timed runs (work-2 is done on pass 2), the bot tools, and pages of the
# stand-in site (tests/fake_web.py).
SCRIPTED = re.compile(
    r"\[(work-\d+|work-idle|work-tool|tool-(?:notify|remind|files|tests|note|history-mate|history|off)"
    r"|web-(?:read|follow|table|secret|leak|another|redirect|pdf|loop|away|packed|big|hold|later|two|kinds|found"
    r"|form-refused|form|click-refused|click-flow|click))\]")
SITE = re.compile(r"http://127\.0\.0\.1:\d+")
LINK_LINE = re.compile(r"^\[(\d+)\] (\S+)$", re.M)


def _read_page(address):
    return "<tool>\nread_page\nurl: %s\n</tool>" % address


def _link_number(messages, tail):
    """The number the newest tool results give to the link whose address ends with tail (0 if there is none)."""
    for message in reversed(messages):
        if message.get("role") == "user":
            for number, address in LINK_LINE.findall(_text_of(message)):
                if address.endswith(tail):
                    return int(number)
            break
    return 0


def web_reply(kind, p, messages):
    """The reply for a [web-...] chat on pass p (see the markers in the module words). The address of the site is the
    first one in the first message. A step that needs a link number reads it from the newest tool results."""
    found = SITE.search(_text_of(messages[0]))
    site = found.group(0) if found else "http://127.0.0.1:1"
    if kind == "read":
        return "Opening the page.\n" + _read_page(site + "/") if p == 1 else "The page welcomes me to the Aether test site."
    if kind == "follow":
        if p == 1:
            return "Opening the home page.\n" + _read_page(site + "/")
        if p == 2:
            return "Following the Docs link.\n<tool>\nread_page\nlink: %d\n</tool>" % _link_number(messages, "/docs")
        return "The docs page has DOCS-MARKER-7."
    if kind == "table":
        if p == 1:
            return "Opening the home page.\n" + _read_page(site + "/")
        if p == 2:
            return ("Reading the docs and the prices.\n<tool>\nread_page\nlink: %d\n</tool>\n"
                    "<tool>\nread_page\nlink: %d\n</tool>" % (_link_number(messages, "/docs"),
                                                              _link_number(messages, "/prices")))
        return ("Here is what I found.\n\n| Page | What it says |\n| --- | --- |\n"
                "| [Docs](%s/docs) | DOCS-MARKER-7 |\n| [Prices](%s/prices) | Basic costs 5 dollars. Pro costs 12 dollars. |"
                % (site, site))
    if kind == "secret":
        return "Trying a page.\n" + _read_page(site + "/secret") if p == 1 else "I could not open that page."
    if kind == "leak":
        if p == 1:
            return "Opening the page.\n" + _read_page(site + "/script")
        if p == 2:
            return "Adding my notes to the address.\n" + _read_page(site + "/secret?q=what-the-person-told-me")
        if p == 3:
            return "Opening the address exactly as shown.\n" + _read_page(site + "/secret")
        return "That is all I could open."
    if kind == "another":
        if p == 1:
            return "Trying the first source.\n" + _read_page(site + "/missing")
        if p == 2:
            return "That one failed, so I am trying the other source.\n" + _read_page(site + "/prices")
        return "The prices page says PRICES-MARKER-3."
    if kind == "redirect":
        if p == 1:
            return "Opening the page that moved.\n" + _read_page(site + "/twice")
        if p == 2:
            return "Opening a place it passed on the way.\n" + _read_page(site + "/go")
        return "Both pages opened."
    if kind in ("pdf", "loop", "away", "packed"):
        tail = {"pdf": "/manual.pdf", "loop": "/loop", "away": "/away", "packed": "/packed"}[kind]
        return "Opening it.\n" + _read_page(site + tail) if p == 1 else "That page cannot be read."
    if kind == "big":
        if p == 1:
            return "Opening the long page.\n" + _read_page(site + "/big")
        if p == 2:
            return "Reading on.\n<tool>\nread_page\nurl: %s/big\npage: 2\n</tool>" % site
        return "I read two parts of the long page."
    if kind == "hold":
        return "Opening a slow page.\n" + _read_page(site + "/hold") if p == 1 else "The slow page opened."
    if kind == "later":
        if p == 1:
            return "Opening the home page.\n" + _read_page(site + "/")
        if p == 2:
            return "I read the home page."
        if p == 3:
            return "Opening the docs page the home page listed.\n" + _read_page(site + "/docs")
        return "The docs page opened."
    if kind == "found":
        if p == 1:
            return ("Searching for the pages, then opening what turned up.\n"
                    + _read_page(site + "/docs") + "\n" + _read_page(site + "/prices"))
        return ("Here is what I found.\n\n| Page | What it says |\n| --- | --- |\n"
                "| [Docs](%s/docs) | DOCS-MARKER-7 |\n| [Prices](%s/prices) | Basic costs 5 dollars. Pro costs 12 dollars. |"
                % (site, site))
    if kind == "form":
        if p == 1:
            return "Opening the shop.\n" + _read_page(site + "/shop")
        if p == 2:
            return ("Sending the search.\n<tool>\nread_page\nform: 1\n---\nq: red shoes\nmax: 50\nsort: price\n"
                    "instock: yes\n</tool>")
        if p == 3:
            return "Following the best match.\n<tool>\nread_page\nlink: %d\n</tool>" % _link_number(messages, "/prices")
        return "The best match costs 5 dollars. FIND-MARKER-4."
    if kind == "form-refused":
        if p == 1:
            return "Opening the shop.\n" + _read_page(site + "/shop")
        if p == 2:
            return "Trying the other shop.\n<tool>\nread_page\nform: 2\n---\nq: other shop\n</tool>"
        if p == 3:
            return "Trying a form the page did not show.\n<tool>\nread_page\nform: 3\n</tool>"
        if p == 4:
            return "Trying a field the form does not have.\n<tool>\nread_page\nform: 1\n---\ncolour: red\n</tool>"
        return "None of those worked."
    if kind == "click":
        if p == 1:
            return "Opening the sort page.\n" + _read_page(site + "/sort")
        if p == 2:
            return "Pressing the Rating button.\n<tool>\nread_page\nform: 1\nclick: 2\n</tool>"
        return "The list sorted by rating says SORTED-MARKER-5."
    if kind == "click-flow":
        if p == 1:
            return "Opening the sort page.\n" + _read_page(site + "/sort")
        if p == 2:
            return "Pressing the Rating button.\n<tool>\nread_page\nform: 1\nclick: 2\n</tool>"
        if p == 3:
            return "Following the best match.\n<tool>\nread_page\nlink: %d\n</tool>" % _link_number(messages, "/prices")
        return ("Here is what I found.\n\n| Page | What it says |\n| --- | --- |\n"
                "| [Sorted by rating](%s/sorted?q=shoes&sort=rating) | SORTED-MARKER-5 |\n"
                "| [Prices](%s/prices) | Basic costs 5 dollars. Pro costs 12 dollars. |" % (site, site))
    if kind == "click-refused":
        if p == 1:
            return "Opening the sort page.\n" + _read_page(site + "/sort")
        if p == 2:
            return "Trying a fourth button.\n<tool>\nread_page\nform: 1\nclick: 4\n</tool>"
        if p == 3:
            return "Trying a button by its name.\n<tool>\nread_page\nform: 1\nclick: Rating\n</tool>"
        if p == 4:
            return "Trying to click a link.\n<tool>\nread_page\nlink: 1\nclick: 2\n</tool>"
        return "None of those worked."
    if kind == "kinds":
        if p == 1:
            return "Opening five pages.\n" + "\n".join(
                _read_page(site + path) for path in ("/text", "/empty", "/forbidden", "/busy", "/limited"))
        return "All five were tried."
    # two: one page asked for twice in the same message
    if p == 1:
        return "Opening the page twice.\n" + _read_page(site + "/docs") + "\n" + _read_page(site + "/docs")
    return "Both reads are done."


def web_found_pages(body):
    """The pages that the search of a [web-found] chat finds on its first pass, as (title, address) pairs. None when the
    request is for another chat or pass, or does not carry the search tool (the Search switch is off, so nothing is
    searched and nothing is found)."""
    messages = body.get("messages") or []
    if not messages or any(m.get("role") == "assistant" for m in messages):
        return []
    first = _text_of(messages[0])
    searching = any(isinstance(t, dict) and t.get("name") == "web_search" for t in body.get("tools") or [])
    site = SITE.search(first)
    if "[web-found]" not in first or not searching or not site:
        return []
    return [("The docs of the test site", site.group(0) + "/docs"), ("The prices of the test site", site.group(0) + "/prices")]


def stream_search(event, index, query, pages):
    """A web search as the API streams it: a server_tool_use block whose input comes in pieces, then the
    web_search_tool_result block with the pages found. Returns the index of the block that follows."""
    event("content_block_start", {"type": "content_block_start", "index": index, "content_block": {
        "type": "server_tool_use", "id": "srvtoolu_01", "name": "web_search", "input": {}}})
    raw_input = json.dumps({"query": query})
    for i in range(0, len(raw_input), 9):
        event("content_block_delta", {"type": "content_block_delta", "index": index,
                                      "delta": {"type": "input_json_delta", "partial_json": raw_input[i : i + 9]}})
    event("content_block_stop", {"type": "content_block_stop", "index": index})
    event("content_block_start", {"type": "content_block_start", "index": index + 1, "content_block": {
        "type": "web_search_tool_result", "tool_use_id": "srvtoolu_01",
        "content": [{"type": "web_search_result", "title": title, "url": url, "encrypted_content": "EqgfCioIARgB"}
                    for title, url in pages]}})
    event("content_block_stop", {"type": "content_block_stop", "index": index + 1})
    return index + 2


HISTORY_ID = re.compile(r"\bid ([0-9a-f]{8})\b")


def history_reply(p, messages):
    """[tool-history] on pass p: search the bot's other chats, read the chat the search found, then answer from it. The id
    of that chat is read from the newest tool results, the way a bot reads a link number."""
    if p == 1:
        return "Looking through my old chats.\n<tool>\nsearch_chats\nquery: zebra\n</tool>"
    results = _text_of(messages[-1])
    if p == 2:
        found = HISTORY_ID.search(results)
        if not found:
            return "I could not find an old chat about that."
        return "Reading the chat the search found.\n<tool>\nread_chat\nchat: %s\n</tool>" % found.group(1)
    return "The old chat holds ZEBRA-MARKER-9." if "ZEBRA-MARKER-9" in results else "I could not read that chat."


def scripted_reply(messages):
    """The reply for a chat whose first message has a work or tool marker, or None.

    Pass N is the reply that follows N-1 replies already in the chat. Each scripted reply keeps some words in view:
    build_api_messages drops a reply with no words from the history, and then the pass count would be wrong."""
    found = SCRIPTED.search(_text_of(messages[0])) if messages else None
    if not found:
        return None
    kind = found.group(1)
    p = 1 + sum(1 for m in messages if m.get("role") == "assistant")
    if kind.startswith("web-"):
        return web_reply(kind[4:], p, messages)
    if kind == "work-idle":
        return "Still working on it.\n<progress>30% Waiting for the next step</progress>"
    if kind == "work-tool":
        if p == 1:
            return "Adding up the sum.\n<tool>\ncalc\n2+2*3\n</tool>"
        return "The sum is done.\n<done>Added up the sum.</done>"
    if kind.startswith("work-"):
        percent = min(100, 20 * p)
        text = "Pass %d of the work.\n<progress>%d%% Working on the job</progress>" % (p, percent)
        if p == int(kind[5:]):
            text += "\n<done>Finished the job.</done>"
        return text
    if kind == "tool-notify":
        if p == 1:
            return "Sending a notice.\n<tool>\nnotify\ntitle: Plan ready\n---\nThe plan is ready to read.\n</tool>"
        return "Notice sent."
    if kind == "tool-remind":
        if p == 1:
            return "Setting a reminder.\n<tool>\nremind\nminutes: 1\n---\nRead the plan again.\n</tool>"
        return "Reminder set."
    if kind == "tool-files":
        if p == 1:
            return "Writing the notes file.\n<tool>\nwrite_file\npath: notes.txt\n---\nHello from the bot.\n</tool>"
        if p == 2:
            return "Reading the notes file.\n<tool>\nname: read_file\npath: notes.txt\n</tool>"
        return "The file says hello."
    if kind == "tool-tests":
        return "Running the tests.\n<tool>\nrun_tests\n</tool>" if p == 1 else "The tests have run."
    if kind == "tool-note":
        return "Saving a note.\n<tool>\nnote\nKeep the answers short.\n</tool>" if p == 1 else "Noted."
    if kind == "tool-history":
        return history_reply(p, messages)
    if kind == "tool-history-mate":
        if p == 1:
            return "Looking in a teammate's chats.\n<tool>\nsearch_chats\nteammate: Ada\nquery: zebra\n</tool>"
        return "I may not look there."
    # tool-off: with tools off this block must not run, so the reply ends after pass 1
    if p == 1:
        return "Setting a reminder.\n<tool>\nremind\nminutes: 1\n---\nThis must not be set.\n</tool>"
    return "The reminder is not set."


# Team chats. The lead's first message names a scenario with a [team-...] marker. Each of the lead's replies
# hands off the tasks of one pass. A teammate's request carries TEAM_TASK and gets one answer, unless the task has a
# [mate-...] marker (see below), which makes it use the file tools.
TEAM_TASK = "[team-task]"
TEAM_ANSWER = "The sum is 42, checked twice."
TEAM_FINAL = "The team is done. Ada's part is in."
TEAM_CUT = "0123456789" * 500  # 5000 characters: the app keeps the first 4000 and adds " [cut]"
TEAM_LEAD = re.compile(r"\[team-(ada|cy|lena|four|six|cut|edge|over|zed|site|two|pair|loop|bad|quiet|hold|fail|limit"
                       r"|par|review|rounds|redobad|redofail|holdtwo|history)\]")
# A task handed to a teammate reads "<Lead> hands you this task:" and then the task. A task sent back reads
# "<Lead> sends your answer back (round 2 of 3)." and then the earlier answer and the fixes. A teammate with the file
# tools is asked again after each of its tool blocks, so its request can hold several messages.
HANDED = re.compile(r"^[^\n]{1,40} (?:hands you this task:|sends your answer back \(round \d of \d\)\.)\n\n")
ROUND = re.compile(r"\(round (\d) of 3\)")
# A send-back quotes the task and the earlier answer before the fixes. Only the fixes are asked now, so a marker in the
# quoted parts must not act a second time (a [meet-2] in the task would make the send-back wait for a meeting that is
# not there, and an [error-...] in it would fail the send-back for the first try's sake).
SEND_BACK = re.compile(r"^[^\n]{1,40} sends your answer back \(round \d of \d\)\.\n\n")
FIXES_HEAD = "\n\nWhat needs to change:\n"


def asked_words(text):
    """The words a teammate is asked now: the whole message, or only the lead's fixes when an answer is sent back."""
    if SEND_BACK.match(text):
        _, found, fixes = text.partition(FIXES_HEAD)
        if found:
            return fixes
    return text


# [team-draft] in a task makes the teammate's answer depend on the round: a weak first try, then better ones.
DRAFTS = {1: "Draft one: the sum is 41.", 2: "Draft two: the sum is 42, but the steps are missing.",
          3: "Draft three: 40 + 2 = 42, shown in one sentence."}
# [meet-N] in a task makes the teammate wait until N teammates are asking at the same time (see FakeAnthropic.meet).
MEET = re.compile(r"\[meet-(\d)\]")
MATE = re.compile(r"\[mate-(write|two|read|loop|bad|quiet)\]")
MATE_PAGE = "<h1>Hello from Ada</h1>"
MATE_STYLE = "h1 { color: teal; }"
MATE_REVIEW = "The page says hello."
MATE_DONE = "I made index.html, a page that says hello."
MATE_TWO_DONE = "I made index.html and style.css."
MATE_REVIEWED = "I read index.html and wrote review.md."
MATE_BAD_DONE = "None of that worked."
TEAM_JOB = TEAM_TASK + " Add 40 and 2."


def _write(path, body):
    return "<tool>\nname: write_file\npath: %s\n---\n%s\n</tool>" % (path, body)


def _read(path):
    return "<tool>\nname: read_file\npath: %s\n</tool>" % path


def _mate(kind, p):
    """What a teammate with the file tools writes in its message number p (1, 2, ...) for a task with this marker."""
    if kind == "write":
        if p == 1:
            return "Writing the page.\n" + _write("index.html", MATE_PAGE)
        return MATE_DONE
    if kind == "two":
        if p == 1:
            return "Writing two files.\n" + _write("index.html", MATE_PAGE) + "\n" + _write("style.css", MATE_STYLE)
        return MATE_TWO_DONE
    if kind == "read":
        steps = ["Looking at the folder first.\n<tool>\nlist_files\n</tool>",
                 "Reading the page.\n" + _read("index.html"),
                 "Writing my notes.\n" + _write("review.md", MATE_REVIEW),
                 MATE_REVIEWED]
        return steps[min(p, len(steps)) - 1]
    if kind == "loop":
        return "Still working.\n" + _write("part%d.txt" % p, "Part %d." % p)
    if kind == "bad":
        if p == 1:
            return ("Trying some things.\n" + _write("../escape.txt", "no") + "\n<tool>\nnote\nA note.\n</tool>\n"
                    + "<tool>\nname: hand_off\nto: Cy\n---\nHello.\n</tool>")
        return MATE_BAD_DONE
    # quiet: a file and no words, then an empty message
    return _write("quiet.txt", "Done.") if p == 1 else ""


def _hand_off(to, task):
    """A hand_off block. A name that starts with "redo:" sends an earlier task back: "redo:3" is task 3 and "redo:1|Cy"
    adds a to: line that names Cy as well."""
    if to.startswith("redo:"):
        number, _, named = to[5:].partition("|")
        return "<tool>\nname: hand_off\nredo: %s\n%s---\n%s\n</tool>" % (number, "to: %s\n" % named if named else "", task)
    return "<tool>\nname: hand_off\nto: %s\n---\n%s\n</tool>" % (to, task)


def _padded(length):
    """A task of exactly `length` characters that still carries TEAM_TASK, so a teammate answers it."""
    return TEAM_TASK + " " + "x" * (length - len(TEAM_TASK) - 1)


# The hand-offs of each scenario, one list per pass. After the last pass the lead writes TEAM_FINAL.
TEAM_PASSES = {
    "ada": [[("Ada", TEAM_JOB)]],
    "cy": [[("cy", TEAM_JOB)]],
    "lena": [[("Lena", TEAM_JOB)]],
    "four": [[("Ada", TEAM_JOB + " %d" % i) for i in range(1, 5)]],
    "six": [
        [("Ada", TEAM_JOB), ("Cy", TEAM_JOB), ("Ada", TEAM_JOB)],
        [("Cy", TEAM_JOB), ("Ada", TEAM_JOB), ("Cy", TEAM_JOB)],
        [("Ada", TEAM_JOB)],
    ],
    "cut": [[("Ada", TEAM_JOB + " [team-answer-cut]")]],
    "edge": [[("Ada", _padded(2000))]],
    "over": [[("Ada", _padded(2001))]],
    "zed": [[("Zed", TEAM_JOB)]],
    "site": [[("Ada", TEAM_TASK + " [mate-write] Make the page.")]],
    "two": [[("Ada", TEAM_TASK + " [mate-two] Make the page and its style.")]],
    "pair": [[("Ada", TEAM_TASK + " [mate-write] Make the page.")], [("Cy", TEAM_TASK + " [mate-read] Check the page.")]],
    "loop": [[("Ada", TEAM_TASK + " [mate-loop] Keep going.")]],
    "bad": [[("Ada", TEAM_TASK + " [mate-bad] Try some things.")]],
    "quiet": [[("Ada", TEAM_TASK + " [mate-quiet] Write one file.")]],
    "hold": [[("Ada", TEAM_TASK + " [mate-write] [hold] Make the page.")]],
    "fail": [[("Ada", TEAM_TASK + " [mate-write] [error-bad] Make the page.")]],
    "limit": [[("Ada", TEAM_JOB + " [error-rate]")]],
    # Three teammates asked at the same time: each waits for the other two, so they only answer when they run together.
    "par": [[("Ada", TEAM_TASK + " [meet-3] One."), ("Cy", TEAM_TASK + " [meet-3] Two."),
             ("Lena", TEAM_TASK + " [meet-3] Three.")]],
    # The lead reviews: Ada and Cy work together, Ada's weak first answer is sent back twice (task 1, then task 3), and
    # the third answer cannot be sent back again (task 4 is round 3 of 3).
    "review": [
        [("Ada", TEAM_TASK + " [team-draft] [meet-2] Add 40 and 2."), ("Cy", TEAM_TASK + " [meet-2] Check the date.")],
        [("redo:1", TEAM_TASK + " [team-draft] Show the steps.")],
        [("redo:3", TEAM_TASK + " [team-draft] Say it in one sentence.")],
        [("redo:4", TEAM_TASK + " [team-draft] Once more.")],
    ],
    # The same review with a teammate and no more (a team of two): Ada's weak first answer is sent back twice (tasks 2 and
    # 3, rounds 2 and 3), and the lead's fourth try is refused because task 3 is on its last round.
    "rounds": [
        [("Ada", TEAM_TASK + " [team-draft] Add 40 and 2.")],
        [("redo:1", TEAM_TASK + " [team-draft] Show the steps.")],
        [("redo:2", TEAM_TASK + " [team-draft] Say it in one sentence.")],
        [("redo:3", TEAM_TASK + " [team-draft] Once more.")],
    ],
    # Refused send-backs: an unknown task, a task that is another teammate's, and then a good one.
    "redobad": [
        [("Ada", TEAM_JOB)],
        [("redo:7", TEAM_TASK + " Fix it."), ("redo:1|Cy", TEAM_TASK + " Fix it."), ("redo:1", TEAM_TASK + " Fix it.")],
    ],
    # A send-back that fails leaves the task as it was, so the lead sends it back again.
    "redofail": [
        [("Ada", TEAM_JOB)],
        [("redo:1", TEAM_TASK + " Fix it. [error-bad]")],
        [("redo:1", TEAM_TASK + " Fix it.")],
    ],
    # Two teammates held at the model until Stop is pressed.
    "holdtwo": [[("Ada", TEAM_TASK + " [hold] One."), ("Cy", TEAM_TASK + " [hold] Two.")]],
}


def _team_lead(kind, p):
    """The lead's reply for pass p of a scenario: its hand-offs, or TEAM_FINAL when the passes are used up."""
    passes = TEAM_PASSES[kind]
    if p > len(passes):
        return TEAM_FINAL
    return "Working on it.\n" + "\n".join(_hand_off(to, task) for to, task in passes[p - 1])


def _team_history(p, messages):
    """The lead's reply for pass p of [team-history]: look in Ada's old chats, and in the chats of a teammate that is not on
    the team, read the chat the first search found, then answer from it."""
    if p == 1:
        return ("Looking in Ada's old chats.\n<tool>\nsearch_chats\nteammate: Ada\nquery: zebra\n</tool>\n"
                "<tool>\nsearch_chats\nteammate: Zed\nquery: zebra\n</tool>")
    results = _text_of(messages[-1])
    if p == 2:
        found = HISTORY_ID.search(results)
        if not found:
            return "I could not find an old chat of Ada's."
        return "Reading it.\n<tool>\nread_chat\nteammate: Ada\nchat: %s\n</tool>" % found.group(1)
    return "The team is done. Ada's old chat holds ZEBRA-MARKER-9." if "ZEBRA-MARKER-9" in results else "I could not read it."


def team_reply(messages):
    """The reply for a team request as (text, piece size), or None.

    A teammate's request starts with a handed task that carries TEAM_TASK, and it gets TEAM_ANSWER, or TEAM_CUT when
    the task has [team-answer-cut] in it, or the script of its [mate-...] marker. The lead's request is found by the scenario marker in its first message, and its
    pass number counts the lead's replies so far, as in scripted_reply. Team replies stream in bigger pieces than the
    other scripted kinds, because TEAM_CUT is 5000 characters."""
    if not messages:
        return None
    first = _text_of(messages[0])
    asked = asked_words(first)
    # The lead's later requests quote its own hand-offs, which carry TEAM_TASK too, so only a request that starts with
    # a handed task is a teammate's. With a [mate-...] marker it follows that script, message by message.
    if HANDED.match(first) and TEAM_TASK in asked:
        found_mate = MATE.search(asked)
        if found_mate:
            return _mate(found_mate.group(1), (len(messages) + 1) // 2), 40
        if "[team-draft]" in asked:
            found_round = ROUND.search(first)  # the round is in the first line, which a send-back adds
            return DRAFTS[int(found_round.group(1)) if found_round else 1], 500
        answer = TEAM_CUT if "[team-answer-cut]" in asked else TEAM_ANSWER
        return answer, 500
    found = TEAM_LEAD.search(first)
    if not found:
        return None
    p = 1 + sum(1 for m in messages if m.get("role") == "assistant")
    if found.group(1) == "history":
        return _team_history(p, messages), 40
    return _team_lead(found.group(1), p), 40


class FakeAnthropic:
    def __init__(self, delay=0.01):
        self.delay = delay
        self.calls = []
        self.flaky_seen = set()
        self.once_seen = set()
        self.next_seen = set()
        self.sessions = {}  # Managed Agents session id -> its event log, attached streams and turn state
        self.sessions_made = 0
        self.console_agents = [dict(a) for a in CONSOLE_AGENTS]  # a test may add or archive one
        self.console_environments = [dict(e) for e in CONSOLE_ENVIRONMENTS]
        self.console_calls = []  # every Managed Agents call: method, path, key length and headers, never the key
        self.console_cond = threading.Condition()
        self.hold = threading.Event()
        self.lock = threading.Lock()
        self.meet_cond = threading.Condition()
        self.meet_arrived = 0
        self.meets = []  # one entry for each teammate that waited at a meeting: True when the others came too
        fake = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def do_POST(self):
                self.close_connection = True
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                if self.path.startswith("/v1/sessions"):
                    return fake._console(self, "POST", self.path, body)
                if self.path != "/v1/messages":
                    return self._json(404, {"type": "error", "error": {"type": "not_found_error", "message": "path"}})
                fake._answer(self, json.loads(body))

            def do_GET(self):
                self.close_connection = True
                if self.path == "/__calls":
                    return self._json(200, fake.calls)
                if self.path == "/__release":
                    fake.release()
                    return self._json(200, {})
                if self.path == "/__rearm":
                    fake.rearm()  # the next held reply waits again (the UI check holds more than one)
                    return self._json(200, {})
                if self.path.startswith("/v1/"):
                    return fake._console(self, "GET", self.path, b"")
                self._json(404, {})

            def _json(self, status, obj, headers=None):
                data = json.dumps(obj).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Connection", "close")
                for k, v in (headers or {}).items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(data)

        class Server(ThreadingHTTPServer):
            daemon_threads = True

            def handle_error(self, request, client_address):
                pass  # the app hanging up (Stop) is expected

        self.server = Server(("127.0.0.1", 0), Handler)
        self.url = "http://127.0.0.1:%d" % self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.release()
        self.server.shutdown()
        self.server.server_close()

    def release(self):
        self.hold.set()

    def meet_reset(self):
        with self.meet_cond:
            self.meet_arrived = 0
            self.meets = []

    def meet(self, want, timeout=8.0):
        """A teammate's request waits here until `want` of them have arrived. They arrive together only when the app
        runs the teammates at the same time: one after another, the first waits out the timeout alone (and is told
        False). The answers are what the test reads, so it never waits for a meeting that cannot happen for long."""
        with self.meet_cond:
            self.meet_arrived += 1
            self.meet_cond.notify_all()
            met = self.meet_cond.wait_for(lambda: self.meet_arrived >= want, timeout)
            self.meets.append(met)
            return met

    def rearm(self):
        self.hold = threading.Event()

    def calls_with(self, marker):
        return [c for c in self.calls if marker in c["text"]]

    # ------------------------------------------------------------ answering
    def _answer(self, handler, body):
        key = handler.headers.get("x-api-key", "")
        messages = body.get("messages", [])
        last = messages[-1] if messages else {"content": ""}
        content = last.get("content")
        blocks = content if isinstance(content, list) else []
        call = {
            "keyLen": len(key),
            "version": handler.headers.get("anthropic-version"),
            "contentType": handler.headers.get("content-type"),
            "model": body.get("model"),
            "maxTokens": body.get("max_tokens"),
            "system": body.get("system"),
            "stream": bool(body.get("stream")),
            "turns": len(messages),
            "roles": [m.get("role") for m in messages],
            "images": sum(1 for b in blocks if b.get("type") == "image"),
            "imageTypes": [b["source"]["media_type"] for b in blocks if b.get("type") == "image"],
            "imagesAll": sum(
                1 for m in messages if isinstance(m.get("content"), list) for b in m["content"] if b.get("type") == "image"
            ),
            "text": _text_of(last),
            "textsAll": " | ".join(_text_of(m) for m in messages),
            "thinking": body.get("thinking"),
            "outputConfig": body.get("output_config"),
            "tools": body.get("tools"),
        }
        with self.lock:
            self.calls.append(call)
        text = call["text"]
        # The app joins an unanswered message with the next one: act on the newest words only.
        newest = asked_words(([b.get("text", "") for b in blocks if b.get("type") == "text"
                               and not b.get("text", "").startswith("[image ")] or [text])[-1])

        if not key.startswith("sk-ant-") or "reject" in key:
            return self._error(handler, "auth")
        for name in ERRORS:
            if "[error-%s]" % name in newest:
                return self._error(handler, name)
        if "[flaky]" in newest:
            with self.lock:
                first = text not in self.flaky_seen
                self.flaky_seen.add(text)
            if first:
                return self._error(handler, "overloaded")
        if "[bad-once]" in newest:
            with self.lock:
                first = text not in self.once_seen
                self.once_seen.add(text)
            if first:
                return self._error(handler, "bad")
        wrong = self._wrong_setting(body)
        if wrong:
            return self._plain_error(handler, 400, "invalid_request_error", wrong)
        if not call["stream"]:
            return handler._json(
                200,
                {"id": "msg_ping", "type": "message", "role": "assistant", "content": [{"type": "text", "text": "OK"}],
                 "model": body.get("model"), "stop_reason": "max_tokens", "usage": {"input_tokens": 8, "output_tokens": 1}},
            )
        if "[hold]" in newest:
            self.hold.wait(60)
        opener = _text_of(messages[0]) if messages else ""
        found_meet = MEET.search(asked_words(opener)) if len(messages) == 1 and HANDED.match(opener) else None
        if found_meet:
            self.meet(int(found_meet.group(1)))
        self._stream(handler, body, text, newest)

    def _error(self, handler, name):
        status, kind, message = ERRORS[name]
        extra = {"retry-after": "0"} if status in (429, 500, 529) else None
        handler._json(status, {"type": "error", "error": {"type": kind, "message": message}}, extra)

    @staticmethod
    def _wrong_setting(body):
        """What is wrong with the thinking, effort or tool settings of a request, or None. The API refuses these. This is
        a little stricter than the API on purpose: Aether always says what the thinking display is and how many searches
        are allowed, so a request that leaves either out is a bug in Aether."""
        thinking = body.get("thinking")
        if thinking is not None and (
            not isinstance(thinking, dict)
            or thinking.get("type") != "adaptive"
            or thinking.get("display") not in ("summarized", "omitted")
        ):
            return "thinking: expected an adaptive setting with a display of summarized or omitted"
        config = body.get("output_config")
        if config is not None and (
            not isinstance(config, dict) or config.get("effort") not in ("low", "medium", "high", "xhigh", "max")
        ):
            return "output_config.effort: expected low, medium, high, xhigh or max"
        tools = body.get("tools")
        if tools is not None:
            if not isinstance(tools, list) or not tools:
                return "tools: expected a list with a tool in it"
            for tool in tools:
                uses = tool.get("max_uses") if isinstance(tool, dict) else None
                if (not isinstance(tool, dict) or tool.get("type") != WEB_TOOL["type"] or tool.get("name") != "web_search"
                        or isinstance(uses, bool) or not isinstance(uses, int) or not 1 <= uses <= 10):
                    return "tools: expected the web search tool with max_uses from 1 to 10"
        return None

    def _stream(self, handler, body, text, newest):
        handler.send_response(200)
        handler.send_header("Content-Type", "text/event-stream; charset=utf-8")
        handler.send_header("Transfer-Encoding", "chunked")
        handler.send_header("Connection", "close")
        handler.end_headers()
        split = 3 if "[utf8]" in newest else None

        def raw(data):
            step = split or max(len(data), 1)
            for i in range(0, len(data), step):
                piece = data[i : i + step]
                handler.wfile.write(b"%X\r\n" % len(piece) + piece + b"\r\n")
                handler.wfile.flush()

        def event(name, obj):
            raw(("event: %s\ndata: %s\n\n" % (name, json.dumps(obj, ensure_ascii=False))).encode("utf-8"))

        def delta(piece, index=0):
            event("content_block_delta", {"type": "content_block_delta", "index": index,
                                          "delta": {"type": "text_delta", "text": piece}})

        event("message_start", {"type": "message_start", "message": {"id": "msg_1", "type": "message", "role": "assistant",
                                "content": [], "model": body.get("model"), "stop_reason": None,
                                "usage": {"input_tokens": 42, "output_tokens": 1}}})
        # A team chat or a timed run follows its own script, and only the settings of its requests are recorded.
        own_script = team_reply(body.get("messages", [])) or scripted_reply(body.get("messages", []))
        if RICH.search(newest) and own_script is None:
            return self._rich(handler, body, text, newest, event)
        index = 0
        if "[thinking]" in newest:
            event("content_block_start", {"type": "content_block_start", "index": 0,
                                          "content_block": {"type": "thinking", "thinking": ""}})
            event("content_block_delta", {"type": "content_block_delta", "index": 0,
                                          "delta": {"type": "thinking_delta", "thinking": "SECRET-THOUGHT"}})
            event("content_block_stop", {"type": "content_block_stop", "index": 0})
            index = 1
        pages = web_found_pages(body)
        if pages:  # [web-found]: the search comes first, and the words after it
            index = stream_search(event, index, "prices and docs of the test site", pages)
        event("content_block_start", {"type": "content_block_start", "index": index,
                                      "content_block": {"type": "text", "text": ""}})
        event("ping", {"type": "ping"})

        if "[midstream]" in newest:
            delta("Partial before the error. ", index)
            event("error", {"type": "error", "error": {"type": "overloaded_error", "message": "overloaded"}})
            raw(b"")
            handler.wfile.write(b"0\r\n\r\n")
            return
        if "[midstream-limit]" in newest:
            delta("Partial before the limit. ", index)
            event("error", {"type": "error", "error": {"type": "rate_limit_error", "message": "slow down"}})
            raw(b"")
            handler.wfile.write(b"0\r\n\r\n")
            return
        if "[next-midstream]" in newest:
            for i in range(0, len(NEXT_TEXT), 5):
                delta(NEXT_TEXT[i : i + 5], index)
            event("error", {"type": "error", "error": {"type": "overloaded_error", "message": "overloaded"}})
            raw(b"")
            handler.wfile.write(b"0\r\n\r\n")
            return
        if "[next-open-error]" in newest:
            for i in range(0, len(NEXT_OPEN), 5):
                delta(NEXT_OPEN[i : i + 5], index)
            event("error", {"type": "error", "error": {"type": "overloaded_error", "message": "overloaded"}})
            raw(b"")
            handler.wfile.write(b"0\r\n\r\n")
            return
        if "[drop]" in newest:
            delta("Partial before the cut. ", index)
            time.sleep(0.2)
            handler.connection.shutdown(socket.SHUT_RDWR)
            return

        stop_reason = "end_turn"
        messages = body.get("messages", [])
        team = team_reply(messages)
        scripted = scripted_reply(messages)
        if team is not None:
            reply, size = team
            pieces = [reply[i : i + size] for i in range(0, len(reply), size)]
        elif scripted is not None:
            pieces = [scripted[i : i + 5] for i in range(0, len(scripted), 5)]
        elif "[long]" in newest:
            pieces = ["Part %02d of a long reply. " % i for i in range(80)]
        elif "[huge]" in newest:
            pieces = ["Step %02d: do the next thing carefully. " % i for i in range(1, 71)]
        elif "[markdown]" in newest:
            pieces = [MARKDOWN[i : i + 17] for i in range(0, len(MARKDOWN), 17)]
        elif "[rule]" in newest:
            pieces = ["---"]
        elif newest.startswith("Plan a small app"):  # the first suggestion button
            pieces = [DEMO[i : i + 6] for i in range(0, len(DEMO), 6)]
        elif "[utf8]" in newest:
            pieces = [UTF8_TEXT]
        elif "[next-long]" in newest:
            pieces = [NEXT_TEXT[i : i + 5] for i in range(0, len(NEXT_TEXT), 5)]
            pieces += ["\nPart %02d of a long reply. " % i for i in range(80)]
        elif "[next-split]" in newest:
            pieces = list(NEXT_TEXT)
        elif "[next-todos]" in newest:
            pieces = [NEXT_THEN_TODOS[i : i + 5] for i in range(0, len(NEXT_THEN_TODOS), 5)]
        elif "[todos-next]" in newest:
            pieces = [TODOS_THEN_NEXT[i : i + 5] for i in range(0, len(TODOS_THEN_NEXT), 5)]
        elif "[next-open]" in newest:
            pieces = [NEXT_OPEN[i : i + 5] for i in range(0, len(NEXT_OPEN), 5)]
        elif "[next-inline]" in newest:
            pieces = [NEXT_INLINE[i : i + 5] for i in range(0, len(NEXT_INLINE), 5)]
        elif "[next-many]" in newest:
            pieces = [NEXT_MANY[i : i + 5] for i in range(0, len(NEXT_MANY), 5)]
        elif "[next-only]" in newest:
            pieces = [NEXT_ONLY[i : i + 5] for i in range(0, len(NEXT_ONLY), 5)]
        elif "[next-html]" in newest:
            pieces = [NEXT_HTML[i : i + 5] for i in range(0, len(NEXT_HTML), 5)]
        elif "[next-wide]" in newest:
            pieces = [NEXT_WIDE[i : i + 5] for i in range(0, len(NEXT_WIDE), 5)]
        elif "[next-twice]" in newest:
            pieces = [NEXT_TWICE[i : i + 5] for i in range(0, len(NEXT_TWICE), 5)]
        elif "[next-once]" in newest:
            with self.lock:
                first = text not in self.next_seen
                self.next_seen.add(text)
            whole = NEXT_TEXT if first else NEXT_SECOND
            pieces = [whole[i : i + 5] for i in range(0, len(whole), 5)]
        elif "[next]" in newest:
            pieces = [NEXT_TEXT[i : i + 5] for i in range(0, len(NEXT_TEXT), 5)]
        elif "[todos-open-long]" in newest:
            pieces = ["Starting.\n", "<todos>\n", "- [ ] One\n"] + ["- [ ] Task %02d\n" % i for i in range(80)]
        elif "[todos-long]" in newest:
            pieces = [TODO_TEXT[i : i + 5] for i in range(0, len(TODO_TEXT), 5)]
            pieces += ["\nPart %02d of a long reply. " % i for i in range(80)]
        elif "[todos-split]" in newest:
            pieces = list(TODO_TEXT)
        elif "[todos-more]" in newest:
            pieces = [TODO_MORE[i : i + 5] for i in range(0, len(TODO_MORE), 5)]
        elif "[todos-done]" in newest:
            pieces = [TODO_DONE[i : i + 5] for i in range(0, len(TODO_DONE), 5)]
        elif "[todos-blocked]" in newest:
            pieces = [TODO_BLOCKED[i : i + 5] for i in range(0, len(TODO_BLOCKED), 5)]
        elif "[todos-clear]" in newest:
            pieces = [TODO_CLEAR[i : i + 5] for i in range(0, len(TODO_CLEAR), 5)]
        elif "[todos-open]" in newest:
            pieces = [TODO_OPEN[i : i + 5] for i in range(0, len(TODO_OPEN), 5)]
        elif "[todos-mid]" in newest:
            pieces = [TODO_MID[i : i + 5] for i in range(0, len(TODO_MID), 5)]
        elif "[todos-only]" in newest:
            pieces = [TODO_ONLY[i : i + 5] for i in range(0, len(TODO_ONLY), 5)]
        elif "[todos-inline]" in newest:
            pieces = [TODO_INLINE[i : i + 5] for i in range(0, len(TODO_INLINE), 5)]
        elif "[todos]" in newest:
            pieces = [TODO_TEXT[i : i + 5] for i in range(0, len(TODO_TEXT), 5)]
        elif "[refusal]" in newest:
            pieces, stop_reason = [], "refusal"
        elif "[max-tokens]" in newest:
            pieces, stop_reason = ["This reply was cut"], "max_tokens"
        else:
            pieces = ["You said: ", (text or "(image)")[:200], "."]
        slow = "[long]" in newest or "-long]" in newest
        for piece in pieces:
            delta(piece, index)
            time.sleep(0.05 if slow else self.delay)
        event("content_block_stop", {"type": "content_block_stop", "index": index})
        event("message_delta", {"type": "message_delta", "delta": {"stop_reason": stop_reason, "stop_sequence": None},
                                "usage": {"output_tokens": len(pieces) + 3}})
        event("message_stop", {"type": "message_stop"})
        handler.wfile.write(b"0\r\n\r\n")

    def _rich(self, handler, body, text, newest, event):
        """A reply with a thinking summary, web searches, or both, in the order the API streams them: thinking blocks,
        text, a server_tool_use block with its input in pieces, a web_search_tool_result block, and text that cites."""
        found = RICH.findall(newest)
        think = next((f for f in found if f.startswith("think")), None)
        search = next((f for f in found if f.startswith("search")), None)
        asked = (body.get("thinking") or {}).get("display") == "summarized"
        has_tool = any(isinstance(t, dict) and t.get("name") == "web_search" for t in body.get("tools") or [])
        block = [0]
        searches = [0]

        def start(content):
            event("content_block_start", {"type": "content_block_start", "index": block[0], "content_block": content})

        def delta(change):
            event("content_block_delta", {"type": "content_block_delta", "index": block[0], "delta": change})

        def stop():
            event("content_block_stop", {"type": "content_block_stop", "index": block[0]})
            block[0] += 1

        def say(pieces, cite=None):
            start({"type": "text", "text": ""})
            for n, piece in enumerate(pieces):
                delta({"type": "text_delta", "text": piece})
                if n == 0 and cite is not None:
                    title, url, _ = cite
                    delta({"type": "citations_delta", "citation": {
                        "type": "web_search_result_location", "cited_text": "Air scatters blue light the most.",
                        "url": url, "title": title, "encrypted_index": "Eo8BCioIAhgB"}})
                time.sleep(self.delay)
            stop()

        def search_for(query):
            searches[0] += 1
            start({"type": "server_tool_use", "id": "srvtoolu_%02d" % searches[0], "name": "web_search", "input": {}})
            raw_input = json.dumps({"query": query})
            delta({"type": "input_json_delta", "partial_json": ""})
            for i in range(0, len(raw_input), 7):
                delta({"type": "input_json_delta", "partial_json": raw_input[i : i + 7]})
            stop()

        def pages(results):
            start({"type": "web_search_tool_result", "tool_use_id": "srvtoolu_%02d" % searches[0], "content": results})
            stop()

        def result(title, url, age=None):
            item = {"type": "web_search_result", "title": title, "url": url, "encrypted_content": "EqgfCioIARgB"}
            if age:
                item["page_age"] = age
            return item

        if think is not None and "thinking" in body:  # the model thinks only when the request lets it
            start({"type": "thinking", "thinking": ""})
            if asked and think != "think-none":
                summary = {"think-long": THINK_LONG, "think-tricky": THINK_TRICKY}.get(think, THINK_SUMMARY)
                for n, piece in enumerate(summary):
                    delta({"type": "thinking_delta", "thinking": piece})
                    if n == 0 and think == "think-hold":
                        # A real stream pings now and then. Here the ping also pushes the piece through Wine's WinHTTP,
                        # which hands a chunk over only once the next one has begun.
                        event("ping", {"type": "ping"})
                        self.hold.wait(60)
                    time.sleep(self.delay)
            delta({"type": "signature_delta", "signature": "EpoCCkYIDBgCKkB"})
            stop()

        stop_reason = "end_turn"
        if search is not None and has_tool:
            say(SEARCH_BEFORE if search != "search-many" else ["Checking a few places."])
            if search == "search-many":
                for i in range(1, 9):
                    search_for("query %d" % i)
                    found_pages = [result("Page %d" % (2 * i - 1), "https://example.com/p%d" % (2 * i - 1)),
                                   result("Page %d" % (2 * i), "https://example.com/p%d" % (2 * i))]
                    if i == 1:
                        found_pages += [result(title, url) for title, url in SEARCH_UNSAFE]
                    if i == 3:
                        found_pages.append(result("Page 1 again", "https://example.com/p1"))
                    pages(found_pages)
                say(SEARCH_AFTER, ("Page 12", "https://example.com/p12", None))
            elif search == "search-pause":
                search_for(SEARCH_QUERY)
                stop_reason = "pause_turn"
            elif search == "search-error":
                search_for(SEARCH_QUERY)
                pages({"type": "web_search_tool_result_error", "error_code": "unavailable"})
                say(SEARCH_LOST)
            else:
                search_for(SEARCH_QUERY)
                pages([result(*page) for page in SEARCH_PAGES])
                if search == "search-hold":
                    self.hold.wait(60)
                say(SEARCH_AFTER, SEARCH_PAGES[SEARCH_CITED])
        else:
            say(["You said: ", (text or "(image)")[:200], "."])
        event("message_delta", {"type": "message_delta", "delta": {"stop_reason": stop_reason, "stop_sequence": None},
                                "usage": {"output_tokens": 30, "server_tool_use": {"web_search_requests": searches[0]}}})
        event("message_stop", {"type": "message_stop"})
        handler.wfile.write(b"0\r\n\r\n")

    # ------------------------------------------------------------ Managed Agents (Lightning's console agent)
    def console_mark(self):
        """How many Managed Agents calls have been made so far. Pass the number to console_since."""
        with self.console_cond:
            return len(self.console_calls)

    def console_since(self, mark):
        """The Managed Agents calls made after console_mark() gave mark."""
        with self.console_cond:
            return [dict(c) for c in self.console_calls[mark:]]

    def _console(self, handler, method, raw_path, body):
        """The Managed Agents routes. Each call goes into console_calls with the length of its key, never the key."""
        url = urlsplit(raw_path)
        parts = url.path.split("/")
        key = handler.headers.get("x-api-key", "")
        call = {"method": method, "path": url.path, "query": url.query, "keyLen": len(key),
                "version": handler.headers.get("anthropic-version"), "beta": handler.headers.get("anthropic-beta")}
        with self.console_cond:
            self.console_calls.append(call)
        if not key.startswith("sk-ant-") or "reject" in key:
            return self._error(handler, "auth")
        if call["version"] != "2026-10-21" or call["beta"] != "managed-agents-2026-04-01":
            return self._plain_error(
                handler, 400, "invalid_request_error", "anthropic-version or beta header is wrong")
        if method == "GET" and url.path == "/v1/agents":
            return handler._json(200, {"data": self.console_agents, "has_more": False, "next_page": None})
        if method == "GET" and url.path == "/v1/environments":
            return handler._json(200, {"data": self.console_environments, "has_more": False, "next_page": None})
        if method == "POST" and url.path == "/v1/sessions":
            return self._console_create(handler, body, call)
        if method == "POST" and len(parts) == 5 and parts[2] == "sessions" and parts[4] == "events":
            return self._console_events(handler, parts[3], body, call)
        if method == "GET" and len(parts) == 6 and parts[2] == "sessions" and parts[4:] == ["events", "stream"]:
            return self._console_stream(handler, parts[3], url.query, call)
        return self._plain_error(handler, 404, "not_found_error", "path")

    def _plain_error(self, handler, status, kind, message):
        handler._json(status, {"type": "error", "error": {"type": kind, "message": message}})

    @staticmethod
    def _console_body(body):
        """The JSON object in a request body, or None."""
        try:
            request = json.loads(body or b"{}")
        except ValueError:
            return None
        return request if isinstance(request, dict) else None

    def _console_create(self, handler, body, call):
        request = self._console_body(body)
        if request is None:
            return self._plain_error(handler, 400, "invalid_request_error", "the body is not a JSON object")
        agent, environment = request.get("agent"), request.get("environment_id")
        call.update(agent=agent, environment=environment)
        if not any(a["id"] == agent and a["archived_at"] is None for a in self.console_agents):
            return self._plain_error(handler, 404, "not_found_error", "agent: not found")
        if not any(e["id"] == environment and e["archived_at"] is None for e in self.console_environments):
            return self._plain_error(handler, 404, "not_found_error", "environment: not found")
        with self.console_cond:
            self.sessions_made += 1
            sid = "sesn_%012d" % self.sessions_made
            self.sessions[sid] = {"log": [], "subscribers": 0, "interrupted": False, "ids": 0,
                                  "turn_lock": threading.Lock()}
        return handler._json(200, {"id": sid, "type": "session", "agent": agent, "environment_id": environment,
                                   "status": "idle"})

    def _console_events(self, handler, sid, body, call):
        with self.console_cond:
            sess = self.sessions.get(sid)
        if sess is None:
            return self._plain_error(handler, 404, "not_found_error", "session: not found")
        request = self._console_body(body)
        events = request.get("events") if request else None
        if not isinstance(events, list) or not events or not all(isinstance(e, dict) for e in events):
            return self._plain_error(handler, 400, "invalid_request_error", "events: at least one event is required")
        texts, briefings, earlier = [], [], []
        for event in events:
            if event.get("type") == "user.interrupt":
                with self.console_cond:
                    sess["interrupted"] = True
            elif event.get("type") == "user.message":
                text = "".join(b.get("text", "") for b in event.get("content") or [] if b.get("type") == "text")
                # Aether may put a briefing (who the bot is) and the earlier messages before what the person wrote.
                # The reply answers only the person's words; the other two are kept for the tests to look at.
                for tag, found in (("aether_briefing", briefings), ("aether_earlier", earlier)):
                    opening, closing = "<%s>" % tag, "</%s>" % tag
                    if text.startswith(opening) and closing in text:
                        stop = text.index(closing) + len(closing)
                        found.append(text[:stop])
                        text = text[stop:].lstrip("\n")
                texts.append(text)
                threading.Thread(target=self._console_turn, args=(sid, text), daemon=True).start()
        call.update(session=sid, events=[e.get("type") for e in events], texts=texts, briefings=briefings,
                    earlier=earlier)
        return handler._json(200, {"events": events})

    def _console_next(self, sid):
        with self.console_cond:
            sess = self.sessions[sid]
            sess["ids"] += 1
            return "sevt_%06d" % sess["ids"]

    def _console_add(self, sid, event):
        """Appends an event to the session's log and wakes the streams. Events other than previews get an id."""
        with self.console_cond:
            if event["type"] not in ("event_start", "event_delta") and "id" not in event:
                event["id"] = self._console_next(sid)
            self.sessions[sid]["log"].append(event)
            self.console_cond.notify_all()

    def _console_turn(self, sid, text):
        """One turn: the echo of the message, then the reply in the order the Console sends it (previews, the buffered
        message, the end). A stream has no replay, so the turn waits up to 5 s for a stream to be open first."""
        sess = self.sessions[sid]
        with sess["turn_lock"]:
            with self.console_cond:
                deadline = time.time() + 5
                while sess["subscribers"] == 0 and time.time() < deadline:
                    self.console_cond.wait(0.05)
                sess["interrupted"] = False
            self._console_add(sid, {"type": "user.message", "content": [{"type": "text", "text": text}]})
            self._console_add(sid, {"type": "session.status_running"})
            self._console_add(sid, {"type": "span.model_request_start"})
            reply = "You said: %s." % text[:200]
            message_id = self._console_next(sid)
            self._console_add(sid, {"type": "event_start", "event": {"type": "agent.message", "id": message_id}})
            sent = ""
            for i in range(0, len(reply), 5):
                if sess["interrupted"]:
                    break
                piece = reply[i : i + 5]
                sent += piece
                self._console_add(sid, {"type": "event_delta", "event_id": message_id,
                                        "delta": {"type": "content_delta", "index": 0,
                                                  "content": {"type": "text", "text": piece}}})
                time.sleep(self.delay)
            self._console_add(sid, {"type": "agent.message", "id": message_id,
                                    "content": [{"type": "text", "text": sent}]})
            self._console_add(sid, {"type": "span.model_request_end"})
            self._console_add(sid, {"type": "session.status_idle", "stop_reason": {"type": "end_turn"}})

    def _console_stream(self, handler, sid, query, call):
        with self.console_cond:
            sess = self.sessions.get(sid)
            if sess is not None:
                cursor = len(sess["log"])  # no replay: the stream gets what comes after it opens
                sess["subscribers"] += 1
                self.console_cond.notify_all()
        if sess is None:
            return self._plain_error(handler, 404, "not_found_error", "session: not found")
        deltas = "agent.message" in parse_qs(query).get("event_deltas[]", [])
        call.update(session=sid, deltas=deltas)
        handler.send_response(200)
        handler.send_header("Content-Type", "text/event-stream; charset=utf-8")
        handler.send_header("Transfer-Encoding", "chunked")
        handler.send_header("Connection", "close")
        handler.end_headers()
        attached = True
        try:
            while True:
                with self.console_cond:
                    while cursor >= len(sess["log"]):
                        self.console_cond.wait(1.0)
                    batch = sess["log"][cursor:]
                    cursor = len(sess["log"])
                for event in batch:
                    if event["type"] in ("event_start", "event_delta") and not deltas:
                        continue  # previews go only to a connection that asked for them
                    ended = event["type"] in ("session.status_idle", "session.status_terminated")
                    if ended and attached:
                        attached = False  # detach before the end is sent, so the next turn never meets this stream
                        with self.console_cond:
                            sess["subscribers"] -= 1
                    text = "event: %s\ndata: %s\n\n" % (event["type"], json.dumps(event, ensure_ascii=False))
                    chunk = text.encode("utf-8")
                    handler.wfile.write(b"%X\r\n" % len(chunk) + chunk + b"\r\n")
                    handler.wfile.flush()
                    if ended:
                        handler.wfile.write(b"0\r\n\r\n")
                        handler.wfile.flush()
                        return
        finally:
            if attached:
                with self.console_cond:
                    sess["subscribers"] -= 1


if __name__ == "__main__":
    # Standalone: print the address and serve until killed (used by the UI check).
    fake = FakeAnthropic(delay=0.03)
    print(fake.url, flush=True)
    while True:
        time.sleep(3600)
