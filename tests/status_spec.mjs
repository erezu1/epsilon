#!/usr/bin/env node
// Explore's status (how far today's papers and picks are), checked against its spec (docs/picks-design.md, S1-S6, the
// "Status" hooks, D12) and nothing else. Written from the document alone, not from the code; what the document does not
// name is found by visible text and roles (the round button by its label, messages by role="status").
//
//   node tests/status_spec.mjs <repo-dir> [--keep] [--only=<part of a scenario's name>]
//
// It builds a site from <repo-dir>, makes small libraries in a temporary folder (feed.json and picks.json made here, for
// the doc's own example: 67 new papers on Tuesday, December 15, 2026, INSPIRE having 62 of 111), serves each with
// tests/mockgh.py (its .runs.json plays GitHub's runs) and drives headless Chrome over its protocol, at 390x844 (touch)
// and 1400x900. The page's clock is set per case (2026-12-15 15:00 UTC unless said), its zone is Paris's, its language
// en-US. A recorder in the page notes, at every frame, the line, the room above the deck, the messages and the sheet.
// Prints "ok RULE what" / "FAIL RULE what: detail", lines "# ..." (what the document leaves open: told, not judged), and
// last "N ok, M FAIL"; exit code 1 on any FAIL. --keep leaves the temporary folder.
import {spawn, spawnSync} from "node:child_process";
import {AsyncLocalStorage} from "node:async_hooks";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import {fileURLToPath} from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const KEEP = argv.includes("--keep");
const ONLY = (argv.find(a => a.startsWith("--only=")) || "").slice(7);
const REPO = path.resolve(argv.find(a => !a.startsWith("--")) || path.join(HERE, ".."));
const MOCK = path.join(HERE, "mockgh.py");
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PHONE = {width: 390, height: 844, mobile: true, name: "390"};
const DESK = {width: 1400, height: 900, mobile: false, name: "1400"};
const utc = s => Date.parse(s);
const NOW = utc("2026-12-15T15:00:00Z");

const sleep = ms => new Promise(r => setTimeout(r, ms));
const writeJ = (f, d) => { fs.mkdirSync(path.dirname(f), {recursive: true}); fs.writeFileSync(f + ".tmp", JSON.stringify(d, null, 1) + "\n"); fs.renameSync(f + ".tmp", f); };
const norm = s => String(s == null ? "" : s).replace(/[    ]/g, " ").replace(/[‘’ʼ]/g, "'").replace(/\s+/g, " ").trim();
const bare = s => norm(s).replace(/ /g, "");                       // (words, whatever elements they are in)
const says = (t, want) => bare(t).includes(bare(want));

// ------------------------------------------------------------------ results (a scenario's lines kept together)
let nOk = 0, nFail = 0;
const failed = [], out = new AsyncLocalStorage();
const print = s => { const b = out.getStore(); if (b) b.push(s); else console.log(s); };
function ok(rule, what) { nOk++; print(`ok ${rule} ${what}`); }
function fail(rule, what, detail) { nFail++; failed.push(rule); print(`FAIL ${rule} ${what}: ${detail}`); }
// fn returns true (passed) or a string saying what was wrong; a throw is a FAIL with its message
async function check(rule, what, fn) {
  try {
    const r = await fn();
    if (r === true) ok(rule, what); else fail(rule, what, typeof r === "string" ? r : "got " + JSON.stringify(r));
  } catch (e) { fail(rule, what, String((e && e.message) || e).split("\n")[0]); }
}
const note = s => print("# " + s);
const eq = (got, want) => (got === want ? true : `"${got}", not "${want}"`);

// ------------------------------------------------------------------ the lists
const AB = "We study a simple model in some detail, and find that its behavior at strong coupling follows from its symmetries. " +
  "The argument uses only the spectrum and the fusion rules, and it extends to the cases with a boundary. We compare with the known results " +
  "where they exist, and comment on the cases where they do not, which include the one that motivated the work.";
const idsOf = (day, n, lead = 9) => Array.from({length: n}, (_, i) => day.slice(2, 4) + day.slice(5, 7) + "." + lead + day.slice(8, 10) + String(i + 1).padStart(2, "0"));
const card = (id, i, type = "new") => { const t = `Paper ${i + 1} of the test, ${id}`;
  return {title: t, titleHtml: t, authors: ["Ada Test", "Ben Example"], abstract: AB, abstractHtml: AB, type, category: "hep-th"}; };
function feedOf(days, updated, checked) {                        // days: [["2026-12-15", 67], ...], newest first
  const f = {updated, checked, categories: ["hep-th"], crossLists: false, math: {cache: "", css: ""},
    items: days.flatMap(([d, n]) => idsOf(d, n).map((id, i) => Object.assign({id, announced: d}, card(id, i))))};
  if (!checked) delete f.checked;
  return f;
}
// a day of picks.json: o = {n (picks), have, total, complete, inspire: false (none), first: ids put first}
function dayOf(day, o) {
  const picks = (o.first || []).concat(idsOf(day, o.n)).slice(0, o.n), all = idsOf(day, 67).concat(idsOf(day, 99, 8)).slice(0, Math.max(o.total || 50, o.n));
  const d = {day, complete: o.complete, picks, papers: {}, alerts: [], items: {}};
  if (o.inspire !== false) d.inspire = [o.have, o.total];
  [...new Set(picks.concat(all))].forEach(id => { const k = picks.indexOf(id);
    d.papers[id] = k < 0 ? {score: 0, level: 0, type: "new", why: []} : {score: 70 - k, level: 2, type: "new", why: [["topic", "string stars"]]}; });
  picks.forEach((id, i) => { d.items[id] = card(id, i); });
  return d;
}
const picksOf = (days, updated = "2026-12-15T10:05:00+00:00") => ({updated, days, learned: [], math: {cache: "", css: ""}});
const TUE = "2026-12-15", MON = "2026-12-14", FRI = "2026-12-11", THU = "2026-12-10";
const OLD = [[FRI, 12], [THU, 8]];
const IN = "2026-12-15T09:57:00+00:00", IN2 = "2026-12-15T15:02:00+00:00";      // (10:57 AM and 4:02 PM in Paris)
const feedTue = (at = IN) => feedOf([[TUE, 67], [MON, 10], ...OLD], at, at);
const feedMon = (at = IN, checked = at) => feedOf([[MON, 10], ...OLD], at, checked);
const pMon = {n: 3, have: 48, total: 50, complete: true}, pFri = {n: 2, have: 40, total: 45, complete: true};
const half = {n: 6, have: 62, total: 111, complete: false}, whole = {n: 6, have: 98, total: 111, complete: true};
const picksTue = (o, at) => picksOf([dayOf(TUE, o), dayOf(MON, pMon), dayOf(FRI, pFri)], at);
const picksMon = (o = pMon, at) => picksOf([dayOf(MON, o), dayOf(FRI, pFri)], at);
const LATER = "2026-12-15T15:04:00+00:00";

// ------------------------------------------------------------------ GitHub's runs (tests/mockgh.py, .runs.json)
const FEED_STEPS = ["Set up job", "TeX Live (looked up, so GitHub keeps it)", "Run actions/checkout@v4", "Run actions/checkout@v4", "MathJax", "Feed", "Post Run actions/checkout@v4", "Complete job"];
const PICK_STEPS = ["Set up job", "Run actions/checkout@v4", "Run actions/checkout@v4", "Due", "MathJax", "Picks", "Post Run actions/checkout@v4", "Complete job"];
const run = (names, ms, o = {}) => Object.assign({delay: 1800, queue: 600, steps: names.map(n => [n, ms])}, o);
const OLDRUNS = {"feed.yml": {event: "schedule", ago: 30000}, "picks.yml": {event: "schedule", ago: 3000}};

// ------------------------------------------------------------------ ports, processes, temporary files
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once("error", rej); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "status-spec-"));
const procs = [];
function cleanup() {
  for (const p of procs) { try { p.kill("SIGKILL"); } catch (e) {} }
  if (!KEEP) { try { fs.rmSync(TMP, {recursive: true, force: true, maxRetries: 5}); } catch (e) {} }
}
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(130));
let SITE, nLib = 0;
async function serve(name, {readonly = false} = {}) {            // a stand-in with a library of its own
  const port = await freePort(), dir = path.join(TMP, "lib-" + (++nLib) + "-" + name.replace(/\W+/g, "-"));
  let site = SITE;
  if (readonly) { site = dir; fs.cpSync(SITE, dir, {recursive: true}); } else fs.mkdirSync(dir);
  const p = spawn("python3", [MOCK, String(port), site, readonly ? path.join(TMP, "none") : dir], {stdio: ["ignore", "pipe", "pipe"]});
  procs.push(p);
  const srv = {port, lib: dir, log: [], origin: `http://127.0.0.1:${port}`, readonly, stop: () => p.kill("SIGKILL")};
  let buf = "";
  p.stdout.on("data", d => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { srv.log.push({t: Date.now(), line: buf.slice(0, i)}); buf = buf.slice(i + 1); } });
  p.stderr.on("data", d => fs.appendFileSync(path.join(TMP, `mock-${port}.err`), d));
  const end = Date.now() + 8000;
  while (true) { try { if ((await fetch(srv.origin + "/index.html")).ok) break; } catch (e) {} if (Date.now() > end) throw new Error("the stand-in did not start"); await sleep(60); }
  return srv;
}
// the library's files: o = {feed, picks (null: no file), next: {name: data} for the runs' files, runs (null: GitHub does not tell)}
function library(srv, o) {
  const w = (f, d) => writeJ(path.join(srv.lib, f), d);
  w("library.json", {papers: []}); w("reading.json", {papers: {}}); w("config.json", {categories: ["hep-th"], crossLists: false});
  w("taste.json", {me: "A.Test.1", perDay: [3], follow: [], mute: [], places: [], notable: 1, topics: ["string stars"], less: [], crossLists: true, alerts: true, forget: []});
  w("swipes.json", {});
  w("feed.json", o.feed);
  if (o.picks) w("picks.json", o.picks); else fs.rmSync(path.join(srv.lib, "picks.json"), {force: true});
  for (const n in o.next || {}) w(".next/" + n, o.next[n]);
  if (o.runs) w(".runs.json", Object.assign({offset: (o.clock || NOW) - Date.now(), old: OLDRUNS}, o.runs)); else fs.rmSync(path.join(srv.lib, ".runs.json"), {force: true});
}
const posts = (srv, wf, since = 0) => srv.log.filter(l => l.t >= since && l.line.startsWith("POST ") && l.line.includes("/actions/workflows/" + wf + "/dispatches"));
async function until(fn, ms, every = 60) { const end = Date.now() + ms; while (true) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await sleep(every); } }
// what GitHub's runs did, by the stand-in's clock: {feed: {listed, started, steps: [t...], files, end, n}, picks: ...}
function ghRuns(srv, since = 0) {
  const r = {};
  for (const {line} of srv.log) {
    const m = /^RUN (\d+) (\w+)\.yml (\d+) (.*)$/.exec(line);
    if (!m || +m[1] < since) continue;
    const t = +m[1], x = r[m[2]] && r[m[2]].id === m[3] ? r[m[2]] : (r[m[2]] = {id: m[3], steps: []}), s = /^step (\d+)\/(\d+)$/.exec(m[4]);
    if (s) { x.steps.push(t); x.n = +s[2]; } else if (/^(listed|started|files)$/.test(m[4])) x[m[4]] = t; else x.end = t;
  }
  return r;
}

// ------------------------------------------------------------------ Chrome over its protocol
class CDP {
  constructor(ws) { this.ws = ws; this.n = 0; this.pending = new Map(); }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("cannot connect to Chrome")); });
    const c = new CDP(ws);
    ws.onmessage = e => {
      const m = JSON.parse(typeof e.data === "string" ? e.data : Buffer.from(e.data).toString()), p = m.id && c.pending.get(m.id);
      if (!p) return;
      c.pending.delete(m.id); clearTimeout(p.t);
      if (m.error) p.rej(new Error(m.error.message)); else p.res(m.result);
    };
    return c;
  }
  send(method, params = {}, sessionId) {
    const id = ++this.n, msg = {id, method, params};
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.pending.delete(id); rej(new Error(method + " timed out")); }, 40000);
      this.pending.set(id, {res, rej, t});
      this.ws.send(JSON.stringify(msg));
    });
  }
}
let cdp;

