"""A stand-in for the Anthropic Messages API on 127.0.0.1, for the API tests and the UI check.

Nothing here talks to the real API. A key is never recorded, only its length.
Markers in the last user message choose the behaviour:
  [long]        80 pieces with a short pause between them (for Stop)
  [markdown]    a reply that uses every Markdown feature the page renders
  [thinking]    a thinking block before the text (it must not show)
  [hold]        waits until release() before answering
  [utf8]        multi-byte characters split across network chunks
  [error-X]     X = auth, forbidden, model, rate, large, bad, server, overloaded
  [flaky]       529 the first time, then a normal reply
  [midstream]   starts a reply, then sends an error event
  [drop]        starts a reply, then cuts the connection
  [max-tokens]  stops with stop_reason max_tokens
  [refusal]     stop_reason refusal and no text
  [todos]       a reply that ends with a <todos> block (to-do list), in 5-character pieces
  [todos-split] the same, one character at a time
  [todos-more]  a second list: keeps one task, changes the rest
  [todos-clear] an empty <todos> block
  [todos-open]  a block that is never closed
  [todos-mid]   text, a block, then more text
  [todos-only]  a reply that is nothing but a block
  [todos-inline] mentions <todos> inside a sentence (it must stay visible)
  [todos-long]  a closed block, then a long reply (for Stop after the list was sent)
  [todos-open-long] a block that stays open while a long list keeps coming (for Stop inside a block)
"Plan a small app..." gets a sample build answer (the README picture). Anything else
answers "You said: <text>." A key containing "reject" gets 401.
"""
import json
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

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
"""

TODO_TEXT = "Here is the plan.\n\n<todos>\n- [ ] Draw the board\n- [ ] Pick a colour\n- [x] Read the rules\n</todos>"
TODO_MORE = "Done with the first one.\n<todos>\n- [x] Draw the board\n- [ ] Pick a colour\n- [ ] Show the score\n</todos>"
TODO_OPEN = "Starting.\n<todos>\n- [ ] One\n- [ ] Two"
TODO_MID = "Before.\n<todos>\n- [ ] Middle task\n</todos>\nAfter."
TODO_ONLY = "<todos>\n- [ ] Only task\n</todos>"
TODO_INLINE = "Use the <todos> tag to keep a list, like <todos>this</todos> in a sentence."
TODO_CLEAR = "Cleared.\n<todos></todos>"

UTF8_TEXT ="Café 東京 — rocket \U0001F680 and family \U0001F468‍\U0001F469‍\U0001F467 done."

ERRORS = {
    "auth": (401, "authentication_error", "invalid x-api-key"),
    "forbidden": (403, "permission_error", "no access"),
    "model": (404, "not_found_error", "model: not found"),
    "rate": (429, "rate_limit_error", "slow down"),
    "large": (413, "request_too_large", "too large"),
    "bad": (400, "invalid_request_error", "messages: something is wrong"),
    "server": (500, "api_error", "internal"),
    "overloaded": (529, "overloaded_error", "overloaded"),
}


def _text_of(message):
    content = message.get("content")
    if isinstance(content, str):
        return content
    return " ".join(b.get("text", "") for b in content if b.get("type") == "text")


class FakeAnthropic:
    def __init__(self, delay=0.01):
        self.delay = delay
        self.calls = []
        self.flaky_seen = set()
        self.hold = threading.Event()
        self.lock = threading.Lock()
        fake = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def do_POST(self):
                self.close_connection = True
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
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
        }
        with self.lock:
            self.calls.append(call)
        text = call["text"]
        # The app joins an unanswered message with the next one: act on the newest words only.
        newest = ([b.get("text", "") for b in blocks if b.get("type") == "text"
                   and not b.get("text", "").startswith("[image ")] or [text])[-1]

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
        if not call["stream"]:
            return handler._json(
                200,
                {"id": "msg_ping", "type": "message", "role": "assistant", "content": [{"type": "text", "text": "OK"}],
                 "model": body.get("model"), "stop_reason": "max_tokens", "usage": {"input_tokens": 8, "output_tokens": 1}},
            )
        if "[hold]" in newest:
            self.hold.wait(60)
        self._stream(handler, body, text, newest)

    def _error(self, handler, name):
        status, kind, message = ERRORS[name]
        extra = {"retry-after": "0"} if status in (429, 500, 529) else None
        handler._json(status, {"type": "error", "error": {"type": kind, "message": message}}, extra)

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
        index = 0
        if "[thinking]" in newest:
            event("content_block_start", {"type": "content_block_start", "index": 0,
                                          "content_block": {"type": "thinking", "thinking": ""}})
            event("content_block_delta", {"type": "content_block_delta", "index": 0,
                                          "delta": {"type": "thinking_delta", "thinking": "SECRET-THOUGHT"}})
            event("content_block_stop", {"type": "content_block_stop", "index": 0})
            index = 1
        event("content_block_start", {"type": "content_block_start", "index": index,
                                      "content_block": {"type": "text", "text": ""}})
        event("ping", {"type": "ping"})

        if "[midstream]" in newest:
            delta("Partial before the error. ", index)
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
        if "[long]" in newest:
            pieces = ["Part %02d of a long reply. " % i for i in range(80)]
        elif "[markdown]" in newest:
            pieces = [MARKDOWN[i : i + 17] for i in range(0, len(MARKDOWN), 17)]
        elif newest.startswith("Plan a small app"):  # the first suggestion button
            pieces = [DEMO[i : i + 6] for i in range(0, len(DEMO), 6)]
        elif "[utf8]" in newest:
            pieces = [UTF8_TEXT]
        elif "[todos-open-long]" in newest:
            pieces = ["Starting.\n", "<todos>\n", "- [ ] One\n"] + ["- [ ] Task %02d\n" % i for i in range(80)]
        elif "[todos-long]" in newest:
            pieces = [TODO_TEXT[i : i + 5] for i in range(0, len(TODO_TEXT), 5)]
            pieces += ["\nPart %02d of a long reply. " % i for i in range(80)]
        elif "[todos-split]" in newest:
            pieces = list(TODO_TEXT)
        elif "[todos-more]" in newest:
            pieces = [TODO_MORE[i : i + 5] for i in range(0, len(TODO_MORE), 5)]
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


if __name__ == "__main__":
    # Standalone: print the address and serve until killed (used by the UI check).
    fake = FakeAnthropic(delay=0.03)
    print(fake.url, flush=True)
    while True:
        time.sleep(3600)
