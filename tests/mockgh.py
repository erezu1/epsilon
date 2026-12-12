# a stand-in for GitHub's contents API, for the app's tests: raw reads, JSON reads with a sha, writes checked by sha;
# POSTs (workflow dispatches) logged with their body. A file named .fail-put in the library makes every PUT fail (500).
#   python3 mockgh.py PORT SITE LIB   (the site's files at /, the library under /api/repos/<owner>/<repo>/contents/)
import base64, hashlib, http.server, json, os, socketserver, sys, threading, time, datetime
PORT, SITE, LIB = int(sys.argv[1]), sys.argv[2], sys.argv[3]
lock = threading.Lock()
def sha_of(b): return hashlib.sha1(b).hexdigest()
class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k): super().__init__(*a, directory=SITE, **k)
    def end_headers(self):
        self.send_header("Cache-Control", "no-store"); self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "*"); self.send_header("Access-Control-Allow-Methods", "*"); super().end_headers()
    def do_OPTIONS(self): self.send_response(204); self.end_headers()
    def reply(self, code, body=b"", ctype="application/json"):
        self.send_response(code); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def target(self):
        p = self.path.split("?")[0]
        return os.path.join(LIB, p.split("/contents/", 1)[1]) if "/contents/" in p else None
    def do_GET(self):
        if not self.path.startswith("/api/"): return super().do_GET()
        f = self.target()
        if not f or not os.path.isfile(f): return self.reply(404, b'{"message":"Not Found"}')
        b = open(f, "rb").read()
        if "raw" in (self.headers.get("Accept") or ""): return self.reply(200, b)
        self.reply(200, json.dumps({"content": base64.b64encode(b).decode(), "sha": sha_of(b)}).encode())
    def do_PUT(self):
        f = self.target(); n = int(self.headers.get("Content-Length") or 0); body = json.loads(self.rfile.read(n) or b"{}")
        if not f: return self.reply(404, b'{"message":"Not Found"}')
        if os.path.exists(os.path.join(LIB, ".fail-put")):
            print("PUTFAIL", f[len(LIB):], body.get("message"), flush=True); return self.reply(500, b'{"message":"failing on purpose"}')
        with lock:
            have = open(f, "rb").read() if os.path.isfile(f) else None
            if have is not None and body.get("sha") != sha_of(have): return self.reply(409, b'{"message":"sha does not match"}')
            if have is None and body.get("sha"): return self.reply(409, b'{"message":"no such file"}')
            data = base64.b64decode(body["content"]); os.makedirs(os.path.dirname(f), exist_ok=True); open(f, "wb").write(data)
            print("PUT", f[len(LIB):], body.get("message"), len(data), flush=True)
        self.reply(200, json.dumps({"content": {"sha": sha_of(data)}}).encode())
    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0); b = self.rfile.read(n)
        try: b = json.dumps(json.loads(b or b"{}"), separators=(",", ":"))
        except Exception: b = b.decode("utf-8", "replace").replace("\n", " ")
        print("POST", self.path, b, flush=True); self.reply(204)
    def log_message(self, *a): pass
class T(socketserver.ThreadingMixIn, http.server.HTTPServer): daemon_threads = True
T(("127.0.0.1", PORT), H).serve_forever()