// in the page, before the app's own scripts: helpers (window.__sst) and the recorder
function pageHelpers() {
  const H = window.__sst = {}, R = H.R = {frames: [], ev: [], msgs: [], sheet: [], track: null};
  const norm = H.norm = s => String(s == null ? "" : s).replace(/[    ]/g, " ").replace(/[‘’ʼ]/g, "'").replace(/\s+/g, " ").trim();
  const cs = getComputedStyle;
  H.opacity = el => { let o = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) o *= parseFloat(cs(e).opacity || "1"); return o; };
  H.shown = el => {
    if (!el || !el.isConnected) return false;
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) if (e.hidden || cs(e).display === "none") return false;
    if (cs(el).visibility === "hidden") return false;
    const r = el.getBoundingClientRect();
    return r.width >= 1 && r.height >= 1;
  };
  H.vis = el => H.shown(el) && H.opacity(el) > 0.05;
  H.rect = el => { const r = el.getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, x: r.left + r.width / 2, y: r.top + r.height / 2}; };
  H.words = el => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), a = []; for (let n; (n = w.nextNode());) a.push(n.data); return norm(a.join(" ")); };
  H.pane = () => document.querySelector('[data-pane="app:new"]') || document.body;
  H.deck = () => document.getElementById("picks-deck");
  H.first = () => H.deck() || document.getElementById("picks-done");
  H.scroller = el => {
    for (let e = el && el.parentElement; e; e = e.parentElement) if (/(auto|scroll)/.test(cs(e).overflowY) && e.scrollHeight > e.clientHeight + 1) return e;
    return document.scrollingElement;
  };
  // how much of it shows: its box cut by what clips it, up to the pane (a closed wrapper: 0)
  H.open = el => {
    if (!H.shown(el)) return 0;
    let {top, bottom} = el.getBoundingClientRect();
    const stop = H.pane();
    for (let e = el.parentElement; e && e !== stop; e = e.parentElement) if (cs(e).overflowY !== "visible") { const r = e.getBoundingClientRect(); top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom); }
    return Math.max(0, bottom - top);
  };
  H.el = () => document.getElementById("fit-status");
  H.line = () => { const l = H.el(); return l && H.open(l) >= 1 ? l : null; };
  H.barOf = root => { const b = root && [...root.querySelectorAll(".app-progress")].find(H.shown); return b || null; };
  H.bar = b => { if (!b) return null; const r = b.getBoundingClientRect(), f = b.firstElementChild, v = b.getAttribute("aria-valuenow");
    return {indet: b.classList.contains("indet"), val: v === null || v === "" ? null : +v, top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, fill: f ? Math.max(0, Math.min(r.right, f.getBoundingClientRect().right) - Math.max(r.left, f.getBoundingClientRect().left)) / r.width : null}; };
  // the room above the deck (or, without a deck, above the first row), from the top of the pane's content
  H.rows = () => [...H.pane().querySelectorAll('a[href*="arxiv.org/abs/"]')].filter(a => !a.closest("#picks-deck") && a.closest("li") && H.shown(a.closest("li"))).map(a => a.closest("li")).filter((x, i, l) => l.indexOf(x) === i);
  H.room = () => { const d = H.first(), p = H.pane(); if (!d || !H.shown(d)) return null; return d.getBoundingClientRect().top - p.getBoundingClientRect().top + p.scrollTop; };
  H.topCard = () => { const d = H.deck(), t = d && d.querySelector(".pick-card[data-top]"); return t && H.vis(t) ? t : null; };
  H.badge = () => { const b = [...document.querySelectorAll(".picks-badge")].find(H.vis); return b ? norm(b.textContent) : null; };
  H.round = () => document.querySelector('button[aria-label="Check arXiv for new papers"]');
  // messages: what has role status or alert, outside Explore's lists and the sheet, and is on the screen
  H.msg = () => {
    for (const e of document.querySelectorAll('[role="status"],[role="alert"]')) {
      if (H.pane().contains(e) || e.closest(".app-sheet") || !H.vis(e)) continue;
      const r = e.getBoundingClientRect();
      if (r.top > innerHeight - 12 || r.bottom < 4) continue;
      const c = e.cloneNode(true), btns = [...c.querySelectorAll("button")].map(b => norm(b.textContent) || b.getAttribute("aria-label"));
      c.querySelectorAll("button").forEach(b => b.remove());
      const text = H.words(c);
      if (text) return {text, btns};
    }
    return null;
  };
  H.sheetEl = () => [...document.querySelectorAll(".app-sheet")].find(s => { if (!H.vis(s)) return false; const r = s.getBoundingClientRect(); return r.top < innerHeight - 12 && s.getAttribute("aria-hidden") !== "true"; }) || null;
  H.sheet = () => {
    const s = H.sheetEl();
    if (!s) return null;
    const c = s.querySelector("[data-fs-check]"), steps = {};
    s.querySelectorAll(".fs-step[data-step]").forEach(x => { const b = H.bar(H.barOf(x)); steps[x.getAttribute("data-step")] = {mark: x.getAttribute("data-mark"), text: H.words(x), bar: b && {indet: b.indet, val: b.val}}; });
    const days = [...s.querySelectorAll("*")].map(e => norm(e.textContent)).filter(t => /^\S+, \S+ \d+$|^\S+, \d+\.? \S+$/.test(t));
    return {title: days[0] || null, order: Object.keys(steps), steps, btn: c && H.shown(c) ? {text: norm(c.textContent), off: !!c.disabled || c.getAttribute("aria-disabled") === "true"} : null};
  };
  // the recorder: every frame from the document's start
  const abs = ts => performance.timeOrigin + ts;
  const put = (list, t, v) => { const k = JSON.stringify(v), l = list[list.length - 1]; if (!l || l.k !== k) list.push({t, k, v}); };
  let n = 0;
  (function f() {
    requestAnimationFrame(ts => {
      const t = abs(ts);
      try {
        if (document.body && H.pane() !== document.body) {
          const l = H.line(), b = l && H.bar(H.barOf(l)), tx = l && l.querySelector(".fs-text"), room = H.room(), tc = H.topCard(), d = H.deck();
          let tr = null;
          if (R.track) { const e = R.track.isConnected ? R.track : H.rows().find(x => H.words(x).includes(R.trackId)); R.track = e || R.track; tr = e && e.isConnected ? e.getBoundingClientRect().top : null; }
          if (room !== null || l) R.frames.push([t, room, tr, H.pane().scrollTop]);
          put(R.ev, t, {state: l ? l.getAttribute("data-state") : null, text: tx ? norm(tx.textContent) : null, bar: b && {indet: b.indet, val: b.val}});
          put(R.card = R.card || [], t, tc && {id: tc.getAttribute("data-id"), x: Math.round(tc.getBoundingClientRect().left), y: Math.round(tc.getBoundingClientRect().top - d.getBoundingClientRect().top)});
          if (n % 3 === 0) put(R.msgs, t, H.msg());
          if (n % 5 === 0) put(R.sheet, t, H.sheet());
          n++;
        }
      } catch (e) { R.err = String(e && e.stack || e); }
      f();
    });
  })();
  // all about the line as it stands (for the checks of layout)
  H.look = () => {
    const el = H.el(), l = H.line(), pane = H.pane(), d = H.first(), v = {there: !!el, open: el ? H.open(el) : 0, deck: !!(H.deck() && H.vis(H.deck()))};
    const boxes = [];                                   // the pieces of text that show in Explore
    const w = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) {
      const p = n.parentElement;
      if (!n.data.trim() || (el && el.contains(n)) || !H.vis(p) || H.open(p) < 1) continue;
      const r = document.createRange(); r.selectNodeContents(n); const q = r.getBoundingClientRect();
      boxes.push({top: q.top, text: norm(n.data).slice(0, 40), deck: !!(d && d.contains(n))});
      if (boxes.length > 60) break;
    }
    const dTop = d && H.shown(d) ? d.getBoundingClientRect().top : null;
    v.aboveDeck = dTop === null ? [] : boxes.filter(b => !b.deck && b.top < dTop - 1).map(b => b.text);
    if (!l) return v;
    const r = l.getBoundingClientRect(), tx = l.querySelector(".fs-text"), tr = tx && tx.getBoundingClientRect();
    Object.assign(v, {state: l.getAttribute("data-state"), tag: l.tagName, inPane: pane.contains(l), rect: H.rect(l), text: tx ? norm(tx.textContent) : null, all: H.words(l), bar: H.bar(H.barOf(l)),
      aboveLine: boxes.filter(b => b.top < r.top - 1).map(b => b.text), deckTop: dTop, rowTop: H.rows()[0] ? H.rows()[0].getBoundingClientRect().top : null});
    const hit = (x, y) => { const e = document.elementFromPoint(x, y); return !!e && l.contains(e); };
    const mid = b => b && hit((b.left + b.right) / 2, (b.top + b.bottom) / 2);
    v.hits = {"its top edge": hit(r.left + r.width / 2, r.top + 2), "its text": tr ? mid(tr) : true, "its bar": v.bar ? mid(v.bar) : true};
    v.low = 0; while (v.low < r.height && !hit(r.left + r.width / 2, r.bottom - 1 - v.low)) v.low++;       // (px at its foot under what follows)
    if (tx) {
      const g = document.createRange(); g.selectNodeContents(tx);
      const lines = new Set([...g.getClientRects()].filter(q => q.width > 1).map(q => Math.round(q.top / 6)));
      v.lines = lines.size; v.cut = tx.scrollWidth > tx.clientWidth + 1 && cs(tx).display !== "inline" || g.getBoundingClientRect().right > r.right + 1;
      v.textRect = {left: tr.left, right: g.getBoundingClientRect().right, top: tr.top, bottom: tr.bottom};
    }
    const tw = document.createTreeWalker(l, NodeFilter.SHOW_TEXT);
    for (let n; (n = tw.nextNode());) if (/Details/.test(n.data)) {
      const g = document.createRange(); g.selectNodeContents(n); const q = g.getBoundingClientRect();
      const s = document.createElement("span"); s.style.color = "var(--link)"; pane.appendChild(s);
      v.details = {text: norm(n.data), left: q.left, right: q.right, top: q.top, bottom: q.bottom, color: cs(n.parentElement).color, link: cs(s).color, vis: H.vis(n.parentElement)};
      v.hits["\"Details\""] = mid(q);
      s.remove();
    }
    return v;
  };
  H.overflow = root => {
    const bad = [], vw = document.documentElement.clientWidth;
    const clipped = e => { for (let p = e.parentElement; p; p = p.parentElement) if (cs(p).overflowX !== "visible") { const r = p.getBoundingClientRect(); return r.left >= -1 && r.right <= vw + 1; } return false; };
    if (root) [root, ...root.querySelectorAll("*")].forEach(e => {
      if (bad.length > 4 || !H.vis(e)) return;
      const r = e.getBoundingClientRect();
      if ((r.right > vw + 1 || r.left < -1) && !clipped(e)) bad.push(e.tagName.toLowerCase() + "." + e.className + " " + Math.round(r.left) + ".." + Math.round(r.right));
      if (e.scrollWidth > e.clientWidth + 1 && /(auto|scroll)/.test(cs(e).overflowX) && !/nowrap|row/.test(e.className)) bad.push("scrolls sideways: " + e.tagName.toLowerCase() + "." + e.className);
    });
    if (document.documentElement.scrollWidth > vw + 1) bad.push("page scrollWidth " + document.documentElement.scrollWidth + " > " + vw);
    return bad;
  };
  H.time = ms => ["numeric", "2-digit"].map(h => new Date(ms).toLocaleTimeString(undefined, {hour: h, minute: "2-digit"}));
  H.day = d => new Date(d + "T12:00:00Z").toLocaleDateString(undefined, {weekday: "long", month: "long", day: "numeric", timeZone: "UTC"});
}

