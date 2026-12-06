"""A stand-in for Ollama on 127.0.0.1, for the API tests and the UI check.

Nothing here runs a model. Aether is pointed at it with AETHER_OLLAMA_BASE.

    ollama = FakeOllama()         # FakeOllama(port=n) listens on one chosen port instead of any free one
    ollama.url                    # http://127.0.0.1:port
    ollama.models                 # installed models: [{"name": ..., "size": bytes}]
    ollama.calls                  # every /api/chat request, newest last
    ollama.pulls, .deleted, .unloaded, .aborted   # what Aether asked for, and how many replies it hung up on

Markers in the last user message choose what /api/chat does:
  [long]         80 pieces with a pause between them (for Stop)
  [hold]         silent until release() (a model that is still loading)
  [think]        <think> text split at awkward places, then the answer
  [todos]        a reply with a <todos> block, in small pieces
  [todos-more]   a second list that keeps one task and changes the rest
  [todos-clear]  an empty <todos> block
  [next]         a reply that ends with a <next> block (buttons), in small pieces
  [memory]       500: the model needs more memory than there is
  [midstream]    a piece, then an error line (the runner crashed)
  [drop]         a piece, then the connection is cut
  [length]       stops because the reply was too long
Names containing "huge" start a download of 40 GB, "missing" is refused as unknown, "slow" is slow.
"""
import json
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

THINK_PIECES = ["<thi", "nk>SECRET", "-THOUGHT</th", "ink>\n\n", "The answer ", "is 42."]
TODO_TEXT = "Here is the plan.\n\n<todos>\n- [ ] Draw the board\n- [ ] Pick a colour\n- [x] Read the rules\n</todos>"
TODO_MORE = "Done with the first one.\n<todos>\n- [x] Draw the board\n- [ ] Pick a colour\n- [ ] Show the score\n</todos>"
NEXT_TEXT = "Here is an answer.\n\n<next>\n- Show me an example\n- Make it harder\n- Explain it simply\n</next>"


def canonical(name):
    name = name.lower()
    return name if ":" in name.rsplit("/", 1)[-1] else name + ":latest"


def _text_of(message):
    content = message.get("content")
    return content if isinstance(content, str) else " ".join(b.get("text", "") for b in content)


