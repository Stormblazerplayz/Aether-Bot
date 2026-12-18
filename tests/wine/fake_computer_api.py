"""A stand-in Messages API for upstream_computer_test.exe. Writes every request body to <out>/requests.jsonl.

A user message containing "[plain]" gets a one-line answer. One containing "[computer]" gets six tool calls (a
left_click, then five screenshots, each a member of Claude's computer toolset) and then "All done."
Usage: fake_computer_api.py PORT OUTDIR   (stops when OUTDIR/stop exists)
"""
import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT, OUT = int(sys.argv[1]), sys.argv[2]
LOCK = threading.Lock()


def first_text(body):
    c = body["messages"][0]["content"]
    return c if isinstance(c, str) else json.dumps(c)


def n_results(body):
    n = 0
    for m in body["messages"]:
        if m["role"] == "user" and isinstance(m["content"], list):
            n += sum(1 for b in m["content"] if b.get("type") == "tool_result")
    return n


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        with LOCK:
            with open(os.path.join(OUT, "requests.jsonl"), "a") as f:
                f.write(json.dumps(body) + "\n")
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Connection", "close")
        self.end_headers()

        def ev(name, obj):
            data = ("event: %s\ndata: %s\n\n" % (name, json.dumps(obj))).encode()
            self.wfile.write(b"%X\r\n" % len(data) + data + b"\r\n")
            self.wfile.flush()

        ev("message_start", {"type": "message_start", "message": {"id": "m", "type": "message", "role": "assistant", "content": [],
                             "model": "x", "stop_reason": None, "usage": {"input_tokens": 5, "output_tokens": 1}}})
        step = n_results(body)
        if "[computer]" in first_text(body) and step < 6:
            if step == 0:
                block = {"type": "tool_use", "id": "toolu_0", "name": "left_click", "toolset_name": "computer", "input": {}}
                pieces = ['{"coordinate": [5, ', '6]}']
            else:
                block = {"type": "tool_use", "id": "toolu_%d" % step, "name": "screenshot", "toolset_name": "computer", "input": {}}
                pieces = ["{}"]
            ev("content_block_start", {"type": "content_block_start", "index": 0, "content_block": block})
            for p in pieces:
                ev("content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "input_json_delta", "partial_json": p}})
            ev("content_block_stop", {"type": "content_block_stop", "index": 0})
            ev("message_delta", {"type": "message_delta", "delta": {"stop_reason": "tool_use"}, "usage": {"output_tokens": 9}})
        else:
            text = "All done." if "[computer]" in first_text(body) else "plain answer"
            ev("content_block_start", {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}})
            ev("content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": text}})
            ev("content_block_stop", {"type": "content_block_stop", "index": 0})
            ev("message_delta", {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 3}})
        ev("message_stop", {"type": "message_stop"})
        self.wfile.write(b"0\r\n\r\n")


srv = ThreadingHTTPServer(("127.0.0.1", PORT), H)
srv.timeout = 0.5
while not os.path.exists(os.path.join(OUT, "stop")):
    srv.handle_request()