class Page {
  constructor(sid, ctx, srv, size) { Object.assign(this, {sid, ctx, srv, size}); }
  send(m, p) { return cdp.send(m, p, this.sid); }
  async eval(expr) {
    const r = await this.send("Runtime.evaluate", {expression: expr, awaitPromise: true, returnByValue: true});
    if (r.exceptionDetails) throw new Error("in the page: " + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    return r.result.value;
  }
  fn(f, ...args) { return this.eval(`(${f})(...${JSON.stringify(args)})`); }
  waitFor(f, args = [], ms = 5000, every = 80) { return until(async () => { try { return await this.fn(f, ...args); } catch (e) { return null; } }, ms, every); }
  // the page's clock: CLOCK now, and running
  async setClock(clock) {
    if (this.clockId) await this.send("Page.removeScriptToEvaluateOnNewDocument", {identifier: this.clockId});
    this.clockId = (await this.send("Page.addScriptToEvaluateOnNewDocument", {source: `(() => { const D = Date, S = ${clock - Date.now()};
      function F(...a) { if (!new.target) return new D(D.now() + S).toString(); return a.length ? new D(...a) : new D(D.now() + S); }
      F.prototype = D.prototype; F.now = () => D.now() + S; F.parse = D.parse; F.UTC = D.UTC;
      Object.defineProperty(F, "name", {value: "Date"}); window.Date = F; })();`})).identifier;
  }
  async load(url) {
    try { await this.eval("window.__old = 1"); } catch (e) {}
    await this.send("Page.navigate", {url});
    const r = await until(async () => { try { return await this.eval(`!window.__old && location.href !== "about:blank" && document.readyState === "complete"`); } catch (e) { return false; } }, 15000);
    if (!r) throw new Error("page did not load: " + url);
  }
  async explore() {                                     // the app on Explore, its lists drawn
    await this.load(this.srv.origin + "/?v=new");
    if (!(await this.waitFor(() => __sst.pane() !== document.body && __sst.rows().length > 0, [], 15000))) throw new Error("Explore did not show");
  }
  async tap(x, y) {
    if (this.size.mobile) return this.send("Input.synthesizeTapGesture", {x, y, gestureSourceType: "touch"});
    await this.send("Input.dispatchMouseEvent", {type: "mouseMoved", x, y});
    await this.send("Input.dispatchMouseEvent", {type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1});
    await this.send("Input.dispatchMouseEvent", {type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1});
  }
  async click(f, ...args) {                             // f gives the element, in the page
    const r = await this.fn(`(...a) => { const el = (${f})(...a); return el && __sst.shown(el) ? __sst.rect(el) : null; }`, ...args);
    if (!r) throw new Error("nothing to tap");
    await this.tap(r.x, r.y);
    return r;
  }
  rec() { return this.eval("(() => { const R = __sst.R; return {frames: R.frames, ev: R.ev.map(e => [e.t, e.v]), msgs: R.msgs.map(e => [e.t, e.v]), sheet: R.sheet.map(e => [e.t, e.v]), card: (R.card || []).map(e => [e.t, e.v]), err: R.err || null}; })()"); }
  async shot(name) { const r = await this.send("Page.captureScreenshot", {format: "png"}); fs.writeFileSync(path.join(TMP, name.replace(/\W+/g, "-") + ".png"), Buffer.from(r.data, "base64")); }
  async close() {                                       // (--keep: what the recorder saw, and the page as it was)
    if (KEEP) try { const n = path.basename(this.srv.lib) + "-page" + (this.srv.pages = (this.srv.pages || 0) + 1); writeJ(path.join(TMP, n + ".json"), await this.rec()); await this.shot(n); } catch (e) {}
    try { await cdp.send("Target.disposeBrowserContext", {browserContextId: this.ctx}); } catch (e) {} }
}
async function openPage(srv, size, o = {}) {
  const {browserContextId} = await cdp.send("Target.createBrowserContext", {disposeOnDetach: true});
  const {targetId} = await cdp.send("Target.createTarget", {url: "about:blank", browserContextId});
  const {sessionId} = await cdp.send("Target.attachToTarget", {targetId, flatten: true});
  const pg = new Page(sessionId, browserContextId, srv, size);
  await pg.send("Page.enable"); await pg.send("Runtime.enable");
  await pg.send("Emulation.setDeviceMetricsOverride", {width: size.width, height: size.height, deviceScaleFactor: size.mobile ? 3 : 1, mobile: size.mobile});
  await pg.send("Emulation.setTouchEmulationEnabled", size.mobile ? {enabled: true, maxTouchPoints: 5} : {enabled: false});
  await pg.send("Emulation.setFocusEmulationEnabled", {enabled: true});
  await pg.send("Emulation.setTimezoneOverride", {timezoneId: o.tz || "Europe/Paris"});
  await pg.send("Emulation.setLocaleOverride", {locale: o.locale || "en-US"});
  if (o.reduced) await pg.send("Emulation.setEmulatedMedia", {features: [{name: "prefers-reduced-motion", value: "reduce"}]});
  await pg.setClock(o.clock || NOW);
  await pg.send("Page.addScriptToEvaluateOnNewDocument", {source: `(${pageHelpers})();`});
  const prefs = srv.readonly ? {feedSeen: o.seen || FRI} : {repo: "x/y", token: "test-token", api: srv.origin + "/api", feedSeen: o.seen || FRI};
  await pg.load(srv.origin + "/__setup");
  await pg.eval(`localStorage.clear(); localStorage.setItem("l2m-app", ${JSON.stringify(JSON.stringify(prefs))}); true`);
  await pg.explore();
  return pg;
}

// ------------------------------------------------------------------ reading the recorder
// the line's states one after the other: [{state, t0, t1, evs}] (state null: no line)
function periods(rec, since = 0) {
  const a = [];
  rec.ev.forEach(([t, v], i) => {
    const t1 = i + 1 < rec.ev.length ? rec.ev[i + 1][0] : Infinity;
    if (t1 <= since) return;
    const l = a[a.length - 1];
    if (l && l.state === v.state) { l.t1 = t1; l.evs.push([t, v]); } else a.push({state: v.state, t0: Math.max(t, since), t1, evs: [[t, v]]});
  });
  return a;
}
const seq = ps => ps.map(p => p.state || "-").join(" ");
const said = (rec, since = 0) => rec.msgs.filter(([t, v]) => v && t >= since).map(([t, v]) => Object.assign({t}, v)).filter((m, i, l) => !i || l[i - 1].text !== m.text || m.t - l[i - 1].t > 1500);
// the moves of a height: [[t, h], ...] cut into moves (twelve still frames end one; one slow frame does not)
function moves(fr) {
  const a = []; let m = null;
  for (let i = 1; i < fr.length; i++) {
    if (fr[i][1] === null || fr[i - 1][1] === null) { m = null; continue; }
    if (Math.abs(fr[i][1] - fr[i - 1][1]) > 0.25) { if (!m || i - m.i1 > 12) a.push(m = {i0: i - 1, i1: i}); m.i1 = i; }
  }
  return a.map(m => ({f: fr.slice(m.i0, m.i1 + 1), h0: fr[m.i0][1], h1: fr[m.i1][1], t0: fr[m.i0][0], dur: fr[m.i1][0] - fr[m.i0][0], frames: m.i1 - m.i0, next: fr.slice(m.i1, m.i1 + 8)}));
}
// cubic-bezier(0.2, 0.8, 0.2, 1), the abstracts' curve
function bez(x) { if (x <= 0) return 0; if (x >= 1) return 1; let lo = 0, hi = 1; for (let i = 0; i < 24; i++) { const s = (lo + hi) / 2, X = 0.6 * s * (1 - s) ** 2 + 0.6 * s * s * (1 - s) + s ** 3; if (X < x) lo = s; else hi = s; } const s = (lo + hi) / 2; return 2.4 * s * (1 - s) ** 2 + 3 * s * s * (1 - s) + s ** 3; }
function fit(m) {                                        // the time (ms) that curve would take to make this move, and how far off it is
  const p = m.f.concat(m.next).map(([t, h]) => [t - m.t0, (h - m.h0) / (m.h1 - m.h0)]);
  let best = {rms: 9};
  for (let T = 60; T <= 900; T += 10) for (let d = -12; d <= 30; d += 3) {
    const rms = Math.sqrt(p.reduce((s, [t, y]) => s + (bez((t - d) / T) - y) ** 2, 0) / p.length);
    if (rms < best.rms) best = {rms, T};
  }
  return best;
}
// the line's height animation: monotone, no jump, the abstracts' 340 ms and curve
function animated(m, way) {
  if (!m) return "the room above the deck did not change";
  const H = Math.abs(m.h1 - m.h0), dir = Math.sign(m.h1 - m.h0), steps = m.f.slice(1).map((x, i) => (x[1] - m.f[i][1]) * dir);
  if (way === "in" ? dir < 0 : dir > 0) return `it went from ${m.h0.toFixed(0)} to ${m.h1.toFixed(0)}`;
  if (H < 20) return `a change of ${H.toFixed(1)} px only`;
  if (Math.min(...steps) < -0.5) return `not monotone (${Math.min(...steps).toFixed(1)} px back)`;
  if (m.frames < 5) return `a jump: ${m.frames} frames for ${H.toFixed(0)} px`;
  if (Math.max(...steps) > 0.5 * H) return `a jump of ${Math.max(...steps).toFixed(0)} of ${H.toFixed(0)} px in one frame`;
  const b = fit(m);
  if (b.T < 240 || b.T > 440) return `about ${b.T} ms, not 340`;
  return b.rms <= 0.09 ? true : `another curve (off by ${b.rms.toFixed(2)} at the best fit, ${b.T} ms)`;
}
const doneAt = (x, t) => (x ? x.steps.filter(s => s <= t).length : 0);
// the bar during a check is GitHub's own progress: arXiv's part to 60, the picks' part the rest
function progress(ps, gh) {
  const vals = ps.filter(p => p.state === "1" || p.state === "2").flatMap(p => p.evs.map(([t, v]) => ({t, s: p.state, b: v.bar})));
  const at = [];                                       // each value as it begins, and as it ends
  vals.forEach((v, i) => { at.push(v); if (vals[i + 1]) at.push(Object.assign({}, v, {t: vals[i + 1].t - 1})); });
  return {vals, at};
}
function within({at}, gh) {
  const L = 4500;                                      // (asked every 3 s, and time for the answers)
  for (const {t, s, b} of at) {
    const x = s === "1" ? gh.feed : gh.picks, v = b && b.val;
    if (v === null || v === undefined || !x) continue;
    const base = s === "1" ? 0 : 60, w = s === "1" ? 60 : 40, hi = base + w * doneAt(x, t + 60) / x.n, lo = base + w * doneAt(x, t - L) / x.n;
    const inYet = x.files && t >= x.files;             // (the list already in: the rest of the run need not be told)
    const when = `${((t - (gh.feed.listed || t)) / 1000).toFixed(1)} s after the run was listed`;
    if (v > hi + 2.5 && !inYet) return `${v}% in state ${s}, ${when}, with ${doneAt(x, t)} of ${x.n} steps done (${hi.toFixed(0)}%)`;
    if (v < lo - 2.5) return `${v}% in state ${s}, ${when}, ${doneAt(x, t - L)} of ${x.n} steps done ${L / 1000} s before (${lo.toFixed(0)}%)`;
  }
  return true;
}

// ------------------------------------------------------------------ the checks of a line at rest
const S_TEXT = {1: "Checking arXiv…", 2: "Choosing your picks…"};
async function atRest(pg, name, want) {                  // want: {state, text, bar: number | null}, or null: no line
  const sz = pg.size.name, say = w => `${name} (${sz}): ${w}`;
  if (!want) {
    await sleep(1800);                                   // (time for the fresh lists, and for a line to come)
    const v = await pg.fn(() => __sst.look());
    await check("S1", say("no line"), () => (v.state ? `state ${v.state}, "${v.text}"` : v.there && v.open > 0 ? `#fit-status is open by ${v.open} px` : true));
    if (v.deck) await check("S1", say("the deck is the first thing"), () => (v.aboveDeck.length ? "above it: " + v.aboveDeck.join(" | ") : true));
    const rec = await pg.rec();
    await check("S1", say("no line at any time since opening"), () => { const s = periods(rec).filter(p => p.state); return s.length ? "states seen: " + seq(s) : true; });
    return;
  }
  await pg.waitFor(s => { const l = __sst.line(); return l && l.getAttribute("data-state") === s; }, [want.state], 7000);
  await sleep(1500);
  const v = await pg.fn(() => __sst.look());
  await check("S1", say(`state ${want.state}`), () => (v.state ? eq(v.state, want.state) : "no line"));
  await check("S1", say(`"${want.text}"`), () => (v.state ? eq(v.text, norm(want.text)) : "no line"));
  await check("S1", say(want.bar === null ? "no bar" : `a bar at ${want.bar}%`), () => {
    if (!v.state) return "no line";
    if (want.bar === null) return v.bar ? "a bar, " + JSON.stringify(v.bar.val) : true;
    if (!v.bar) return "no bar";
    if (v.bar.indet || v.bar.val === null) return "a bar without an amount";
    if (Math.abs(v.bar.val - want.bar) > 1) return `aria-valuenow ${v.bar.val}`;
    if (v.bar.height > 6) return `the bar is ${v.bar.height} px high, not thin`;
    if (v.textRect && v.bar.top < v.textRect.bottom - 1) return "the bar is not under the text";
    return v.bar.fill === null || Math.abs(v.bar.fill * 100 - want.bar) <= 2 ? true : `drawn ${(v.bar.fill * 100).toFixed(0)}% full`;
  });
  if (!v.state) return v;
  await check("S1", say("a button in Explore, the first thing there, above the deck"), () => {
    if (v.tag !== "BUTTON" || !v.inPane) return v.inPane ? "a " + v.tag : "not in Explore";
    if (v.aboveLine.length) return "above it: " + v.aboveLine.join(" | ");
    if (v.deckTop !== null && v.rect.bottom > v.deckTop + 1) return `its bottom ${v.rect.bottom.toFixed(0)} is below the deck's top ${v.deckTop.toFixed(0)}`;
    if (v.aboveDeck.length) return "also above the deck: " + v.aboveDeck.join(" | ");
    return v.rowTop === null || v.rect.bottom <= v.rowTop + 1 ? true : "not above the list";
  });
  await check("S1", say("\"Details\" in the link color at its end"), () => {
    const d = v.details;
    if (!d || !d.vis) return "no \"Details\"";
    if (d.color !== d.link) return `its color is ${d.color}, the links' ${d.link}`;
    if (!/Details\s*[^\w]*$/.test(v.all)) return `the button ends with "${v.all.slice(-30)}"`;
    return d.left >= v.textRect.right - 1 || d.top >= v.textRect.bottom - 1 ? true : "it is not after the text";
  });
  await check("S1", say("under the top bar, nothing of it covered or cut, no sideways overflow"), async () => {
    const c = Object.keys(v.hits).filter(k => !v.hits[k]); if (c.length) return "covered: " + c.join(", ");
    if (v.cut) return "its text is cut";
    const o = await pg.fn(() => __sst.overflow(__sst.pane()));
    return o.length ? o.join("; ") : true;
  });
  if (v.low > 1) note(say(`the last ${v.low} px of the button lie under what follows it (a tap there is not the line's); the document does not speak of it`));
  if (want.state === "5") await check("S1", say("one line of text, with \"Details\" on it"), () => (v.lines !== 1 ? v.lines + " lines" : v.details && v.details.top < v.textRect.bottom && v.details.bottom > v.textRect.top ? true : "\"Details\" is on another line"));
  return v;
}
async function openSheet(pg) {
  await pg.click(() => { const l = __sst.line(); return l && (l.querySelector(".fs-text") || l); });
  if (!(await pg.waitFor(() => !!__sst.sheet(), [], 3000))) throw new Error("no sheet");
  await sleep(700);
  return pg.fn(() => __sst.sheet());
}
const NAMES = {arxiv: "arXiv's list", inspire: "INSPIRE's records", picks: "Your picks"};
const ONE_OF = {arxiv: ["new papers, in since", "Not posted yet", "Being read now"], inspire: ["cross-lists included", "Looked up once"], picks: ["so far", "Chosen a minute", "Being chosen now"]};
function stepSays(s, step, wants, marks) {               // wants: the sentences, all there; a list inside: one of them. And no other case's
  const x = s && s.steps[step];
  if (!x) return s ? "no such step" : "no sheet";
  for (const w of wants) if (!(Array.isArray(w) ? w : [w]).some(k => says(x.text, k))) return `"${x.text}" does not say "${Array.isArray(w) ? w[0] : w}"`;
  const all = wants.flat().join(" "), other = ONE_OF[step].filter(k => says(x.text, k) && !says(all, k));
  if (other.length) return `"${x.text}" also says "${other[0]}"`;
  if (!says(x.text, NAMES[step])) return `"${x.text}" is without its name`;
  return !marks || marks.includes(x.mark) ? true : `marked "${x.mark}", not ${marks.join(" or ")}`;
}
const timeIn = (pg, iso) => pg.fn(ms => __sst.time(ms).map(__sst.norm), typeof iso === "number" ? iso : utc(iso));
const WHY = "Your picks are chosen by each paper's references and authors, which come from INSPIRE.";

// ------------------------------------------------------------------ 1. the states at rest, and the sheet of each
// z: the day's times: [arXiv posts (20:00 US Eastern), INSPIRE (08:30 UTC of E), at the latest (16 h after 20:30 Eastern)]
const Z = {posts: "2026-12-15T01:00Z", nearly: "2026-12-15T08:30Z", latest: "2026-12-15T17:30Z"};
async function sheetAtRest(pg, name, o) {                // o: {title, n, at, have, total, picks, kind: "half"|"no-p"|"out"}
  const sz = pg.size.name, say = w => `${name}, the sheet (${sz}): ${w}`;
  let s = null;
  await check("S5", say("a tap on the line opens it"), async () => { s = await openSheet(pg); return true; });
  if (!s) return null;
  const z = o.z || Z, posted = await timeIn(pg, z.posts), nearly = await timeIn(pg, z.nearly), latest = await timeIn(pg, z.latest), at = o.at && await timeIn(pg, o.at);
  await check("S5", say(`titled "${o.title}"`), () => eq(s.title, o.title));
  await check("S5", say("three steps, in order"), () => eq(s.order.join(" "), "arxiv inspire picks"));
  if (o.kind === "out") {
    await check("S5", say(`arXiv's list: not posted yet, around ${posted[0]}, waiting`), () => stepSays(s, "arxiv", ["Not posted yet.", posted.map(t => `arXiv posts around ${t}; on some holidays it does not.`)], ["wait"]));
    note(`${name}: the steps after arXiv's, with F before E (the document: P is F's entry, the title is E's day): "${s.steps.inspire && s.steps.inspire.text}" (${s.steps.inspire && s.steps.inspire.mark}); "${s.steps.picks && s.steps.picks.text}" (${s.steps.picks && s.steps.picks.mark})`);
  } else {
    await check("S5", say(`arXiv's list: ${o.n} new papers, in since ${at[0]}, done`), () => stepSays(s, "arxiv", [at.map(t => `${o.n} new papers, in since ${t}.`)], ["done"]));
  }
  if (o.kind === "no-p") {
    await check("S5", say("INSPIRE's records: looked up once arXiv's list is in, waiting"), () => stepSays(s, "inspire", ["Looked up once arXiv's list is in."], ["wait"]) === true && s.steps.inspire.bar ? "with a bar" : stepSays(s, "inspire", ["Looked up once arXiv's list is in."], ["wait"]));
    await check("S5", say("Your picks: chosen a minute or two after, waiting"), () => stepSays(s, "picks", ["Chosen a minute or two after arXiv's list is in."], ["wait"]));
  }
  if (o.kind === "half") {
    await check("S5", say(`INSPIRE's records: ${o.have} of ${o.total}, nearly all by ${nearly[0]}, under way`), () =>
      stepSays(s, "inspire", [`${o.have} of ${o.total} papers, cross-lists included.`, WHY, nearly.map(t => `Most days it has nearly all by ${t}; some days it takes longer.`)], ["now"]));
    await check("S5", say(`INSPIRE's records: a bar at ${Math.round(100 * o.have / o.total)}%`), () => { const b = s.steps.inspire && s.steps.inspire.bar; return !b ? "no bar" : b.indet || b.val === null ? "without an amount" : Math.abs(b.val - 100 * o.have / o.total) <= 1 ? true : b.val + "%"; });
    await check("S5", say(`Your picks: ${o.picks || "nothing"} so far, until ${o.until} or ${latest[0]}, under way`), () =>
      stepSays(s, "picks", [o.picks ? `${o.picks} so far.` : "Nothing strong so far.", latest.map(t => `More are added as INSPIRE gets papers, until it has ${o.until} of them, or ${t} at the latest.`)], ["now"]));
  }
  await check("S5", say(pg.srv.readonly ? "no \"Check again\" (no src.run)" : "a button \"Check again\", ready"), () => pg.srv.readonly ? (s.btn ? `"${s.btn.text}"` : true) : !s.btn ? "no button" : s.btn.off ? "it is disabled" : eq(s.btn.text, "Check again"));
  await check("S5", say("at the bottom of the screen, whole, no sideways overflow"), async () => {
    const r = await pg.fn(() => ({r: __sst.rect(__sst.sheetEl()), h: innerHeight, bad: __sst.overflow(__sst.sheetEl()),
      cover: (() => { const x = __sst.sheetEl().querySelector(".fs-step"), q = x && x.getBoundingClientRect(), e = q && document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2); return !!e && x.contains(e); })()}));
    if (r.bad.length) return r.bad.join("; ");
    if (r.r.top < 0 || r.r.bottom > r.h + 1) return `from ${r.r.top.toFixed(0)} to ${r.r.bottom.toFixed(0)} of ${r.h}`;
    if (r.h - r.r.bottom > 40) return `${(r.h - r.r.bottom).toFixed(0)} px above the bottom`;
    return r.cover ? true : "its first step is covered";
  });
  return s;
}
const INSP = (a, b) => `Waiting for INSPIRE · ${a} of ${b} papers`;
async function statics(size) {
  const srv = await serve("rest-" + size.name), phone = size === PHONE;
  // one case: its library, its page, its line, its sheet
  const one = async (name, o, want, sheet) => {
    if (o.phone && !phone) return;
    library(srv, o);
    const pg = await openPage(srv, size, o);
    try {
      const v = await atRest(pg, name, want);
      if (sheet && v && v.state) await sheetAtRest(pg, name, sheet);
      if (o.then) await o.then(pg);
    } catch (e) { fail("S1", `${name} (${size.name}): the case stopped`, String(e.message).split("\n")[0]); }
    await pg.close();
  };
  const tue = {title: "Tuesday, December 15", n: 67, at: IN, have: 62, total: 111, picks: 6, until: 89, kind: "half"};
  const t0 = Date.now();
  await one("P incomplete", {feed: feedTue(), picks: picksTue(half), then: async pg => {
    // (D12: the app starts the picks workflow by itself here; that is not a check, so the state stays 5)
    const rec = await pg.rec();
    await check("S1", `P incomplete (${size.name}): state 5 only, also while D12's own picks run is asked for`, () => eq(seq(periods(rec).filter(p => p.state)), "5"));
    await check("S2", `P incomplete (${size.name}): there as Explore is first drawn, without an animation`, () => drawnAtOnce(rec));
  }}, {state: "5", text: INSP(62, 111), bar: 56}, tue);
  await check("D12", `complete: false on feed.json's day: the app starts picks.yml, once (${size.name})`, async () => { await until(() => posts(srv, "picks.yml", t0).length, 4000); return eq(posts(srv, "picks.yml", t0).length, 1); });
  await one("no P", {feed: feedTue(), picks: picksMon()}, {state: "4", text: "Tuesday's picks are not ready yet", bar: null}, Object.assign({}, tue, {kind: "no-p"}));
  await one("F before E", {feed: feedMon(), picks: picksMon()}, {state: "3", text: "Tuesday's papers are not in yet", bar: null}, Object.assign({}, tue, {kind: "out"}));
  await one("all in", {feed: feedTue(), picks: picksTue(whole)}, null);
  await one("numbers of three figures", {phone: true, feed: feedTue(), picks: picksTue({n: 3, have: 108, total: 148, complete: false})}, {state: "5", text: INSP(108, 148), bar: 73}, Object.assign({}, tue, {have: 108, total: 148, picks: 3, until: 119}));
  await one("no pick yet", {phone: true, feed: feedTue(), picks: picksTue({n: 0, have: 11, total: 65, complete: false})}, {state: "5", text: INSP(11, 65), bar: 17}, Object.assign({}, tue, {have: 11, total: 65, picks: 0, until: 52}));
  await one("P incomplete, no `inspire`", {phone: true, feed: feedTue(), picks: picksTue(Object.assign({}, half, {inspire: false})), then: async pg => {
    const s = await openSheet(pg); note(`the sheet without \`inspire\` (the document does not say): "${s.steps.inspire && s.steps.inspire.text}"; "${s.steps.picks && s.steps.picks.text}"`);
  }}, {state: "5", text: "Waiting for INSPIRE", bar: null});
  // which state is first
  await one("F before E and P incomplete: 3 before 5", {phone: true, feed: feedMon(), picks: picksMon({n: 3, have: 20, total: 50, complete: false})}, {state: "3", text: "Tuesday's papers are not in yet", bar: null});
  await one("F before E and no P: 3 before 4", {phone: true, feed: feedMon(), picks: picksOf([dayOf(FRI, pFri)])}, {state: "3", text: "Tuesday's papers are not in yet", bar: null});
  await one("picks.json without days", {phone: true, feed: feedTue(), picks: picksOf([])}, {state: "4", text: "Tuesday's picks are not ready yet", bar: null});
  // without picks.json
  await one("no picks.json, F is E", {phone: true, feed: feedTue(), picks: null}, null);
  await one("no picks.json, F before E", {phone: true, feed: feedMon(), picks: null}, {state: "3", text: "Tuesday's papers are not in yet", bar: null});
  // E, by the clock: 20:00 US Eastern, half an hour allowed, Sunday to Thursday
  const friday = feedOf(OLD, "2026-12-13T09:00:00+00:00", "2026-12-14T01:30:20+00:00"), pf = picksOf([dayOf(FRI, pFri), dayOf(THU, pFri)]);
  const early = "2026-12-15T01:29:00Z", due = "2026-12-15T01:31:00Z";
  await one("Monday 8:29 PM Eastern, F Monday (E still Monday)", {phone: true, clock: utc(early), feed: feedMon("2026-12-14T10:00:00+00:00"), picks: picksMon()}, null);
  await one("Monday 8:31 PM Eastern, F Monday (E Tuesday)", {phone: true, clock: utc(due), feed: feedMon("2026-12-15T01:30:30+00:00"), picks: picksMon()}, {state: "3", text: "Tuesday's papers are not in yet", bar: null});
  await one("Monday 8:29 PM Eastern, F Tuesday already, no P (F's weekday)", {phone: true, clock: utc(early), feed: feedTue("2026-12-15T01:20:00+00:00"), picks: picksMon()}, {state: "4", text: "Tuesday's picks are not ready yet", bar: null});
  await one("Saturday, F Friday", {phone: true, clock: utc("2026-12-12T12:00:00Z"), seen: THU, feed: feedOf(OLD, "2026-12-11T09:00:00+00:00", "2026-12-11T09:00:00+00:00"), picks: pf}, null);
  await one("Sunday 8:31 PM Eastern, F Friday (E Monday)", {phone: true, clock: utc("2026-12-14T01:31:00Z"), seen: THU, feed: friday, picks: pf}, {state: "3", text: "Monday's papers are not in yet", bar: null},
    {title: "Monday, December 14", kind: "out", z: {posts: "2026-12-14T01:00Z", nearly: "2026-12-14T08:30Z", latest: "2026-12-14T17:30Z"}});
  // the device's own times: another zone (the day stays the day), another language, the weeks when only America is on summer time
  const la = {phone: true, tz: "America/Los_Angeles"}, de = {phone: true, tz: "Europe/Berlin", locale: "de-DE"};
  await one("in Los Angeles, P incomplete", Object.assign({feed: feedTue(), picks: picksTue(half)}, la), {state: "5", text: INSP(62, 111), bar: 56}, tue);
  await one("in Los Angeles, F before E", Object.assign({feed: feedMon(), picks: picksMon()}, la), {state: "3", text: "Tuesday's papers are not in yet", bar: null}, Object.assign({}, tue, {kind: "out"}));
  await one("a German device, P incomplete", Object.assign({feed: feedTue(), picks: picksTue(half), then: async pg => note("on a German device the sheet is titled (the document: times as the device writes them; of days it does not say) " + JSON.stringify(await pg.fn(() => __sst.words(__sst.sheetEl()).slice(0, 40))))}, de), {state: "5", text: INSP(62, 111), bar: 56}, {title: "Dienstag, 15. Dezember", n: 67, at: IN, have: 62, total: 111, picks: 6, until: 89, kind: "half"});
  const M17 = "2026-03-17", M16 = "2026-03-16", spring = [[M16, 10], ["2026-03-13", 8]], zs = {posts: "2026-03-17T00:00Z", nearly: "2026-03-17T08:30Z", latest: "2026-03-17T16:30Z"}, mAt = "2026-03-17T09:57:00+00:00";
  const pm = dayOf(M16, pMon), march = {phone: true, clock: utc("2026-03-17T12:00:00Z"), seen: "2026-03-13"};
  await one("March 17 in Paris, P incomplete", Object.assign({feed: feedOf([[M17, 67], ...spring], mAt, mAt), picks: picksOf([dayOf(M17, half), pm])}, march), {state: "5", text: INSP(62, 111), bar: 56}, Object.assign({}, tue, {title: "Tuesday, March 17", at: mAt, z: zs}));
  await one("March 17 in Paris, F before E", Object.assign({feed: feedOf(spring, mAt, mAt), picks: picksOf([pm])}, march), {state: "3", text: "Tuesday's papers are not in yet", bar: null}, Object.assign({}, tue, {title: "Tuesday, March 17", kind: "out", z: zs}));
  srv.stop();
}
// S2: as Explore is first drawn, the room above the deck is there at once (no frame in between)
function drawnAtOnce(rec) {
  const fr = rec.frames.filter(f => f[1] !== null), t0 = fr.length && fr[0][0], bad = moves(fr.filter(f => f[0] < t0 + 2500)).find(m => m.frames > 2 && Math.abs(m.h1 - m.h0) > 8);
  if (!rec.ev.some(([, v]) => v.state)) return "no line";
  return bad ? `the room above the deck went ${bad.h0.toFixed(0)} to ${bad.h1.toFixed(0)} px in ${bad.frames} frames` : true;
}
// without src.run: the site's own lists
async function noRun(size) {
  const srv = await serve("norun-" + size.name, {readonly: true});
  const tue = {title: "Tuesday, December 15", n: 67, at: IN, have: 62, total: 111, picks: 6, until: 89};
  for (const [name, feed, picks, want, kind] of [["without src.run, P incomplete", feedTue(), picksTue(half), {state: "5", text: INSP(62, 111), bar: 56}, "half"],
      ["without src.run, no P", feedTue(), picksMon(), {state: "4", text: "Tuesday's picks are not ready yet", bar: null}, "no-p"],
      ["without src.run, F before E", feedMon(), picksMon(), {state: "3", text: "Tuesday's papers are not in yet", bar: null}, "out"]]) {
    library(srv, {feed, picks});
    const pg = await openPage(srv, size);
    const v = await atRest(pg, name, want);
    if (v && v.state) await sheetAtRest(pg, name, Object.assign({kind}, tue));
    await pg.close();
  }
  await check("S1", "without src.run nothing is started", () => { const p = srv.log.filter(l => l.line.startsWith("POST")); return p.length ? p[0].line : true; });
  srv.stop();
}

