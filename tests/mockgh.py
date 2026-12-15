# a stand-in for GitHub's contents API, for the app's tests: raw reads, JSON reads with a sha, writes checked by sha;
# POSTs (workflow dispatches) logged with their body. A file named .fail-put in the library makes every PUT fail (500).
# GitHub's runs, only while the library holds a .runs.json (tests/status_spec.mjs writes it; without it: 404, as ever):
#   {"offset": ms,                        the page's clock less this one, for created_at
#    "old": {"feed.yml": {"event", "conclusion", "ago": s}},        the run before, finished long ago
#    "fail": {"runs": 500, "jobs": 403},  these questions answered with an error
#    "feed.yml": RUN, "picks.yml": RUN}   what a dispatch of it starts (a dispatch without one is only logged)
#   RUN: {"delay": ms until GitHub lists it, "queue": ms until its job starts, "steps": [[name, ms], ...],
#         "conclusion": "success", "files": {"feed.json": ".next/feed.json"}, "filesAfter": steps done when they are put
#         in (all of them), "then": {"workflow": "picks.yml", ...RUN}}        (then: the run that follows its end, a workflow_run)
#   Logged: GET lines for these questions, and RUN <time, ms> <workflow> <id> listed|started|step k/n|files|<conclusion>.
#   python3 mockgh.py PORT SITE LIB   (the site's files at /, the library under /api/repos/<owner>/<repo>/contents/)
import base64, hashlib, http.server, json, os, socketserver, sys, threading, time, datetime
PORT, SITE, LIB = int(sys.argv[1]), sys.argv[2], sys.argv[3]
lock = threading.Lock()
def sha_of(b): return hashlib.sha1(b).hexdigest()
RUNS, rlock, ids, ticking = [], threading.RLock(), [5000], [False]
def script():
    try: return json.load(open(os.path.join(LIB, ".runs.json")))
    except (OSError, ValueError): return None
def new_run(wf, spec, event, at, offset):        # (ids only ever grow, over all the workflows, as GitHub's do)
    ids[0] += 7
    r = {"wf": wf, "spec": spec, "event": event, "id": ids[0], "listed": at + spec.get("delay", 0) / 1000, "offset": offset, "told": set()}
    r["start"] = r["listed"] + spec.get("queue", 0) / 1000
    t, r["ends"] = r["start"], []
    for s in spec["steps"]: t += s[1] / 1000; r["ends"].append(t)
    r["end"] = t
    RUNS.append(r)
def steps_done(r, now): return sum(1 for e in r["ends"] if e <= now)
def settle():                                    # what has happened by now: files put in, the run that follows begun
    with rlock:
        now = time.time()
        for r in list(RUNS):
            def tell(what, at):
                if what in r["told"]: return False
                r["told"].add(what); print("RUN", int(at * 1000), r["wf"], r["id"], what, flush=True); return True
            n, k = len(r["ends"]), steps_done(r, now)
            if now >= r["listed"]: tell("listed", r["listed"])
            if now >= r["start"]: tell("started", r["start"])
            for i in range(k): tell("step %d/%d" % (i + 1, n), r["ends"][i])
            if k >= r["spec"].get("filesAfter", n) and "files" not in r["told"] and r["spec"].get("files"):
                with lock:
                    for name, src in r["spec"]["files"].items():
                        f = os.path.join(LIB, name); b = open(os.path.join(LIB, src), "rb").read()
                        open(f + ".tmp", "wb").write(b); os.replace(f + ".tmp", f)
                tell("files", time.time())
            if now >= r["end"] and tell(r["spec"].get("conclusion", "success"), r["end"]) and r["spec"].get("then"):
                new_run(r["spec"]["then"]["workflow"], r["spec"]["then"], "workflow_run", r["end"], r["offset"])
def tick():
    while True: settle(); time.sleep(0.04)
def stamp(t, offset): return datetime.datetime.fromtimestamp(t + offset / 1000, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
def actions_get(path):                           # (code, answer) for GitHub's two questions about runs; None: not one of them
    sc = script()
    if sc is None: return None
    p = path.split("?")[0].rstrip("/").split("/actions/", 1)[1].split("/")
    now = time.time(); settle()
    if len(p) == 3 and p[0] == "workflows" and p[2] == "runs":
        bad = (sc.get("fail") or {}).get("runs")
        if bad: return bad, {"message": "failing on purpose"}
        with rlock:
            runs = [{"id": r["id"], "status": "completed" if now >= r["end"] else "in_progress" if now >= r["start"] else "queued",
                     "conclusion": r["spec"].get("conclusion", "success") if now >= r["end"] else None, "event": r["event"],
                     "created_at": stamp(r["listed"], r["offset"])} for r in RUNS if r["wf"] == p[1] and now >= r["listed"]][::-1]
        old = (sc.get("old") or {}).get(p[1])
        if old: runs.append({"id": 4000 + sorted(sc["old"]).index(p[1]), "status": "completed", "conclusion": old.get("conclusion", "success"),
                             "event": old.get("event", "schedule"), "created_at": stamp(now - old.get("ago", 36000), sc.get("offset", 0))})
        return 200, {"total_count": len(runs), "workflow_runs": runs[:1] if "per_page=1" in path.replace("&", "?").split("?") else runs}
    if len(p) == 3 and p[0] == "runs" and p[2] == "jobs":
        bad = (sc.get("fail") or {}).get("jobs")
        if bad: return bad, {"message": "failing on purpose"}
        with rlock: r = next((r for r in RUNS if str(r["id"]) == p[1]), None)
        if not r:                                # (an old run: all done)
            if not p[1].startswith("400"): return 404, {"message": "Not Found"}
            return 200, {"total_count": 1, "jobs": [{"status": "completed", "steps": [{"name": x, "status": "completed", "conclusion": "success", "number": i + 1}
                                                                                      for i, x in enumerate(["Set up job", "Run", "Complete job"])]}]}
        k, ok = steps_done(r, now), r["spec"].get("conclusion", "success") == "success"
        n = len(r["ends"])
        steps = [{"name": s[0], "status": "completed" if i < k else "in_progress" if i == k else "queued",
                  "conclusion": ("success" if ok or i < n - 1 else r["spec"]["conclusion"]) if i < k else None, "number": i + 1}
                 for i, s in enumerate(r["spec"]["steps"])] if now >= r["start"] else []
        return 200, {"total_count": 1, "jobs": [{"status": "completed" if k == n else "in_progress" if now >= r["start"] else "queued", "steps": steps}]}
    return None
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
        a = actions_get(self.path) if "/actions/" in self.path else None
        if a: print("GET", self.path, a[0], flush=True); return self.reply(a[0], json.dumps(a[1]).encode())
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
        print("POST", self.path, b, flush=True)
        wf = self.path.split("?")[0].split("/actions/workflows/", 1)[-1].split("/")
        sc = script() if len(wf) == 2 and wf[1] == "dispatches" else None
        if sc and sc.get(wf[0]):
            with rlock:
                new_run(wf[0], sc[wf[0]], "workflow_dispatch", time.time(), sc.get("offset", 0))
                if not ticking[0]: ticking[0] = True; threading.Thread(target=tick, daemon=True).start()
        self.reply(204)
    def log_message(self, *a): pass
class T(socketserver.ThreadingMixIn, http.server.HTTPServer): daemon_threads = True
T(("127.0.0.1", PORT), H).serve_forever()