class FakeOllama:
    def __init__(self, models=None, delay=0.01, pull_delay=0.03, port=0):
        self.models = [dict(m) for m in (models if models is not None else [{"name": "qwen3:4b", "size": 2497293918}])]
        self.loaded = []
        self.calls = []
        self.pulls = []
        self.deleted = []
        self.unloaded = []
        self.aborted = 0
        self.delay = delay
        self.pull_delay = pull_delay
        self.version = "0.9.6"
        self.hold = threading.Event()
        self.lock = threading.Lock()
        fake = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def _body(self):
                return json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")

            def do_GET(self):
                self.close_connection = True
                if self.path == "/api/version":
                    return self._json(200, {"version": fake.version})
                if self.path == "/api/tags":
                    rows = []
                    for m in fake.models:  # any other field of a model (a cloud model's remote_host) is passed on as it is
                        row = {"name": m["name"], "model": m["name"], "size": m["size"], "digest": "abc"}
                        row.update({k: v for k, v in m.items() if k not in row})
                        rows.append(row)
                    return self._json(200, {"models": rows})
                if self.path == "/api/ps":
                    rows = [{"name": n, "model": n, "size": 3000000000, "expires_at": "2099-01-01T00:00:00Z"} for n in fake.loaded]
                    return self._json(200, {"models": rows})
                if self.path == "/__calls":
                    return self._json(200, fake.calls)
                if self.path == "/__release":
                    fake.release()
                    return self._json(200, {})
                self._json(404, {"error": "not found"})

            def do_POST(self):
                self.close_connection = True
                body = self._body()
                if self.path == "/api/chat":
                    return fake._chat(self, body)
                if self.path == "/api/pull":
                    return fake._pull(self, body)
                if self.path == "/api/generate":
                    if body.get("keep_alive") == 0:
                        with fake.lock:
                            fake.unloaded.append(body.get("model"))
                            fake.loaded = [n for n in fake.loaded if canonical(n) != canonical(body.get("model", ""))]
                    return self._json(200, {"model": body.get("model"), "response": "", "done": True, "done_reason": "unload"})
                self._json(404, {"error": "not found"})

            def do_DELETE(self):
                self.close_connection = True
                body = self._body()
                name = body.get("model") or body.get("name") or ""
                with fake.lock:
                    found = [m for m in fake.models if canonical(m["name"]) == canonical(name)]
                    if not found:
                        return self._json(404, {"error": "model '%s' not found" % name})
                    fake.models = [m for m in fake.models if m not in found]
                    fake.deleted.append(name)
                self.send_response(200)
                self.send_header("Content-Length", "0")
                self.send_header("Connection", "close")
                self.end_headers()

            def _json(self, status, obj):
                data = json.dumps(obj).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(data)

        class Server(ThreadingHTTPServer):
            daemon_threads = True

            def handle_error(self, request, client_address):
                pass  # Aether hanging up (Stop) is expected

        self.server = Server(("127.0.0.1", port), Handler)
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

    def installed(self, name):
        return any(canonical(m["name"]) == canonical(name) for m in self.models)

    # ---------------------------------------------------------------- streaming helpers
    @staticmethod
    def _start_stream(handler):
        handler.send_response(200)
        handler.send_header("Content-Type", "application/x-ndjson")
        handler.send_header("Transfer-Encoding", "chunked")
        handler.send_header("Connection", "close")
        handler.end_headers()

    @staticmethod
    def _line(handler, obj):
        data = (json.dumps(obj, ensure_ascii=False) + "\n").encode("utf-8")
        handler.wfile.write(b"%X\r\n" % len(data) + data + b"\r\n")
        handler.wfile.flush()

    @staticmethod
    def _end(handler):
        handler.wfile.write(b"0\r\n\r\n")
        handler.wfile.flush()

    # ---------------------------------------------------------------- /api/chat
    def _chat(self, handler, body):
        messages = body.get("messages", [])
        last = messages[-1] if messages else {"content": ""}
        text = _text_of(last)
        call = {
            "model": body.get("model"),
            "stream": body.get("stream"),
            "think": body.get("think"),
            "options": body.get("options"),
            "keepAlive": body.get("keep_alive"),
            "roles": [m.get("role") for m in messages],
            "system": next((m["content"] for m in messages if m.get("role") == "system"), None),
            "text": text,
            "textsAll": " | ".join(_text_of(m) for m in messages if m.get("role") != "system"),
            "contentTypes": sorted({type(m.get("content")).__name__ for m in messages}),
        }
        with self.lock:
            self.calls.append(call)
            known = self.installed(body.get("model", ""))
        if not known:
            return handler._json(404, {"error": "model '%s' not found" % body.get("model")})
        if "[memory]" in text:
            return handler._json(500, {"error": "model requires more system memory (12.3 GiB) than is available (9.1 GiB)"})
        with self.lock:
            if canonical(body["model"]) not in [canonical(n) for n in self.loaded]:
                self.loaded.append(body["model"])
        if "[hold]" in text:
            self.hold.wait(60)

        self._start_stream(handler)
        model = body.get("model")

        def piece(content, pause=None):
            try:
                self._line(handler, {"model": model, "created_at": "2025-01-01T00:00:00Z",
                                     "message": {"role": "assistant", "content": content}, "done": False})
            except OSError:
                with self.lock:
                    self.aborted += 1
                raise
            time.sleep(self.delay if pause is None else pause)

        reason = "stop"
        try:
            if "[midstream]" in text:
                piece("Partial before the crash. ")
                self._line(handler, {"error": "llama runner process has terminated: exit status 2"})
                return self._end(handler)
            if "[drop]" in text:
                piece("Partial before the cut. ")
                time.sleep(0.2)
                handler.connection.shutdown(socket.SHUT_RDWR)
                return
            if "[long]" in text:
                for i in range(80):
                    piece("Part %02d of a long reply. " % i, 0.05)
            elif "[think]" in text:
                for p in THINK_PIECES:
                    piece(p)
            elif "[todos-more]" in text:
                for i in range(0, len(TODO_MORE), 4):
                    piece(TODO_MORE[i:i + 4], 0)
            elif "[todos-clear]" in text:
                for p in ("Cleared.\n", "<todos>", "</todos>"):
                    piece(p)
            elif "[todos]" in text:
                for i in range(0, len(TODO_TEXT), 4):
                    piece(TODO_TEXT[i:i + 4], 0)
            elif "[next]" in text:
                for i in range(0, len(NEXT_TEXT), 4):
                    piece(NEXT_TEXT[i:i + 4], 0)
            elif "[silent]" in text:
                pass  # ends at once: no word and no error
            elif "[length]" in text:
                piece("This reply was cut")
                reason = "length"
            else:
                for p in ("You said: ", (text or "(nothing)")[:200], "."):
                    piece(p)
            self._line(handler, {"model": model, "created_at": "2025-01-01T00:00:00Z",
                                 "message": {"role": "assistant", "content": ""}, "done": True, "done_reason": reason,
                                 "prompt_eval_count": 17, "eval_count": 9})
            self._end(handler)
        except OSError:
            pass  # the app went away

    # ---------------------------------------------------------------- /api/pull
    def _pull(self, handler, body):
        name = body.get("model") or body.get("name") or ""
        with self.lock:
            self.pulls.append(name)
        self._start_stream(handler)
        try:
            self._line(handler, {"status": "pulling manifest"})
            if "missing" in name:
                self._line(handler, {"error": "pull model manifest: file does not exist"})
                return self._end(handler)
            big_total = 40_000_000_000 if "huge" in name else 3_000_000
            small_total = 1_500
            steps = 1 if "huge" in name else 12
            pace = self.pull_delay * (6 if "slow" in name else 1)
            for i in range(1, steps + 1):
                self._line(handler, {"status": "pulling aaaa", "digest": "sha256:aaaa", "total": big_total,
                                     "completed": big_total * i // steps})
                if i == 1:
                    self._line(handler, {"status": "pulling bbbb", "digest": "sha256:bbbb", "total": small_total,
                                         "completed": small_total})
                time.sleep(pace)
            self._line(handler, {"status": "verifying sha256 digest"})
            self._line(handler, {"status": "writing manifest"})
            with self.lock:
                if not self.installed(name):
                    self.models.append({"name": name, "size": big_total})
            self._line(handler, {"status": "success"})
            self._end(handler)
        except OSError:
            with self.lock:
                self.aborted += 1


if __name__ == "__main__":
    # Standalone (the UI check): python fake_ollama.py [SECONDS_PER_DOWNLOAD_STEP]
    import sys

    fake = FakeOllama(delay=0.03, pull_delay=float(sys.argv[1]) if len(sys.argv) > 1 else 0.03)
    print(fake.url, flush=True)
    while True:
        time.sleep(3600)