// ------------------------------------------------------------------ 2. the line coming and going (S2)
const quick = (next = {}) => ({"feed.yml": run(FEED_STEPS.slice(0, 4), 500, {delay: 400, queue: 200, files: {"feed.json": ".next/feed.json"}}), ...next});
async function pullDown(pg) {
  const ev = (type, y) => pg.send("Input.dispatchTouchEvent", {type, touchPoints: type === "touchEnd" ? [] : [{x: 190, y, id: 1}]});
  await ev("touchStart", 240); for (let y = 250; y <= 560; y += 12) { await ev("touchMove", y); await sleep(16); } await ev("touchEnd");
}
// a check begun by the reader: the round button, or, where the bar does not show it (the phone's), pulling down. script:
// the button's own click, for the checks of motion (the pull moves the list itself; the scrolled page cannot be pulled)
async function press(pg, script) {
  let t = Date.now();
  if (script) await pg.fn(() => { __sst.round().click(); return true; });
  else if (await pg.fn(() => __sst.shown(__sst.round()))) await pg.click(() => __sst.round());
  else { await pullDown(pg); t = Date.now() - 20; }
  if (!(await until(() => posts(pg.srv, "feed.yml", t - 300).length, 4000))) throw new Error("feed.yml was not started");
  return t;
}
const over = (pg, ms = 20000) => pg.waitFor(() => { const R = __sst.R; return !__sst.line() && R.ev.some(e => e.v.state === "1"); }, [], ms);
async function comesAndGoes(size) {
  const srv = await serve("motion-" + size.name), o = {feed: feedTue(), picks: picksTue(whole), next: {"feed.json": feedTue(IN2)}};
  for (const reduced of [false, true]) {
    library(srv, Object.assign({runs: quick()}, o));
    const pg = await openPage(srv, size, {reduced});
    await sleep(1800);
    const t = await press(pg, true);
    const seen = await pg.waitFor(() => !!__sst.line(), [], 2000);
    await over(pg); await sleep(900);
    const rec = await pg.rec(), fr = rec.frames.filter(f => f[0] > t - 200), ms = moves(fr).filter(m => Math.abs(m.h1 - m.h0) > 3), w = `(${size.name}${reduced ? ", reduced motion" : ""})`;
    if (!seen) { fail("S2", `the line comes as a check starts ${w}`, "no line"); await pg.close(); continue; }
    if (!reduced) {
      note(`${w} ${(fr.length / ((fr[fr.length - 1][0] - fr[0][0]) / 1000)).toFixed(0)} frames a second (the longest ${Math.max(...fr.slice(1).map((x, i) => x[0] - fr[i][0])).toFixed(0)} ms); the moves: ${ms.map(m => `${m.h0.toFixed(0)}->${m.h1.toFixed(0)} px, like the curve in ${fit(m).T} ms`).join("; ")}`);
      await check("S2", `the line comes with the abstracts' height animation ${w}`, () => animated(ms[0], "in"));
      await check("S2", `the line goes with the abstracts' height animation ${w}`, () => animated(ms[1], "out"));
    } else await check("S2", `the line is just there, then just not ${w}`, () => {
      if (ms.length !== 2) return ms.length + " moves";
      const slow = ms.find(m => m.dur > 60); return slow ? `${slow.dur.toFixed(0)} ms, ${slow.frames} frames` : true;
    });
    await check("S2", `nothing moves in between, and no room is left when it is gone ${w}`, () => {
      if (ms.length !== 2) return ms.length + " moves: " + ms.map(m => `${m.h0.toFixed(0)}->${m.h1.toFixed(0)}`).join(", ");
      return Math.abs(ms[1].h1 - ms[0].h0) <= 1 ? true : `${ms[0].h0.toFixed(1)} px above the deck before, ${ms[1].h1.toFixed(1)} after`;
    });
    if (!reduced) {
      await check("S3", `P complete after feed.yml: no picks' part ${w}`, () => eq(seq(periods(rec, t).filter(p => p.state)), "1"));
      await check("S4", `nothing new, F is E: one message, "No new papers since the last check." ${w}`, () => eq(said(rec, t).map(m => m.text).join(" / "), "No new papers since the last check."));
    }
    await pg.close();
  }
  // the reader further down: what they read stays where it is, as the line comes and as it goes
  library(srv, Object.assign({runs: quick()}, o));
  const pg = await openPage(srv, size);
  await sleep(1500);
  const r = await pg.fn(() => { const p = __sst.pane(), rows = __sst.rows(); rows[8].scrollIntoView({block: "center"}); return p.scrollTop; });
  await sleep(700);
  await pg.fn(() => { const x = __sst.rows().find(e => { const r = e.getBoundingClientRect(); return r.top > innerHeight * 0.35; }); __sst.R.track = x; __sst.R.trackId = /\d{4}\.\d{5}/.exec(__sst.words(x))[0]; return true; });
  await sleep(150);
  const t = Date.now();
  await press(pg, true);
  const came = await pg.waitFor(() => __sst.el() && __sst.open(__sst.el()) > 0 && __sst.el().getAttribute("data-state") === "1", [], 3000);
  await over(pg); await sleep(900);
  const rec = await pg.rec(), at = rec.frames.filter(f => f[0] > t - 60 && f[2] !== null).map(f => f[2]);
  await check("S2", `further down the page, the row being read stays where it is as the line comes and goes (${size.name})`, () => {
    if (!r) return "the page did not scroll (test problem)";
    if (!came) return "no line came";
    const d = Math.max(...at) - Math.min(...at);
    return d <= 1.01 ? true : `it moved by ${d.toFixed(1)} px`;
  });
  await pg.fn(() => { __sst.R.track = null; __sst.pane().scrollTop = 0; return true; }); await sleep(300);
  const room = await pg.fn(() => __sst.room()), first = rec.frames.find(f => f[1] !== null);
  await check("S2", `and back at the top no room is left of it (${size.name})`, () => (Math.abs(room - first[1]) <= 1 ? true : `${first[1].toFixed(1)} px above the deck before, ${room.toFixed(1)} after`));
  await pg.close(); srv.stop();
}

