"""A stand-in for GitHub's releases API on 127.0.0.1, for the update tests.

Nothing here reaches GitHub. Aether is pointed at it with AETHER_UPDATE_BASE.

    gh = FakeGitHub()
    gh.publish("v1.2.3", exe_bytes)          # the "latest release" now has Aether.exe + Aether.exe.sha256
    gh.url                                   # http://127.0.0.1:port  (AETHER_UPDATE_BASE)

publish() options
  sha        "file"     a correct Aether.exe.sha256 asset (default)
             "digest"   no .sha256 asset, only GitHub's own "digest" field
             "both"     both, and they agree
             "split"    both, and they disagree
             "bad"      a .sha256 asset that is not the hash of the exe
             "other"    a .sha256 asset that names a different file
             "none"     no checksum at all
  exe_mode   "plain"    the exe is served directly (default)
             "redirect" 302 to another path on this server first
             "away"     302 to an address Aether must refuse
             "short"    the connection ends before the whole body arrives
  exe_url    override the exe's download address (for the refused-address test)
  draft, prerelease, assets (False: a release with no files yet), notes
publish_status(404) makes the releases call answer with that status instead.
gh.pace = 0.1 serves the exe slowly, 128 KB per 0.1 s, so a download can be watched (the UI check uses it).
"""
import hashlib
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

REPO = "Stormblazerplayz/Aether-Bot"


class FakeGitHub:
    def __init__(self):
        self.lock = threading.Lock()
        self.requests = []  # every path asked for, in order
        self.release = None
        self.files = {}  # path -> bytes
        self.exe_mode = "plain"
        self.api_status = 200
        self.pace = 0
        fake = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def reply(self, status, body, content_type="application/octet-stream", extra=None, length=None):
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body) if length is None else length))
                for name, value in (extra or {}).items():
                    self.send_header(name, value)
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(body)
                self.wfile.flush()
                self.close_connection = True

            def paced(self, data):
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Connection", "close")
                self.end_headers()
                for i in range(0, len(data), 128 * 1024):
                    self.wfile.write(data[i:i + 128 * 1024])
                    self.wfile.flush()
                    time.sleep(fake.pace)
                self.close_connection = True

            def do_GET(self):
                with fake.lock:
                    fake.requests.append(self.path)
                    release, api_status, mode = fake.release, fake.api_status, fake.exe_mode
                if self.path == "/repos/%s/releases/latest" % REPO:
                    if api_status != 200:
                        return self.reply(api_status, b'{"message":"nope"}', "application/json")
                    if release is None:
                        return self.reply(404, b'{"message":"Not Found"}', "application/json")
                    return self.reply(200, json.dumps(release).encode(), "application/json")
                if self.path.endswith("/Aether.exe") and self.path.startswith("/download/"):
                    if mode == "redirect":
                        return self.reply(302, b"", extra={"Location": "/blob" + self.path[len("/download"):]})
                    if mode == "away":
                        return self.reply(302, b"", extra={"Location": "http://127.0.0.1:1/Aether.exe"})
                    data = fake.files.get(self.path)
                    if data is None:
                        return self.reply(404, b"missing", "text/plain")
                    if mode == "short":
                        return self.reply(200, data[: len(data) // 2], length=len(data))
                    if fake.pace:
                        try:
                            return self.paced(data)
                        except OSError:
                            return None  # Aether went away
                    return self.reply(200, data)
                if self.path.startswith("/blob/"):
                    data = fake.files.get("/download" + self.path[len("/blob"):])
                    return self.reply(200, data) if data is not None else self.reply(404, b"missing", "text/plain")
                data = fake.files.get(self.path)
                if data is not None:
                    return self.reply(200, data)
                self.reply(404, b"missing", "text/plain")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.port = self.server.server_address[1]
        self.url = "http://127.0.0.1:%d" % self.port
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    def count(self, prefix=""):
        with self.lock:
            return len([p for p in self.requests if p.startswith(prefix)])

    def exe_downloads(self):
        """How many times Aether.exe itself was asked for (not its checksum)."""
        with self.lock:
            return len([p for p in self.requests if p.endswith("/Aether.exe")])

    def publish_status(self, status):
        with self.lock:
            self.api_status = status

    def publish(self, tag, exe=b"", sha="file", exe_mode="plain", exe_url=None, draft=False, prerelease=False,
                assets=True, notes="Fixes and polish.", html_url=None):
        base = "%s/download/%s" % (self.url, tag)
        digest = hashlib.sha256(exe).hexdigest()
        exe_asset = {
            "name": "Aether.exe",
            "browser_download_url": exe_url or base + "/Aether.exe",
            "size": len(exe),
        }
        sum_asset = {"name": "Aether.exe.sha256", "browser_download_url": base + "/Aether.exe.sha256", "size": 80}
        files = {"/download/%s/Aether.exe" % tag: exe}
        sum_text = "%s  Aether.exe\n" % digest
        if sha == "bad":
            sum_text = "%s  Aether.exe\n" % hashlib.sha256(exe + b"x").hexdigest()
        elif sha == "other":
            sum_text = "%s  Other.exe\n" % digest
        listed = [exe_asset]
        if sha in ("file", "both", "split", "bad", "other"):
            files["/download/%s/Aether.exe.sha256" % tag] = sum_text.encode()
            listed.append(sum_asset)
        if sha in ("digest", "both"):
            exe_asset["digest"] = "sha256:" + digest.upper()  # GitHub's format; Aether lowercases it
        if sha == "split":
            exe_asset["digest"] = "sha256:" + hashlib.sha256(exe + b"y").hexdigest()
        release = {
            "tag_name": tag,
            "name": "Aether " + tag,
            "draft": draft,
            "prerelease": prerelease,
            "body": notes,
            "html_url": html_url or "https://github.com/%s/releases/tag/%s" % (REPO, tag),
            "assets": listed if assets else [],
        }
        with self.lock:
            self.release = release
            self.files = files
            self.exe_mode = exe_mode
            self.api_status = 200


if __name__ == "__main__":
    # Standalone (the UI check): python fake_github.py [TAG [EXE_FILE [SECONDS_PER_128KB]]]
    # Serves one release, so the Updates tab has something to look at. With no arguments the release is
    # v99.0.0 with a few bytes that are not a program, so installing it fails at the start-up check.
    import sys

    tag = sys.argv[1] if len(sys.argv) > 1 else "v99.0.0"
    exe = open(sys.argv[2], "rb").read() if len(sys.argv) > 2 else b"MZ not a program"
    fake = FakeGitHub()
    fake.pace = float(sys.argv[3]) if len(sys.argv) > 3 else 0
    fake.publish(tag, exe, notes="Faster start-up and a brighter look.\nFixes a rare crash when closing the app.")
    print(fake.url, flush=True)
    while True:
        time.sleep(3600)