// ------------------------------------------------------------------ 3. checks, as GitHub makes them (S3, S4, S6)
// the feed's run and the picks' run that follows it: the new files go in two steps before each ends
const both = (o = {}) => ({"feed.yml": run(FEED_STEPS, o.ms || 1250, {files: o.feed === false ? undefined : {"feed.json": ".next/feed.json"}, filesAfter: 6,
  then: Object.assign({workflow: "picks.yml"}, run(PICK_STEPS, o.ms2 || 1100, {delay: 1500, files: {"picks.json": ".next/picks.json"}, filesAfter: 6}))})});
const INCOMPLETE = (a, b) => `INSPIRE has ${a} of ${b} papers so far, so more picks may come.`;
async function ended(pg, t, ms = 60000) {                // the check is over: GitHub's runs ended, and the line no longer in states 1 and 2
  const ok = await until(() => { const g = ghRuns(pg.srv, t - 100); return g.picks && g.picks.end; }, ms);
  if (!ok) throw new Error("the stand-in's picks run did not end (test problem)");
  return pg.waitFor(() => { const l = __sst.line(); return !l || !/[12]/.test(l.getAttribute("data-state")); }, [], 12000);
}
// the whole way: yesterday's lists, the round button, 67 papers, then picks that are not all there yet
async function wholeWay(size) {
  const srv = await serve("whole-" + size.name), w = `(${size.name})`;
  library(srv, {feed: feedMon(), picks: picksMon(), next: {"feed.json": feedTue(IN2), "picks.json": picksTue(half, LATER)}, runs: both()});
  const pg = await openPage(srv, size);
  await pg.waitFor(() => __sst.line() && __sst.line().getAttribute("data-state") === "3", [], 5000); await sleep(800);
  const top0 = await pg.fn(() => { const c = __sst.topCard(); return c && c.getAttribute("data-id"); }), badge0 = await pg.fn(() => __sst.badge());
  const t = await press(pg);
  await ended(pg, t);
  await until(async () => (await pg.fn(() => __sst.R.msgs.map(m => m.v && m.v.text))).some(x => x && x.startsWith("INSPIRE has")), 8000);
  await sleep(9800);
  const rec = await pg.rec(), gh = ghRuns(srv, t - 100), ps = periods(rec, t), pr = progress(ps, gh), vals = pr.vals.filter(v => v.b && v.b.val !== null).map(v => v.b.val), ms = said(rec, t);
  note(`${w} the line: ${ps.map(p => `${p.state || "-"} for ${p.t1 === Infinity ? "good" : ((p.t1 - p.t0) / 1000).toFixed(1) + " s"}`).join(", ")}; the bar: ${[...new Set(vals)].join(" ")}; picks.yml asked for by the app itself: ${posts(srv, "picks.yml", t).length}`);
  if (rec.err) note("the recorder: " + rec.err);
  await check("S1", `the states of a whole check, from 3: 1, 2, then 5 ${w}`, () => eq(seq(periods(rec, t - 400)), "3 1 2 5"));
  await check("S1", `1 before 3: "Checking arXiv…", at once ${w}`, () => { const p = ps.find(p => p.state === "1"); return !p ? "no state 1" : p.t0 - t > 1500 ? `after ${((p.t0 - t) / 1000).toFixed(1)} s` : eq([...new Set(p.evs.map(e => e[1].text))].join(" / "), S_TEXT[1]); });
  await check("S1", `"Choosing your picks…" ${w}`, () => { const p = ps.find(p => p.state === "2"); return !p ? "no state 2" : eq([...new Set(p.evs.map(e => e[1].text))].join(" / "), S_TEXT[2]); });
  await check("S3", `the picks' part begins once feed.yml is over or its list is in, and not later than 6 s ${w}`, () => { const p = ps.find(p => p.state === "2"); return !p ? "no state 2" : p.t0 < gh.feed.files - 50 ? `${((gh.feed.files - p.t0) / 1000).toFixed(1)} s before the list was in` : p.t0 > gh.feed.end + 6000 ? `${((p.t0 - gh.feed.end) / 1000).toFixed(1)} s after it ended` : true; });
  await check("S3", `the check waits for the picks run that follows feed.yml (not the one before it) ${w}`, () => { const p = ps.find(p => p.state === "2"); return !p ? "no state 2" : p.t1 < gh.picks.files - 50 ? `over ${((gh.picks.files - p.t1) / 1000).toFixed(1)} s before the new picks were in` : p.t1 > gh.picks.end + 7000 ? `over ${((p.t1 - gh.picks.end) / 1000).toFixed(1)} s after that run` : true; });
  await check("S3", `the bar never goes back ${w}`, () => { if (vals.length < 2) return "no amounts"; const i = vals.findIndex((v, i) => i && v < vals[i - 1]); return i < 0 ? true : `${vals[i - 1]} then ${vals[i]}`; });
  await check("S3", `the bar is GitHub's finished steps (0 to 60 for arXiv's part, 60 to 100 for the picks') ${w}`, () => (vals.length ? within(pr, gh) : "no amounts"));
  await check("S3", `arXiv's part fills it to 60%, the picks' part the rest ${w}`, () => {
    const a = pr.vals.filter(v => v.b && v.b.val !== null && v.s === "1").map(v => v.b.val), b = pr.vals.filter(v => v.b && v.b.val !== null && v.s === "2").map(v => v.b.val);
    if (!a.length || !b.length) return "no amounts in one of them";
    if (Math.max(...a) > 60 || Math.min(...b) < 60 || Math.max(...b) > 100) return `${Math.min(...a)} to ${Math.max(...a)}, then ${Math.min(...b)} to ${Math.max(...b)}`;
    return new Set(a).size >= 3 && new Set(b).size >= 3 ? true : `it hardly moves: ${[...new Set(a)].join(" ")}, then ${[...new Set(b)].join(" ")}`;
  });
  await check("S3", `an amount all along once GitHub tells ${w}`, () => { const x = pr.vals.find(v => v.t > gh.feed.listed + 4000 && (!v.b || v.b.indet || v.b.val === null)); return !vals.length ? "no amounts" : x ? `none ${((x.t - gh.feed.listed) / 1000).toFixed(1)} s after the run was listed (state ${x.s})` : true; });
  await check("S3", `GitHub asked every 3 seconds ${w}`, () => {
    const g = srv.log.filter(l => l.t >= t && l.line.startsWith("GET ")).map(l => l.t), a = g.filter((x, i) => !i || x - g[i - 1] > 900), d = a.slice(1).map((x, i) => x - a[i]).sort((x, y) => x - y);
    if (d.length < 4) return `${g.length} questions`;
    const m = d[d.length >> 1]; return m >= 2500 && m <= 4200 ? true : `every ${(m / 1000).toFixed(1)} s (the median)`;
  });
  await check("S2", `the text and the bar change in place, 1 to 2 to 5 (the deck does not jump) ${w}`, () => {
    const a = ps.find(p => p.state === "1"), z = ps[ps.length - 1];
    if (!a || z.state !== "5") return "not these states";
    const r = rec.frames.filter(f => f[0] > a.t0 + 700 && f[0] < z.t0 + 1000 && f[1] !== null).map(f => f[1]), d = Math.max(...r) - Math.min(...r);
    return d <= 1.5 ? true : `the room above the deck varies by ${d.toFixed(1)} px`;
  });
  await check("S4", `the messages: the new papers, then how far INSPIRE is ${w}`, () => eq(ms.map(m => m.text).join(" / "), "67 new papers. / " + INCOMPLETE(62, 111)));
  await check("S4", `"67 new papers." as soon as they are in ${w}`, () => { const m = ms.find(m => /^67/.test(m.text)); return !m ? "no such message" : m.t < gh.feed.files - 50 ? "before they were in" : m.t > gh.feed.files + 7000 || m.t > gh.picks.end ? `${((m.t - gh.feed.files) / 1000).toFixed(1)} s after they were in` : true; });
  await check("S4", `the last message comes at the check's end, with "Details", and goes by itself after 8 s ${w}`, () => {
    const i = rec.msgs.findIndex(([x, v]) => x >= t && v && v.text === INCOMPLETE(62, 111));
    if (i < 0) return "no such message";
    const [x, v] = rec.msgs[i], gone = rec.msgs.slice(i).find(([, v]) => !v || v.text !== INCOMPLETE(62, 111));
    if (!v.btns.includes("Details")) return "its buttons: " + JSON.stringify(v.btns);
    if (x < gh.picks.files - 50) return "before the picks run was over";
    return !gone ? "it stays" : Math.abs(gone[0] - x - 8200) <= 900 ? true : `gone after ${((gone[0] - x) / 1000).toFixed(1)} s`;
  });
  await check("S6", `the new day's picks join the deck, the top card stays ${w}`, async () => {
    const cards = rec.card.filter(([x]) => x >= t - 100).map(([, v]) => v), b = await pg.fn(() => __sst.badge());
    if (!top0) return "no top card before";
    const id = cards.find(c => !c || c.id !== top0); if (id !== undefined) return "the top card became " + JSON.stringify(id && id.id) + ", was " + top0;
    const c0 = cards[0], mv = cards.find(c => Math.abs(c.x - c0.x) > 1 || Math.abs(c.y - c0.y) > 1); if (mv) return `it moved from ${c0.x},${c0.y} to ${mv.x},${mv.y}`;
    return +b === +badge0 + 6 ? true : `the count is ${b}, was ${badge0}, 6 came`;
  });
  await check("S1", `at the end: "${INSP(62, 111)}", bar at 56% ${w}`, async () => { const v = await pg.fn(() => __sst.look()); return v.state !== "5" ? "state " + v.state : v.text !== INSP(62, 111) ? v.text : v.bar && Math.abs(v.bar.val - 56) <= 1 ? true : "the bar: " + JSON.stringify(v.bar); });
  await pg.close(); srv.stop();
}
// from the sheet: "Check again", the sheet changing as the check goes, to a complete day (and S6: a better pick comes)
async function fromSheet(size) {
  const srv = await serve("sheet-" + size.name), w = `(${size.name})`, best = idsOf(TUE, 20)[19];
  library(srv, {feed: feedTue(), picks: picksTue(half), next: {"feed.json": feedTue(IN2), "picks.json": picksTue({n: 8, have: 98, total: 111, complete: true, first: [best]}, LATER)}, runs: both()});
  const pg = await openPage(srv, size);
  await pg.waitFor(() => __sst.line() && __sst.line().getAttribute("data-state") === "5", [], 5000); await sleep(800);
  const top0 = await pg.fn(() => { const c = __sst.topCard(); return c && c.getAttribute("data-id"); });
  await openSheet(pg);
  const t = Date.now(), at = await timeIn(pg, IN), at2 = await timeIn(pg, IN2);
  await pg.click(() => document.querySelector(".app-sheet [data-fs-check]"));
  await check("S5", `"Check again" starts a check (feed.yml) ${w}`, async () => ((await until(() => posts(srv, "feed.yml", t).length, 4000)) ? true : "no feed.yml"));
  await sleep(1500);
  await check("S5", `meanwhile it is disabled and says "Checking…"; another tap starts nothing ${w}`, async () => {
    const b = await pg.fn(() => { const s = __sst.sheet(); return s && s.btn; });
    if (!b) return "no button";
    await pg.click(() => document.querySelector(".app-sheet [data-fs-check]")); await sleep(600);
    return b.text !== "Checking…" ? `"${b.text}"` : !b.off ? "not disabled" : eq(posts(srv, "feed.yml", t).length, 1);
  });
  await ended(pg, t); await sleep(3500);
  const rec = await pg.rec(), gh = ghRuns(srv, t - 100), ps = periods(rec, t), in1 = ps.find(p => p.state === "1"), in2 = ps.find(p => p.state === "2");
  const sheets = rec.sheet.filter(([x], i, l) => !l[i + 1] || l[i + 1][0] > t).map(([x, v], i, l) => ({t0: Math.max(x, t), t1: l[i + 1] ? l[i + 1][0] : Infinity, v}));
  const during = p => sheets.filter(s => p && s.t1 > p.t0 + 500 && s.t0 < p.t1 - 400).map(s => s.v);
  const every = (p, f) => { const l = during(p); if (!l.length) return "this state was not seen"; for (const s of l) { const r = s ? f(s) : "the sheet closed"; if (r !== true) return r; } return true; };
  await check("S1", `1 before 5, then 2, then no line (complete) ${w}`, () => eq(seq(periods(rec, t - 400)), "5 1 2 -"));
  await check("S5", `the sheet stays open all along ${w}`, () => { const x = sheets.find(s => !s.v); return x ? `closed ${((x.t0 - t) / 1000).toFixed(1)} s after the tap` : true; });
  await check("S4", `no message while the sheet is open ${w}`, () => eq(said(rec, t).map(m => m.text).join(" / "), ""));
  await check("S5", `state 1: "Being read now.", under way ${w}`, () => every(in1, s => stepSays(s, "arxiv", ["Being read now."], ["now"])));
  await check("S5", `state 1: INSPIRE's and the picks' steps as they were ${w}`, () => every(in1, s => { const r = stepSays(s, "inspire", ["62 of 111 papers, cross-lists included."]); return r === true ? stepSays(s, "picks", ["6 so far."]) : r; }));
  await check("S5", `state 2: 67 new papers, in since ${at2[0]}, done ${w}`, () => every(in2, s => stepSays(s, "arxiv", [at2.map(x => `67 new papers, in since ${x}.`)], ["done"])));
  await check("S5", `state 2: "Being chosen now.", under way ${w}`, () => every(in2, s => stepSays(s, "picks", ["Being chosen now."], ["now"])));
  // the steps' own bars: their part of the check, 0 to 100
  for (const [p, step, base, width] of [[in1, "arxiv", 0, 60], [in2, "picks", 60, 40]]) await check("S5", `the bar of ${NAMES[step]}: how far that part is, 0 to 100% ${w}`, () => {
    if (!p) return "this state was not seen";
    const vs = [];
    for (const s of sheets) {
      if (s.t1 < p.t0 + 500 || s.t0 > p.t1 - 300 || !s.v) continue;
      const b = s.v.steps[step] && s.v.steps[step].bar, a = Math.max(s.t0, p.t0 + 500) + 260;
      const e = p.evs.filter(([x]) => x <= a).pop(), l = e && e[1].bar;
      if (!b) return `no bar ${((a - p.t0) / 1000).toFixed(1)} s into the state`;
      if (b.val === null || !l || l.val === null || a >= Math.min(s.t1, p.t1)) continue;
      const want = 100 * (l.val - base) / width;
      if (Math.abs(b.val - want) > 3) return `${b.val}% with the line at ${l.val}% (${want.toFixed(0)}% of this part)`;
      vs.push(b.val);
    }
    if (vs.some((v, i) => i && v < vs[i - 1])) return "it goes back: " + vs.join(" ");
    return new Set(vs).size >= 3 ? true : "it hardly moves: " + vs.join(" ");
  });
  const oth = [during(in1)[1], during(in2)[1]];
  note(`${w} the other steps' bars meanwhile (the document: "step 1 and step 3 have a bar too" while 1 and 2 hold): state 1, the picks' ${JSON.stringify(oth[0] && oth[0].steps.picks && oth[0].steps.picks.bar)}; state 2, arXiv's ${JSON.stringify(oth[1] && oth[1].steps.arxiv && oth[1].steps.arxiv.bar)}`);
  const s = await pg.fn(() => __sst.sheet());
  await check("S5", `complete: "67 new papers", "98 of 111 papers." and only that, "8 picks.", all done ${w}`, () => {
    for (const r of [stepSays(s, "arxiv", [at2.map(x => `67 new papers, in since ${x}.`)], ["done"]), stepSays(s, "inspire", ["98 of 111 papers."], ["done"]), stepSays(s, "picks", ["8 picks."], ["done"])]) if (r !== true) return r;
    if (says(s.steps.inspire.text, "Your picks are chosen") || s.steps.inspire.bar) return `more than the count: "${s.steps.inspire.text}"` + (s.steps.inspire.bar ? ", with a bar" : "");
    return s.steps.arxiv.bar || s.steps.picks.bar ? "a bar is left on a step" : true;
  });
  await check("S5", `the button is "Check again" once more ${w}`, () => (!s || !s.btn ? "no button" : s.btn.off ? "disabled" : eq(s.btn.text, "Check again")));
  await check("S6", `a better pick comes: the top card stays, the new one is next ${w}`, async () => {
    const c = rec.card.filter(([x]) => x >= t - 100).map(([, v]) => v).find(v => v && v.id !== top0);
    if (c) return "the top card became " + c.id + ", was " + top0;
    await pg.fn(() => { const b = __sst.sheetEl() && __sst.sheetEl().querySelector('[aria-label="Close"]'); if (b) b.click(); return true; });
    await sleep(900);
    const b = await pg.fn(() => __sst.badge()); if (b !== "13") return `the count is ${b}, not 13`;
    await pg.click(() => [...document.querySelectorAll('#picks-deck button[data-pick-act="no"]')].find(__sst.vis)); await sleep(1200);
    return eq(await pg.fn(() => { const c = __sst.topCard(); return c && c.getAttribute("data-id"); }), best);
  });
  await pg.close(); srv.stop();
}
// from the sheet, with F before E: not posted, being read, in, and the picks chosen
async function fromSheetNotIn() {
  const srv = await serve("sheet-notin"), w = "(390)";
  library(srv, {feed: feedMon(), picks: picksMon(), next: {"feed.json": feedTue(IN2), "picks.json": picksTue(half, LATER)}, runs: both({ms: 800, ms2: 800})});
  const pg = await openPage(srv, PHONE);
  await pg.waitFor(() => !!__sst.line(), [], 5000); await sleep(800);
  await openSheet(pg);
  const t = Date.now(), at2 = await timeIn(pg, IN2);
  await pg.click(() => document.querySelector(".app-sheet [data-fs-check]"));
  await until(() => posts(srv, "feed.yml", t).length, 4000); await ended(pg, t); await sleep(2500);
  const rec = await pg.rec(), ps = periods(rec, t), sh = p => { const l = p && rec.sheet.filter(([x]) => x >= p.t0 + 500 && x < p.t1 - 200).map(([, v]) => v); return l && (l.length ? l[0] : (rec.sheet.filter(([x]) => x < p.t0 + 500).pop() || [])[1]); };
  const s1 = sh(ps.find(p => p.state === "1")), s2 = sh(ps.find(p => p.state === "2")), s5 = await pg.fn(() => __sst.sheet());
  await check("S5", `from "Not posted yet": state 1, "Being read now.", the other two waiting ${w}`, () => {
    const r = stepSays(s1, "arxiv", ["Being read now."], ["now"]); if (r !== true) return r;
    return ["inspire", "picks"].map(k => s1.steps[k].mark).join() === "wait,wait" ? true : "marked " + ["inspire", "picks"].map(k => s1.steps[k].mark).join(", ");
  });
  await check("S5", `then state 2 without P: the list in since ${at2[0]}, INSPIRE's "Looked up once arXiv's list is in.", the picks "Being chosen now." ${w}`, () => {
    for (const r of [stepSays(s2, "arxiv", [at2.map(x => `67 new papers, in since ${x}.`)], ["done"]), stepSays(s2, "inspire", ["Looked up once arXiv's list is in."]), stepSays(s2, "picks", ["Being chosen now."], ["now"])]) if (r !== true) return r;
    return true;
  });
  await check("S5", `then P: 62 of 111, 6 so far, titled "Tuesday, December 15" ${w}`, () => { for (const r of [stepSays(s5, "inspire", ["62 of 111 papers, cross-lists included.", WHY], ["now"]), stepSays(s5, "picks", ["6 so far."], ["now"])]) if (r !== true) return r; return eq(s5.title, "Tuesday, December 15"); });
  await check("S4", `no message while the sheet is open, also for new papers ${w}`, () => eq(said(rec, t).map(m => m.text).join(" / "), ""));
  note(`${w} the sheet's title while state 1 holds with F before E (to the letter F's day, Monday; before and after it is Tuesday): "${s1 && s1.title}"`);
  await pg.close(); srv.stop();
}
// nothing new, P incomplete before and after: the last message, its "Details"
async function detailsOfMessage(size) {
  const srv = await serve("details-" + size.name), w = `(${size.name})`;
  library(srv, {feed: feedTue(), picks: picksTue(half), next: {"feed.json": feedTue(IN2), "picks.json": picksTue({n: 6, have: 70, total: 111, complete: false}, LATER)}, runs: both({ms: 800, ms2: 800})});
  const pg = await openPage(srv, size);
  await pg.waitFor(() => !!__sst.line(), [], 5000); await sleep(800);
  const t = await press(pg);
  await ended(pg, t);
  const m = await pg.waitFor(x => { const m = __sst.msg(); return m && m.text === x && m; }, [INCOMPLETE(70, 111)], 8000);
  await sleep(700);                                      // (in its place: a tap on it as it slides in would miss)
  const rec = await pg.rec();
  note(`${w} nothing new and P incomplete at the end, the messages: ${said(rec, t).map(m => m.text).join(" / ") || "none"} (the document does not say whether the first is still shown)`);
  await check("S3", `P incomplete before the check: states 1, 2, 5 ${w}`, () => eq(seq(periods(rec, t - 400)), "5 1 2 5"));
  await check("S4", `"${INCOMPLETE(70, 111)}" at the end ${w}`, () => (m ? true : "the messages: " + said(rec, t).map(m => m.text).join(" / ")));
  await check("S4", `nothing overflows sideways under the message ${w}`, async () => { const b = await pg.fn(() => __sst.overflow([...document.querySelectorAll('[role="status"]')].find(e => __sst.vis(e) && !__sst.pane().contains(e)))); return !m ? "no message" : b.length ? b.join("; ") : true; });
  await check("S4", `its button "Details" opens the sheet ${w}`, async () => {
    await pg.click(() => [...document.querySelectorAll('[role="status"] button')].find(b => __sst.norm(b.textContent) === "Details"));
    const s = await pg.waitFor(() => __sst.sheet(), [], 3000);
    return !s ? "no sheet" : s.title !== "Tuesday, December 15" ? `titled "${s.title}"` : stepSays(s, "inspire", ["70 of 111 papers, cross-lists included."]);
  });
  await pg.close(); srv.stop();
}
// pulled down; nothing new, and F still before E (the run leaves feed.json as it is)
async function notPosted() {
  const srv = await serve("notposted");
  library(srv, {feed: feedMon(), picks: picksMon(), runs: {"feed.yml": run(FEED_STEPS, 600)}});
  const pg = await openPage(srv, PHONE);
  await pg.waitFor(() => !!__sst.line(), [], 5000); await sleep(800);
  const t = Date.now();
  await pullDown(pg);
  await check("S3", "pulling Explore down starts a check (390)", async () => ((await until(() => posts(srv, "feed.yml", t).length, 4000)) ? true : "no feed.yml"));
  await until(() => (ghRuns(srv, t - 100).feed || {}).end, 20000);
  await pg.waitFor(() => __sst.line() && __sst.line().getAttribute("data-state") === "3" && !!__sst.R.msgs.some(m => m.v), [], 12000); await sleep(1500);
  const rec = await pg.rec(), ps = periods(rec, t), gh = ghRuns(srv, t - 100);
  await check("S4", "nothing new and F still before E: \"arXiv has not posted Tuesday's papers yet.\" (390)", () => eq(said(rec, t).map(m => m.text).join(" / "), "arXiv has not posted Tuesday's papers yet."));
  await check("S3", "a run that leaves feed.json as it is ends the check too: states 3, 1, 3 (390)", () => { const r = eq(seq(ps), "3 1 3"); return r !== true ? r : ps[2].t0 > gh.feed.end + 7000 ? `${((ps[2].t0 - gh.feed.end) / 1000).toFixed(1)} s after the run ended` : ps[2].t0 < gh.feed.end - 100 ? "before the run ended" : true; });
  const bar = progress(ps, gh);
  await check("S3", "with one part only the bar still goes to 60% at most, by the steps (390)", () => { const v = bar.vals.filter(x => x.b && x.b.val !== null).map(x => x.b.val); return !v.length ? "no amounts" : Math.max(...v) > 60 ? Math.max(...v) + "%" : v.some((x, i) => i && x < v[i - 1]) ? "it goes back: " + v.join(" ") : within(bar, gh); });
  await pg.close(); srv.stop();
}
// the run fails on GitHub
async function runFails() {
  const srv = await serve("fails");
  library(srv, {feed: feedTue(), picks: picksTue(whole), runs: {"feed.yml": run(FEED_STEPS.slice(0, 6), 600, {conclusion: "failure"})}});
  const pg = await openPage(srv, PHONE); await sleep(1500);
  const t = await press(pg);
  await until(() => (ghRuns(srv, t - 100).feed || {}).end, 20000); await over(pg, 14000); await sleep(2500);
  const rec = await pg.rec(), gh = ghRuns(srv, t - 100);
  await check("S4", "the run failed: \"GitHub could not read arXiv's list. Try again in a few minutes.\" (390)", () => { const m = said(rec, t), r = eq(m.map(m => m.text).join(" / "), "GitHub could not read arXiv's list. Try again in a few minutes."); return r !== true ? r : m[0].t < gh.feed.end - 100 ? "before it failed" : m[0].t > gh.feed.end + 7000 ? `${((m[0].t - gh.feed.end) / 1000).toFixed(1)} s after` : true; });
  await check("S3", "the run failed: the check ends (the line goes) (390)", () => eq(seq(periods(rec, t - 400)), "- 1 -"));
  await pg.close(); srv.stop();
}
// F before E, and P (F's) incomplete: the check ends with arXiv's part (S3: the job makes E's picks only)
async function twoBeforeThree() {
  const srv = await serve("two-three"), p = have => picksMon({n: 3, have, total: 50, complete: false}, have > 20 ? LATER : undefined);
  library(srv, {feed: feedMon(), picks: p(20), next: {"feed.json": feedMon(IN2, IN), "picks.json": p(30)}, runs: both({ms: 600, ms2: 900})});
  const pg = await openPage(srv, DESK);
  await pg.waitFor(() => !!__sst.line(), [], 5000); await sleep(600);
  const t = await press(pg); await ended(pg, t); await sleep(3000);
  const rec = await pg.rec();
  await check("S1", "F still before E, its P incomplete: no picks' part: states 3, 1, 3 (1400)", () => eq(seq(periods(rec, t - 400)), "3 1 3"));
  await check("S4", "there too \"arXiv has not posted Tuesday's papers yet.\" (1400)", () => { const m = said(rec, t).map(m => m.text); return m.includes("arXiv has not posted Tuesday's papers yet.") && !m.includes("No new papers since the last check.") ? true : m.join(" / ") || "no message"; });
  note(`(1400) F before E, P (Monday's) incomplete at the end, the messages: ${said(rec, t).map(m => m.text).join(" / ")}`);
  await pg.close(); srv.stop();
}
// no picks.json: no picks' part
async function noPicksFile() {
  const srv = await serve("nopicks");
  library(srv, {feed: feedMon(), picks: null, next: {"feed.json": feedTue(IN2)}, runs: {"feed.yml": run(FEED_STEPS, 600, {files: {"feed.json": ".next/feed.json"}})}});
  const pg = await openPage(srv, DESK);
  await pg.waitFor(() => !!__sst.line(), [], 5000); await sleep(600);
  const t = await press(pg); await over(pg, 25000); await sleep(2500);
  const rec = await pg.rec();
  await check("S1", "without picks.json a check has arXiv's part only: 3, 1, no line (1400)", () => eq(seq(periods(rec, t - 400)), "3 1 -"));
  await check("S4", "without picks.json: \"67 new papers.\" only (1400)", () => eq(said(rec, t).map(m => m.text).join(" / "), "67 new papers."));
  await pg.close(); srv.stop();
}
// GitHub tells, and the new day's papers and its picks, all of them, are in at the same moment (another device's check, a
// scheduled run): no picks' part, and the top card stays
async function together() {
  const srv = await serve("together");
  library(srv, {feed: feedMon(), picks: picksMon(), next: {"feed.json": feedTue(IN2), "picks.json": picksTue(whole, LATER)},
    runs: {"feed.yml": run(FEED_STEPS, 600, {files: {"picks.json": ".next/picks.json", "feed.json": ".next/feed.json"}})}});
  const pg = await openPage(srv, DESK);
  await pg.waitFor(() => !!__sst.line(), [], 5000); await sleep(600);
  const top0 = await pg.fn(() => { const c = __sst.topCard(); return c && c.getAttribute("data-id"); });
  const t = await press(pg); await over(pg, 25000); await sleep(2500);
  const rec = await pg.rec();
  note(`(1400) papers and picks at once, the states: ${seq(periods(rec, t - 400))}`);
  await check("S6", "the new day's papers and picks in at once: the picks join the deck, the top card stays (1400)", async () => {
    const c = rec.card.filter(([x]) => x >= t - 100).map(([, v]) => v).find(v => !v || v.id !== top0), b = await pg.fn(() => __sst.badge());
    return c !== undefined ? `the top card became ${c && c.id}, was ${top0}` : b === "11" ? true : `the count is ${b}, not 11`;
  });
  await pg.close(); srv.stop();
}
// GitHub does not tell: no answers about runs at all (404), or the jobs' question fails
async function notTold(how) {
  const srv = await serve("nottold-" + how), jobs = how === "jobs", w = jobs ? "(the jobs' question fails, 1400)" : "(404, 390)";
  const next = {"feed.json": feedTue(IN2), "picks.json": picksTue(whole, LATER)};
  library(srv, {feed: feedMon(), picks: picksMon(), next, runs: jobs ? {fail: {jobs: 500}, "feed.yml": run(FEED_STEPS, 900)} : null});
  const pg = await openPage(srv, jobs ? DESK : PHONE);
  await pg.waitFor(() => !!__sst.line(), [], 5000); await sleep(600);
  const top0 = await pg.fn(() => { const c = __sst.topCard(); return c && c.getAttribute("data-id"); });
  const t = await press(pg);
  await sleep(9000);                                     // (no news for a while: the check goes on)
  const mid = await pg.rec(), p1 = periods(mid, t);
  await check("S3", `GitHub does not tell: the bar runs without an amount ${w}`, () => {
    const p = p1.find(p => p.state === "1"); if (!p) return "no state 1";
    const late = p.evs.filter(([x]) => x > t + 4500).concat([p.evs[p.evs.length - 1]]), bad = late.find(([, v]) => !v.bar || !v.bar.indet || v.bar.val !== null);
    return bad ? "the bar: " + JSON.stringify(bad[1].bar) : true;
  });
  await check("S3", `GitHub does not tell: the check goes on, without a message ${w}`, () => (p1[p1.length - 1].state !== "1" ? "the states: " + seq(p1) : said(mid, t).length ? said(mid, t)[0].text : true));
  const t2 = Date.now();
  writeJ(path.join(srv.lib, "picks.json"), next["picks.json"]); writeJ(path.join(srv.lib, "feed.json"), next["feed.json"]);
  const m = await pg.waitFor(() => { const m = __sst.msg(); return m && m.text; }, [], 16000), dt = Date.now() - t2;
  await check("S3", `GitHub does not tell: feed.json is watched, and its papers come in ${w}`, () => (m === null ? "no message in 16 s" : eq(m, "67 new papers.")));
  await over(pg, 20000); await sleep(1500);
  const rec = await pg.rec();
  note(`${w} the papers told ${(dt / 1000).toFixed(1)} s after feed.json changed; the states: ${seq(periods(rec, t))}`);
  await check("S6", `GitHub does not tell: the new day's picks join the deck, the top card stays ${w}`, async () => {
    const c = rec.card.filter(([x]) => x >= t - 100).map(([, v]) => v).find(v => !v || v.id !== top0), b = await pg.fn(() => __sst.badge());
    return c !== undefined ? `the top card became ${c && c.id}, was ${top0}` : b === "11" ? true : `the count is ${b}, not 11`;
  });
  await check("S3", `GitHub does not tell: the check ends, the day complete, no line ${w}`, () => { const p = periods(rec, t); return p[p.length - 1].state === null ? true : "the states: " + seq(p); });
  await pg.close(); srv.stop();
}
// a check the app starts by itself (the list older than arXiv's last announcement): the new papers' message only
async function byItself(how) {
  const srv = await serve("auto-" + how), before = "2026-12-14T09:00:00+00:00", w = "(390)";
  const runs = how === "new" ? both({ms: 800, ms2: 800}) : {"feed.yml": run(FEED_STEPS, 500, {conclusion: how === "failed" ? "failure" : "success"})};
  library(srv, {feed: feedMon(before), picks: picksMon(), next: {"feed.json": feedTue(IN2), "picks.json": picksTue(half, LATER)}, runs});
  const t = Date.now(), pg = await openPage(srv, PHONE);
  const went = await until(() => posts(srv, "feed.yml", t).length, 8000);
  await check("S3", `by itself, a list older than the last announcement: feed.yml (${how}) ${w}`, () => (went ? true : "no feed.yml"));
  if (went) {
    if (how === "new") await ended(pg, t); else { await until(() => (ghRuns(srv, t - 100).feed || {}).end, 20000); await pg.waitFor(() => __sst.R.ev.some(e => e.v.state === "1") && __sst.line() && __sst.line().getAttribute("data-state") === "3", [], 12000); }
    await sleep(4000);
    const rec = await pg.rec(), ps = periods(rec).filter(p => p.state), st = seq(ps).replace(/^3 /, "");
    await check("S1", `by itself (${how}): the line says it ${w}`, () => eq(st, how === "new" ? "1 2 5" : "1 3"));
    await check("S4", how === "new" ? `by itself: "67 new papers." and nothing after it ${w}` : `by itself, ${how === "none" ? "nothing new" : "the run failed"}: no message ${w}`, () => eq(said(rec).map(m => m.text).join(" / "), how === "new" ? "67 new papers." : ""));
  }
  await pg.close(); srv.stop();
}
// S6's other half, and D12's 45 minutes: the app opened again
async function openedAgain() {
  const srv = await serve("again"), best = idsOf(TUE, 20)[19];
  library(srv, {feed: feedTue(), picks: picksTue(half)});
  const t = Date.now(), pg = await openPage(srv, PHONE);
  await until(() => posts(srv, "picks.yml", t).length, 5000); await sleep(800);
  const first = await pg.fn(() => { const c = __sst.topCard(); return c && c.getAttribute("data-id"); });
  library(srv, {feed: feedTue(), picks: picksTue({n: 7, have: 66, total: 111, complete: false, first: [best]}, LATER)});
  const t1 = Date.now();
  await pg.explore();
  const top = await pg.waitFor(id => { const c = __sst.topCard(); return c && c.getAttribute("data-id") === id && id; }, [best], 6000); await sleep(1500);
  const rec = await pg.rec();
  await check("S6", "as the app opens, the kept copies giving way to the library's lists, D2's order holds (390)", async () => (first !== idsOf(TUE, 1)[0] ? "the first top card was " + first : top ? true : "the top card is " + (await pg.fn(() => { const c = __sst.topCard(); return c && c.getAttribute("data-id"); }))));
  await check("S2", "opened again, with the kept copies: the line is there as Explore is first drawn, without an animation (390)", () => drawnAtOnce(rec));
  await check("S1", "opened again: the line follows the fresh lists (390)", async () => eq((await pg.fn(() => __sst.look())).text, INSP(66, 111)));
  await check("D12", "not again within 45 minutes (390)", async () => { await sleep(3000); return eq(posts(srv, "picks.yml", t1).length, 0); });
  await pg.setClock(NOW + 46 * 60000);
  const t2 = Date.now(); await pg.explore();
  await check("D12", "again after 45 minutes (390)", async () => { await until(() => posts(srv, "picks.yml", t2).length, 6000); await sleep(1000); return eq(posts(srv, "picks.yml", t2).length, 1); });
  await pg.close(); srv.stop();
}

// ------------------------------------------------------------------ main
async function main() {
  SITE = path.join(TMP, "site");
  const b = spawnSync("python3", [path.join(REPO, "epsilon_viewer.py"), "build", "-q", SITE]);
  if (b.status !== 0) { console.error("build failed:\n" + b.stderr); process.exit(2); }
  fs.mkdirSync(path.join(TMP, "none"));
  const port = await freePort();
  const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(TMP, "chrome")}`, "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--hide-scrollbars", "--mute-audio", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
    "--window-size=1400,900", "about:blank"], {stdio: ["ignore", "ignore", "pipe"]});
  procs.push(chrome);
  chrome.stderr.on("data", d => { try { fs.appendFileSync(path.join(TMP, "chrome.err"), d); } catch (e) {} });
  const ws = await until(async () => { try { return (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl; } catch (e) { return null; } }, 15000, 100);
  if (!ws) { console.error("Chrome did not start"); process.exit(2); }
  cdp = await CDP.connect(ws);
  // a scenario's lines come together, as it ends
  const go = async (name, f) => {
    if (ONLY && !name.includes(ONLY)) return;
    const lines = [];
    await out.run(lines, async () => { note("---- " + name); try { await f(); } catch (e) { fail(name, "the scenario stopped", String((e && e.message) || e).split("\n")[0]); } });
    console.log(lines.join("\n"));
  };
  // the animations first, alone (their frames are counted); then the rest, some at a time
  for (const size of [PHONE, DESK]) await go("comes and goes, " + size.name, () => comesAndGoes(size));
  const jobs = [["at rest, 390", () => statics(PHONE)], ["at rest, 1400", () => statics(DESK)], ["without src.run, 390", () => noRun(PHONE)], ["without src.run, 1400", () => noRun(DESK)],
    ["the whole way, 390", () => wholeWay(PHONE)], ["the whole way, 1400", () => wholeWay(DESK)], ["from the sheet, 390", () => fromSheet(PHONE)], ["from the sheet, 1400", () => fromSheet(DESK)],
    ["from the sheet, not in yet", fromSheetNotIn], ["the message's Details, 390", () => detailsOfMessage(PHONE)], ["the message's Details, 1400", () => detailsOfMessage(DESK)], ["not posted yet, pulled down", notPosted], ["the run fails", runFails],
    ["2 before 3", twoBeforeThree], ["no picks.json", noPicksFile], ["papers and picks at once", together], ["GitHub does not tell (404)", () => notTold("404")], ["GitHub does not tell (jobs)", () => notTold("jobs")],
    ["by itself, new", () => byItself("new")], ["by itself, none", () => byItself("none")], ["by itself, failed", () => byItself("failed")], ["opened again", openedAgain]];
  const next = async () => { for (let j; (j = jobs.shift());) await go(...j); };
  await Promise.all([next(), next(), next(), next()]);
  const rules = [...new Set(failed)];
  console.log(`\n${nOk} ok, ${nFail} FAIL` + (rules.length ? ` (rules failing: ${rules.join(" ")})` : ""));
  if (KEEP) console.log("kept: " + TMP);
  try { cdp.ws.close(); } catch (e) {}
  process.exit(nFail ? 1 : 0);
}
main().catch(e => { console.error("crashed: " + (e && e.stack || e)); process.exit(2); });
