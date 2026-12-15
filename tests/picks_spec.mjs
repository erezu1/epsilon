#!/usr/bin/env node
// Daily picks, checked against its spec (docs/picks-design.md) and nothing else: the deck's rules D1-D12, Explore's
// marks E1-E4, the Taste tab T1-T4. Written from the spec alone (not from the code), using only the element names of
// the spec's "Hooks" section, visible text and roles (and, for Explore's own rows, its arXiv links).
//
//   node tests/picks_spec.mjs <repo-dir> [--keep]
//
// It builds a site from <repo-dir>, makes library copies in a temporary folder (library.json, reading.json,
// config.json, feed.json from the library below; picks.json, taste.json, swipes.json from tests/picks-fixtures/),
// serves each with a GitHub stand-in (tests/mockgh.py: raw reads, reads with sha, PUTs checked by sha, POSTs logged)
// and drives headless Chrome over its DevTools protocol (Node's own WebSocket; no packages). Ports 9461-9469.
// Every check prints "ok <rule> <what>" or "FAIL <rule> <what>: <detail>"; the exit code is 1 on any FAIL.
// --keep leaves the temporary folder (sites, libraries, Chrome's profile, the stand-ins' logs) in place.
//
// What the test does to the copies (the fixtures themselves are used as they are):
// - feed.json keeps only the days up to picks.json's newest (the library's feed grows every day; the fixtures don't).
// - The page's clock is fixed at 2026-12-12 12:00 UTC (plus the time the test has run), the fixtures' next day, so
//   "the last 10 days" and the 45 minutes of D12 mean the same on any day the test is run.
// - "feedSeen" is set to the day before picks.json's oldest day, so Explore shows the fixtures' days (as the app does
//   with days not seen yet on this device).
// - taste.json follows one more name by name (an author of a day's paper that is not a pick), for E3: none of the
//   fixture's followed people wrote a paper on those days.
// - One pick gets a fifth `why` (for D3's "at most four").
// (tests/picks-fixtures/taste.json has "perDay": [3], the spec's form since 12 Dec 2026: the fewest a day, no most.)
import {spawn, spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import {fileURLToPath} from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const KEEP = argv.includes("--keep");
const REPO = path.resolve(argv.find(a => !a.startsWith("--")) || path.join(HERE, ".."));
const LIBSRC = process.env.EPSILON_LIBRARY ||
  "/Users/urbach/Library/CloudStorage/GoogleDrive-erez.urbach@gmail.com/My Drive/code_proj/epsilon/library";
const FIX = path.join(HERE, "picks-fixtures");
const MOCK = path.join(HERE, "mockgh.py");
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORTS = [9461, 9462, 9463, 9464, 9465, 9466, 9467, 9468, 9469];
const NOW = Date.parse("2026-12-12T12:00:00Z");
const PHONE = {width: 390, height: 844, mobile: true};
const DESK = {width: 1400, height: 900, mobile: false};

const sleep = ms => new Promise(r => setTimeout(r, ms));
const readJ = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return null; } };
const writeJ = (f, d) => fs.writeFileSync(f, JSON.stringify(d, null, 1) + "\n");
const norm = s => String(s == null ? "" : s).replace(/[    ]/g, " ").replace(/[‘’ʼ]/g, "'").replace(/\s+/g, " ").trim();

// ------------------------------------------------------------------ results
let nOk = 0, nFail = 0;
const failed = [];
function ok(rule, what) { nOk++; console.log(`ok ${rule} ${what}`); }
function fail(rule, what, detail) { nFail++; failed.push(rule); console.log(`FAIL ${rule} ${what}: ${detail}`); }
// fn returns true (passed) or a string saying what was wrong; a throw is a FAIL with its message
async function check(rule, what, fn) {
  try {
    const r = await fn();
    if (r === true) ok(rule, what);
    else fail(rule, what, typeof r === "string" ? r : "got " + JSON.stringify(r));
  } catch (e) {
    fail(rule, what, String((e && e.message) || e).split("\n")[0]);
  }
}
function note(s) { console.log("# " + s); }

// ------------------------------------------------------------------ the fixtures and what they imply
const PICKS = readJ(path.join(FIX, "picks.json"));
const SWIPES = readJ(path.join(FIX, "swipes.json")) || {};
const TASTE = readJ(path.join(FIX, "taste.json"));
if (!PICKS || !TASTE) { console.error("missing fixtures in " + FIX); process.exit(2); }
const DAYS = PICKS.days.slice(0, 10);
const NEWEST = DAYS[0].day, OLDEST = DAYS[DAYS.length - 1].day;
const dayBefore = d => new Date(Date.parse(d + "T12:00:00Z") - 86400000).toISOString().slice(0, 10);
const paperOf = id => { for (const d of PICKS.days) if (d.papers[id]) return Object.assign({day: d.day}, d.papers[id]); return null; };
const itemOf = id => { for (const d of PICKS.days) if (d.items && d.items[id]) return d.items[id]; return null; };
const dayOfPick = id => { for (const d of PICKS.days) if (d.picks.includes(id)) return d.day; return null; };
// D2: undecided by day (newest first), then pick order; later ones by their `at`
function queueOf(swipes) {
  const und = [], later = [];
  for (const d of DAYS) for (const id of d.picks) {
    const s = swipes[id];
    if (!s) und.push(id); else if (s.v === "later") later.push([s.at, id]);
  }
  later.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return {und, later: later.map(x => x[1])};
}
const Q = queueOf(SWIPES).und;
const SWIPED_NO = Object.keys(SWIPES).filter(id => SWIPES[id].v === "no");

// ------------------------------------------------------------------ ports, processes, temporary files
function portFree(p) {
  return new Promise(res => {
    const s = net.createServer();
    s.once("error", () => res(false));
    s.listen(p, "127.0.0.1", () => s.close(() => res(true)));
  });
}
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "picks-spec-"));
const procs = [];
function cleanup() {
  for (const p of procs) { try { p.kill("SIGKILL"); } catch (e) {} }
  if (!KEEP) { try { fs.rmSync(TMP, {recursive: true, force: true}); } catch (e) {} }
}
process.on("exit", cleanup);
process.on("SIGINT", () => { cleanup(); process.exit(130); });

function startMock(port, site, lib) {
  const p = spawn("python3", [MOCK, String(port), site, lib], {stdio: ["ignore", "pipe", "pipe"]});
  procs.push(p);
  const srv = {port, site, lib, log: [], origin: `http://127.0.0.1:${port}`};
  let buf = "";
  p.stdout.on("data", d => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) { srv.log.push({t: Date.now(), line: buf.slice(0, i)}); buf = buf.slice(i + 1); }
  });
  p.stderr.on("data", d => fs.appendFileSync(path.join(TMP, `mock-${port}.err`), d));
  return srv;
}
const posts = (srv, re, since = 0) => srv.log.filter(l => l.t >= since && /^POST /.test(l.line) && re.test(l.line));
const puts = (srv, file, since = 0) => srv.log.filter(l => l.t >= since && l.line.startsWith("PUT /" + file + " "));
async function waitHttp(url, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const r = await fetch(url); if (r.status < 500) return true; } catch (e) {} await sleep(100); }
  return false;
}
async function waitFile(file, pred, ms) {
  const end = Date.now() + ms;
  let d;
  while (true) { d = readJ(file); try { if (pred(d)) return d; } catch (e) {} if (Date.now() > end) return null; await sleep(150); }
}

// ------------------------------------------------------------------ Chrome over its protocol
class CDP {
  constructor(ws) { this.ws = ws; this.n = 0; this.pending = new Map(); }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("cannot connect to Chrome")); });
    const c = new CDP(ws);
    ws.onmessage = e => {
      const m = JSON.parse(typeof e.data === "string" ? e.data : Buffer.from(e.data).toString());
      if (!m.id) return;
      const p = c.pending.get(m.id);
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

// in the page: small helpers under one name (window.__pst), put there before the app's own scripts
function pageHelpers() {
  const H = window.__pst = {};
  H.norm = s => String(s == null ? "" : s).replace(/[    ]/g, " ").replace(/[‘’ʼ]/g, "'").replace(/\s+/g, " ").trim();
  H.opacity = el => { let o = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) o *= parseFloat(getComputedStyle(e).opacity || "1"); return o; };
  H.shown = el => {            // laid out and not hidden (opacity aside)
    if (!el || !el.isConnected) return false;
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) { if (e.hidden) return false; if (getComputedStyle(e).display === "none") return false; }
    if (getComputedStyle(el).visibility === "hidden") return false;
    const r = el.getBoundingClientRect();
    return r.width >= 1 && r.height >= 1;
  };
  H.vis = el => H.shown(el) && H.opacity(el) > 0.05;
  H.rect = el => { const r = el.getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, x: r.left + r.width / 2, y: r.top + r.height / 2}; };
  H.deck = () => document.getElementById("picks-deck");
  H.top = () => { const d = H.deck(); return d ? d.querySelector(".pick-card[data-top]") : null; };
  H.topId = () => { const t = H.top(); return t && H.vis(t) ? t.getAttribute("data-id") : null; };
  H.cards = () => { const d = H.deck(); return d ? [...d.querySelectorAll(".pick-card[data-id]")] : []; };
  H.badge = () => { const b = [...document.querySelectorAll(".picks-badge")].find(H.vis); return b ? H.norm(b.textContent) : null; };
  H.tabs = () => { const tl = [...document.querySelectorAll('[role="tablist"]')].find(H.vis); return tl ? [...tl.querySelectorAll('[role="tab"]')] : []; };
  H.on = el => !!el && ["aria-selected", "aria-checked", "aria-pressed"].some(a => el.getAttribute(a) === "true");
  H.explore = () => document.querySelector('[data-pane="app:new"]') || document.body;
  H.idOf = a => { const m = /arxiv\.org\/abs\/([^?#]+)/.exec(a.getAttribute("href") || ""); return m ? decodeURIComponent(m[1]).replace(/v\d+$/, "") : null; };
  H.rows = () => {
    const out = [], seen = new Set();
    H.explore().querySelectorAll('a[href*="arxiv.org/abs/"]').forEach(a => {
      if (a.closest("#picks-deck")) return;
      const li = a.closest("li"), id = H.idOf(a);
      if (!li || !id || seen.has(id) || !H.shown(li)) return;
      seen.add(id); out.push({id, li});
    });
    return out;
  };
  H.rowIds = () => H.rows().map(r => r.id);
  H.row = id => { const r = H.rows().find(r => r.id === id); return r ? r.li : null; };
  // the deepest element under root whose text includes (or is) the text; vis: shown and not transparent
  H.find = (root, text, exact, any) => {
    if (!root) return null;
    const want = H.norm(text);
    let best = null;
    root.querySelectorAll("*").forEach(e => {
      const t = H.norm(e.textContent);
      if ((exact ? t === want : t.includes(want)) && (any ? H.shown(e) : H.vis(e))) best = e;
    });
    return best;
  };
  H.textRect = (root, text) => {      // where a piece of text is drawn (its first occurrence under root)
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) {
      const i = n.data.indexOf(text);
      if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + text.length); const b = r.getBoundingClientRect(); return {left: b.left, top: b.top, right: b.right, bottom: b.bottom}; }
    }
    return null;
  };
  H.scroller = el => {
    for (let e = el && el.parentElement; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (/(auto|scroll)/.test(cs.overflowY) && e.scrollHeight > e.clientHeight + 1) return e;
    }
    return document.scrollingElement;
  };
  H.rot = el => {              // the largest rotation (degrees) on the card, its parent or its children
    let best = 0;
    const one = e => {
      const t = getComputedStyle(e).transform;
      let a, b;
      if (/^matrix\(/.test(t)) [a, b] = t.slice(7, -1).split(",").map(Number);
      else if (/^matrix3d\(/.test(t)) [a, b] = t.slice(9, -1).split(",").map(Number);
      else return;
      const d = Math.atan2(b, a) * 180 / Math.PI;
      if (Math.abs(d) > Math.abs(best)) best = d;
    };
    if (!el) return 0;
    one(el); if (el.parentElement) one(el.parentElement); [...el.children].forEach(one);
    return best;
  };
  H.rgb = s => {
    const c = H._c || (H._c = document.createElement("canvas").getContext("2d", {willReadFrequently: true}));
    c.clearRect(0, 0, 1, 1); c.fillStyle = "rgba(0,0,0,0)"; c.fillStyle = s; c.fillRect(0, 0, 1, 1);
    const d = c.getImageData(0, 0, 1, 1).data;
    return {r: d[0], g: d[1], b: d[2], a: d[3] / 255};
  };
  H.hue = s => {               // null when grey or transparent
    const {r, g, b, a} = H.rgb(s);
    if (a < 0.1) return null;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx - mn < 40) return null;
    let h;
    if (mx === r) h = ((g - b) / (mx - mn)) % 6; else if (mx === g) h = (b - r) / (mx - mn) + 2; else h = (r - g) / (mx - mn) + 4;
    return (h * 60 + 360) % 360;
  };
  // a label shown during a drag: its effective opacity, its place, the first saturated hue on it or around it
  H.label = text => {
    const d = H.deck();
    if (!d) return null;
    const want = H.norm(text).toLowerCase();
    let el = null;                // the deepest element that says it (and little else), on the top card first; no buttons
    for (const root of [H.top(), d]) {
      if (!root || el) continue;
      root.querySelectorAll("*").forEach(e => {
        if (e.closest("button") || !H.shown(e)) return;
        const t = H.norm(e.textContent).toLowerCase();
        if (t.includes(want) && t.length <= want.length + 4) el = e;
      });
    }
    if (!el) return null;
    let hue = null;
    for (let e = el; e && e !== d && hue === null; e = e.parentElement) {
      const cs = getComputedStyle(e);
      for (const c of [cs.color, cs.backgroundColor, cs.borderTopColor, cs.borderLeftColor]) { const h = H.hue(c); if (h !== null) { hue = h; break; } }
    }
    return {op: H.opacity(el), rect: H.rect(el), hue};
  };
  // what sticks out of the screen at its sides (not inside something that scrolls or clips sideways)
  H.overflow = roots => {
    const bad = [], vw = document.documentElement.clientWidth;
    const clipped = e => {
      for (let p = e.parentElement; p; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox !== "visible") { const r = p.getBoundingClientRect(); return r.left >= -1 && r.right <= vw + 1; }
      }
      return false;
    };
    roots.filter(Boolean).forEach(root => [root, ...root.querySelectorAll("*")].forEach(e => {
      if (bad.length > 4 || !H.vis(e) || getComputedStyle(e).position === "fixed") return;
      const r = e.getBoundingClientRect();
      if ((r.right > vw + 1 || r.left < -1) && !clipped(e))
        bad.push(e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + " " + Math.round(r.left) + ".." + Math.round(r.right) + " '" + H.norm(e.textContent).slice(0, 30) + "'");
    }));
    if (document.documentElement.scrollWidth > vw + 1) bad.push("page scrollWidth " + document.documentElement.scrollWidth + " > " + vw);
    return bad;
  };
  // heights of an element frame by frame, for ms
  H.rec = (sel, ms) => new Promise(res => {
    const data = [], t0 = performance.now();
    (function f() {
      const el = typeof sel === "function" ? sel() : document.querySelector(sel);
      data.push([performance.now() - t0, el ? el.getBoundingClientRect().height : -1]);
      if (performance.now() - t0 < ms) requestAnimationFrame(f); else res(data);
    })();
  });
  // the message with an Undo (D6)
  H.undo = () => [...document.querySelectorAll("button[data-pick-undo]")].find(H.vis) || null;
  H.message = () => {
    const u = H.undo();
    if (u) { const m = u.closest('[role="status"],[role="alert"]') || u.parentElement.parentElement || u.parentElement; return H.norm(m.textContent); }
    const s = [...document.querySelectorAll('[role="status"],[role="alert"]')].find(H.vis);
    return s ? H.norm(s.textContent) : "";
  };
  H.act = a => {
    const d = H.deck(), t = H.top();
    if (!d) return null;
    const mine = t && [...t.querySelectorAll('button[data-pick-act="' + a + '"]')].find(H.vis);
    return mine || [...d.querySelectorAll('button[data-pick-act="' + a + '"]')].find(b => H.vis(b) && !b.closest(".pick-card:not([data-top])")) || null;
  };
  H.done = () => { const d = document.getElementById("picks-done"); return d && H.vis(d) ? d : null; };
  H.taste = k => document.querySelector('[data-taste="' + k + '"]');
  H.chips = k => { const s = H.taste(k); return s ? [...s.querySelectorAll(".taste-chip")].filter(H.vis).map(c => { const x = c.cloneNode(true); x.querySelectorAll("button").forEach(b => b.remove()); return H.norm(x.textContent); }) : null; };
}

// the page's clock: fixed at NOW (plus the time since the test began), so the fixtures are "recent" on any day
const T0 = Date.now();
const clockSource = extra => `(() => { const D = Date, S = ${NOW - T0 + extra};
  function F(...a) { if (!new.target) return new D(D.now() + S).toString(); return a.length ? new D(...a) : new D(D.now() + S); }
  F.prototype = D.prototype; F.now = () => D.now() + S; F.parse = D.parse; F.UTC = D.UTC;
  Object.defineProperty(F, "name", {value: "Date"}); window.Date = F; })();`;

let cdp;
const KEYS = {ArrowLeft: [37, "ArrowLeft"], ArrowRight: [39, "ArrowRight"], ArrowDown: [40, "ArrowDown"], ArrowUp: [38, "ArrowUp"], " ": [32, "Space"], Enter: [13, "Enter"]};
class Page {
  constructor(sid, ctx, srv, size) { this.sid = sid; this.ctx = ctx; this.srv = srv; this.size = size; this.clockId = null; }
  send(m, p) { return cdp.send(m, p, this.sid); }
  async eval(expr) {
    const r = await this.send("Runtime.evaluate", {expression: expr, awaitPromise: true, returnByValue: true});
    if (r.exceptionDetails) throw new Error("in the page: " + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    return r.result.value;
  }
  fn(f, ...args) { return this.eval(`(${f})(...${JSON.stringify(args)})`); }
  async waitFor(f, args = [], ms = 5000, every = 100) {
    const end = Date.now() + ms;
    while (true) {
      try { const v = await this.fn(f, ...args); if (v) return v; } catch (e) {}
      if (Date.now() > end) return null;
      await sleep(every);
    }
  }
  async setClock(extra) {
    if (this.clockId) await this.send("Page.removeScriptToEvaluateOnNewDocument", {identifier: this.clockId});
    this.clockId = (await this.send("Page.addScriptToEvaluateOnNewDocument", {source: clockSource(extra)})).identifier;
  }
  async goto(url) {
    await this.send("Page.navigate", {url});
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      try { if (await this.eval(`location.origin + location.pathname === ${JSON.stringify(url)} && document.readyState === "complete"`)) return; } catch (e) {}
      await sleep(100);
    }
    throw new Error("page did not load: " + url);
  }
  async reload() {
    const url = await this.eval("window.__pstOld = 1, location.href");
    await this.send("Page.reload", {ignoreCache: true});
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      try { if (await this.eval(`!window.__pstOld && document.readyState === "complete"`)) break; } catch (e) {}
      await sleep(100);
    }
    await this.appReady();
    return url;
  }
  async appReady() { return this.waitFor(() => __pst.tabs().length >= 2, [], 15000); }
  // a tap on a phone, a click elsewhere
  async clickAt(x, y) {
    if (this.size.mobile) { await this.send("Input.synthesizeTapGesture", {x, y, gestureSourceType: "touch"}); return; }
    await this.send("Input.dispatchMouseEvent", {type: "mouseMoved", x, y});
    await this.send("Input.dispatchMouseEvent", {type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1});
    await this.send("Input.dispatchMouseEvent", {type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1});
  }
  // f returns the element (in the page); it is brought into view first
  async click(f, ...args) {
    const r = await this.fn(`(...a) => { const el = (${f})(...a); if (!el || !__pst.shown(el)) return null;
      const r0 = el.getBoundingClientRect(); if (r0.top < 60 || r0.bottom > innerHeight - 20) el.scrollIntoView({block: "center"});
      return __pst.rect(el); }`, ...args);
    if (!r) throw new Error("nothing to click");
    await sleep(80);
    const r2 = await this.fn(`(...a) => { const el = (${f})(...a); return el ? __pst.rect(el) : null; }`, ...args);
    await this.clickAt((r2 || r).x, (r2 || r).y);
    return r2 || r;
  }
  async key(k) {
    const [code, name] = KEYS[k] || [0, k];
    const text = k === " " ? " " : k === "Enter" ? "\r" : undefined;
    await this.send("Input.dispatchKeyEvent", {type: text ? "keyDown" : "rawKeyDown", key: k, code: name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code, text});
    await this.send("Input.dispatchKeyEvent", {type: "keyUp", key: k, code: name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code});
  }
  async type(s) { await this.send("Input.insertText", {text: s}); }
  // a one-finger drag (phone) or a mouse drag (wide); stops at each point of `path` ([dx, dy, ms]), calling at(i)
  async drag(x, y, path, {hold = 150, at = null, fast = false} = {}) {
    const touch = this.size.mobile;
    const ev = (type, px, py) => touch
      ? this.send("Input.dispatchTouchEvent", {type, touchPoints: type === "touchEnd" ? [] : [{x: px, y: py, id: 1}]})
      : this.send("Input.dispatchMouseEvent", {type, x: px, y: py, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1});
    await ev(touch ? "touchStart" : "mousePressed", x, y);
    let cx = x, cy = y;
    for (let i = 0; i < path.length; i++) {
      const [dx, dy, ms] = path[i], steps = Math.max(2, Math.round(ms / 16)), fx = cx, fy = cy;
      for (let s = 1; s <= steps; s++) {
        cx = fx + (x + dx - fx) * s / steps; cy = fy + (y + dy - fy) * s / steps;
        await ev(touch ? "touchMove" : "mouseMoved", cx, cy);
        if (!fast) await sleep(16);
      }
      if (at) await at(i);
    }
    if (hold) { await sleep(hold); await ev(touch ? "touchMove" : "mouseMoved", cx, cy); await sleep(30); await ev(touch ? "touchMove" : "mouseMoved", cx, cy); }
    await ev(touch ? "touchEnd" : "mouseReleased", cx, cy);
  }
  async close() {
    try { await cdp.send("Target.disposeBrowserContext", {browserContextId: this.ctx}); } catch (e) {}
  }
}
const H = {
  topId: pg => pg.eval("__pst.topId()"),
  deck: pg => pg.eval("!!__pst.deck()"),
};

// a fresh browser profile (its own storage) on the stand-in's site, with the app's settings stored before it starts
async function openPage(srv, size, prefs, extraClock = 0) {
  const {browserContextId} = await cdp.send("Target.createBrowserContext", {disposeOnDetach: true});
  const {targetId} = await cdp.send("Target.createTarget", {url: "about:blank", browserContextId});
  const {sessionId} = await cdp.send("Target.attachToTarget", {targetId, flatten: true});
  const pg = new Page(sessionId, browserContextId, srv, size);
  await pg.send("Page.enable");
  await pg.send("Runtime.enable");
  await pg.send("Emulation.setDeviceMetricsOverride", {width: size.width, height: size.height, deviceScaleFactor: size.mobile ? 3 : 1, mobile: size.mobile});
  await pg.send("Emulation.setTouchEmulationEnabled", size.mobile ? {enabled: true, maxTouchPoints: 5} : {enabled: false});
  await pg.send("Emulation.setFocusEmulationEnabled", {enabled: true});
  await pg.setClock(extraClock);
  await pg.send("Page.addScriptToEvaluateOnNewDocument", {source: `(${pageHelpers})();`});
  await pg.goto(srv.origin + "/__setup");                 // (the stand-in's "not found": the origin, without the app)
  await pg.eval(`localStorage.clear(); localStorage.setItem("l2m-app", ${JSON.stringify(JSON.stringify(prefs))}); true`);
  await pg.goto(srv.origin + "/");
  if (!(await pg.appReady())) throw new Error("the app did not start");
  return pg;
}
const ghPrefs = srv => ({repo: "x/y", token: "test-token", api: srv.origin + "/api", feedSeen: dayBefore(OLDEST)});

async function openExplore(pg) {
  const r = await pg.fn(() => { const t = __pst.tabs()[1]; return t ? __pst.rect(t) : null; });
  if (!r) throw new Error("no second tab in the bar");
  await pg.clickAt(r.x, r.y);
  await pg.waitFor(() => __pst.on(__pst.tabs()[1]) && __pst.rows().length > 0, [], 8000);
  await sleep(400);
}
async function openLibraryTab(pg) {
  const r = await pg.fn(() => { const t = __pst.tabs()[0]; return t ? __pst.rect(t) : null; });
  if (r) await pg.clickAt(r.x, r.y);
  await sleep(500);
}

// ------------------------------------------------------------------ the library copies
function makeLib(name, {picks = true, taste = true, swipes = true, tweak = true} = {}) {
  const dir = path.join(TMP, "lib-" + name);
  fs.mkdirSync(dir, {recursive: true});
  for (const f of ["library.json", "reading.json", "config.json"]) {
    if (fs.existsSync(path.join(LIBSRC, f))) fs.copyFileSync(path.join(LIBSRC, f), path.join(dir, f));
  }
  // the picks not in the library copy (the real library may hold some of them by now: an add must convert)
  const lj = readJ(path.join(dir, "library.json"));
  if (lj && Array.isArray(lj.papers)) {
    const ids = new Set(PICKS.days.flatMap(d => d.picks));
    lj.papers = lj.papers.filter(x => !ids.has(String(x.key || (x.arxiv && x.arxiv.id) || "").replace(/v\d+$/, "")));
    writeJ(path.join(dir, "library.json"), lj);
  }
  writeJ(path.join(dir, "feed.json"), FEED);
  if (picks) {
    const p = JSON.parse(JSON.stringify(PICKS));
    if (tweak && FIFTH) p.days.forEach(d => { if (d.papers[FIFTH.id]) d.papers[FIFTH.id].why.push(FIFTH.why); });
    writeJ(path.join(dir, "picks.json"), p);
  }
  if (taste) {
    const t = JSON.parse(JSON.stringify(TASTE));
    if (tweak && EXTRA_FOLLOW) t.follow.push({name: EXTRA_FOLLOW});
    writeJ(path.join(dir, "taste.json"), t);
  }
  if (swipes) fs.copyFileSync(path.join(FIX, "swipes.json"), path.join(dir, "swipes.json"));
  return dir;
}
let FEED, FEED_DAY = {}, FEED_ORDER = {}, EXTRA_FOLLOW = null, FIFTH = null, FOLLOW_NAMES = [];

// ================================================================== the scenarios
// ---- phone (390): the deck at first sight, Explore's marks, drags, the whole queue, the fold
async function phone(srv) {
  note("phone, 390 wide: " + srv.origin);
  const pg = await openPage(srv, PHONE, ghPrefs(srv));
  const lib = srv.lib, SW = path.join(lib, "swipes.json");
  const hasDeck = () => pg.eval("!!__pst.deck()");
  const need = async () => { if (!(await hasDeck())) throw new Error("no #picks-deck"); };

  // D8 on the Library tab, before Explore is opened
  await pg.waitFor(() => __pst.badge() !== null || !!__pst.deck(), [], 6000);
  await check("D8", "the Explore tab shows the count of undecided cards (" + Q.length + ") on opening", async () => {
    const b = await pg.waitFor(() => __pst.badge(), [], 4000);
    if (b === null) return "no visible .picks-badge";
    if (b !== String(Q.length)) return `badge says "${b}"`;
    const near = await pg.fn(() => {
      const b = [...document.querySelectorAll(".picks-badge")].find(__pst.vis), t = __pst.tabs()[1];
      if (!t) return "no Explore tab";
      const r = b.getBoundingClientRect(), q = t.getBoundingClientRect();
      return t.contains(b) || (r.left < q.right + 12 && r.right > q.left - 12 && r.top < q.bottom + 12 && r.bottom > q.top - 12) ? true : "the badge is not on the Explore tab";
    });
    return near;
  });

  await openExplore(pg);
  await pg.waitFor(() => !!__pst.topId(), [], 8000);

  await check("D1", "the deck is the first thing in Explore, above the day lists", async () => {
    await need();
    return pg.fn(() => {
      const d = __pst.deck(), rows = __pst.rows();
      if (!__pst.vis(d)) return "#picks-deck not visible";
      if (!__pst.explore().contains(d)) return "#picks-deck is not in Explore's pane";
      if (!rows.length) return "no Explore rows";
      const dr = d.getBoundingClientRect(), r0 = rows[0].li.getBoundingClientRect();
      return dr.bottom <= r0.top + 1 ? true : `deck bottom ${Math.round(dr.bottom)} below the first row's top ${Math.round(r0.top)}`;
    });
  });
  await check("D1", "the deck stands in the text column (390)", async () => {
    await need();
    return pg.fn(() => {
      const d = __pst.deck().getBoundingClientRect(), r = __pst.rows()[0].li.getBoundingClientRect();
      return d.left >= r.left - 2 && d.right <= r.right + 2 ? true : `deck ${Math.round(d.left)}..${Math.round(d.right)}, rows ${Math.round(r.left)}..${Math.round(r.right)}`;
    });
  });
  await check("D1", "the top card in full, the next two cards stacked behind it", async () => {
    await need();
    return pg.fn(q => {
      const tops = __pst.deck().querySelectorAll(".pick-card[data-top]");
      if (tops.length !== 1) return tops.length + " cards marked [data-top]";
      const top = tops[0], tr = top.getBoundingClientRect();
      if (!__pst.vis(top)) return "the top card is not visible";
      const behind = [q[1], q[2]].map(id => __pst.deck().querySelector('.pick-card[data-id="' + id + '"]'));
      if (behind.some(b => !b || !__pst.shown(b))) return "cards " + q[1] + ", " + q[2] + " not both in the deck behind the top one";
      const at = document.elementFromPoint(tr.left + tr.width / 2, tr.top + Math.min(tr.height / 2, 120));
      if (!at || !top.contains(at)) return "the top card is not on top at its center";
      const peek = behind.some(b => { const r = b.getBoundingClientRect(); return r.bottom > tr.bottom + 1 || r.top < tr.top - 1 || r.left < tr.left - 1 || r.right > tr.right + 1; });
      return peek ? true : "the cards behind do not show an edge";
    }, Q);
  });
  await check("D2", `the queue starts with the newest day's first pick (${Q[0]})`, async () => {
    await need();
    const t = await H.topId(pg);
    return t === Q[0] ? true : "top card is " + t;
  });
  await check("D2", "a pick swiped `no` in swipes.json is not in the deck (" + SWIPED_NO.join(", ") + ")", async () => {
    await need();
    const ids = await pg.eval("__pst.cards().map(c => c.getAttribute('data-id'))");
    const bad = ids.filter(i => SWIPED_NO.includes(i));
    return bad.length ? "in the deck: " + bad.join(", ") : true;
  });

  // D3: the card
  const it0 = itemOf(Q[0]), pp0 = paperOf(Q[0]);
  await check("D3", "the card's title is a link to the paper", async () => {
    await need();
    return pg.fn((id, title) => {
      const top = __pst.top();
      const a = [...top.querySelectorAll("a[href]")].find(a => __pst.norm(a.textContent).includes(__pst.norm(title).slice(0, 25)));
      if (!a) return "no link holding the title";
      const h = a.getAttribute("href");
      return h.includes(id) || h.includes(id.replace(".", "_")) ? true : "the title links to " + h;
    }, Q[0], it0.title);
  });
  await check("D3", "all the authors, wrapped (none cut)", async () => {
    await need();
    return pg.fn(authors => {
      const top = __pst.top(), t = __pst.norm(top.innerText), tr = top.getBoundingClientRect();
      const miss = authors.filter(a => !t.includes(__pst.norm(a)));
      if (miss.length) return "missing: " + miss.join(", ");
      const last = __pst.textRect(top, authors[authors.length - 1]);
      if (!last) return "the last author's name is not in one piece";
      return last.right <= tr.right + 1 && last.left >= tr.left - 1 ? true : "the last author sticks out of the card";
    }, it0.authors);
  });
  await check("D3", 'a line "hep-th · <id>" and the day', async () => {
    await need();
    const t = norm(await pg.eval("__pst.top().innerText"));
    const id = Q[0].replace(".", "\\.");
    if (!new RegExp((it0.type === "cross" ? "cross-list from " : "") + it0.category + "\\s*·\\s*" + id).test(t)) return `no "${it0.category} · ${Q[0]}" in "${t.slice(0, 160)}"`;
    const d = new Date(dayOfPick(Q[0]) + "T12:00:00Z");
    const mon = d.toLocaleString("en-US", {month: "short", timeZone: "UTC"}), dd = d.getUTCDate();
    const wk = d.toLocaleString("en-US", {weekday: "long", timeZone: "UTC"});
    const re = new RegExp(`${mon}[a-z]*\\.?\\s+${dd}\\b|\\b${dd}\\s+${mon}|${dayOfPick(Q[0])}|${wk}`, "i");
    return re.test(t) ? true : "no day (" + dayOfPick(Q[0]) + ") on the card";
  });
  await check("D3", "the why chips (the facts, strongest first)", async () => {
    await need();
    const t = norm(await pg.eval("__pst.top().innerText"));
    const whys = pp0.why.slice(0, 4).map(w => norm(w[1]));
    const miss = whys.filter(w => !t.includes(w.slice(0, Math.min(18, w.length))));
    if (miss.length) return "missing: " + miss.join(" | ");
    // (each looked for after the one before: a chip may begin with a name the authors' line has too)
    let at = t.indexOf(whys[0].slice(0, Math.min(18, whys[0].length))), ok = at >= 0;
    for (const w of whys.slice(1)) { const j = t.indexOf(w.slice(0, Math.min(18, w.length)), at + 1); if (j < 0) { ok = false; break; } at = j; }
    return ok ? true : "not in the order of picks.json";
  });
  // the abstract: clipped, and opened in place by a tap on the card's body
  const absSnip = norm(it0.abstract).replace(/\$[^$]*\$/g, " ").split(/\s+/).slice(3, 9).join(" ");
  const absEl = `() => __pst.find(__pst.top(), ${JSON.stringify(absSnip)}, false, true)`;
  await check("D3", "the abstract is clipped to the card", async () => {
    await need();
    return pg.fn(`() => { const a = (${absEl})(), top = __pst.top(); if (!a) return "the abstract's text is not on the card";
      const ar = a.getBoundingClientRect(), tr = top.getBoundingClientRect();
      if (tr.bottom - tr.top > innerHeight) return "the card is taller than the screen";
      return a.scrollHeight > a.clientHeight + 2 || ar.bottom > tr.bottom + 1 ? true : "the whole abstract shows"; }`);
  });
  let cardAnim = null, rowAnim = null, rowProf = null;
  {
    const id = await pg.fn(() => { const r = __pst.rows().find(r => [...r.li.querySelectorAll("button[aria-expanded]")].some(b => /abstract/i.test(b.textContent) && __pst.vis(b))); return r ? r.id : null; });
    if (id) {
      const btn = id => [...__pst.row(id).querySelectorAll("button[aria-expanded]")].find(b => /abstract/i.test(b.textContent));
      await pg.click(btn, id);                  // (brought into view; opened)
      await sleep(900);
      await pg.click(btn, id);                  // (shut again)
      await sleep(900);
      const r = await pg.fn(`(id) => __pst.rect((${btn})(id))`, id);
      const rec = pg.eval(`__pst.rec(() => __pst.row(${JSON.stringify(id)}), 1300)`);
      await sleep(60);
      await pg.clickAt(r.x, r.y);
      rowAnim = await rec;
      await pg.clickAt(r.x, r.y);
      await sleep(900);
      rowProf = profile(rowAnim);
      note(`Explore's abstract (${id}) opens in ${Math.round(rowProf.dur || 0)} ms, half-way at half-time ${rowProf.prog != null ? rowProf.prog.toFixed(2) : "-"}`);
    }
    await pg.eval("(() => { const r = __pst.rows()[0]; if (r) __pst.scroller(r.li).scrollTop = 0; return true; })()");
    await sleep(300);
  }
  await check("D3", "tapping the card's body opens the whole abstract in place; tapping again closes it", async () => {
    await need();
    const h0 = await pg.eval("__pst.top().getBoundingClientRect().height");
    const pt = await pg.fn(`() => { const a = (${absEl})(); const top = __pst.top(); const r = a.getBoundingClientRect(), t = top.getBoundingClientRect();
      return {x: r.left + r.width / 2, y: Math.min(r.top + 30, t.bottom - 20)}; }`);
    const rec = pg.eval(`__pst.rec(() => __pst.top(), 1300)`);
    await sleep(60);
    await pg.clickAt(pt.x, pt.y);
    cardAnim = await rec;
    const st = await pg.fn(`() => { const a = (${absEl})(), top = __pst.top(); const ar = a.getBoundingClientRect(), tr = top.getBoundingClientRect();
      return {h: tr.height, full: a.scrollHeight <= a.clientHeight + 2 && ar.bottom <= tr.bottom + 1, id: top.getAttribute("data-id")}; }`);
    if (st.id !== Q[0]) return "the tap changed the top card to " + st.id;
    if (!(st.h > h0 + 20)) return `the card did not grow (${Math.round(h0)} -> ${Math.round(st.h)})`;
    if (!st.full) return "the abstract is still cut";
    const pt2 = await pg.fn(`() => { const a = (${absEl})(); const r = a.getBoundingClientRect(); return {x: r.left + r.width / 2, y: Math.max(r.top + 30, Math.min(r.bottom - 20, innerHeight - 100))}; }`);
    await pg.clickAt(pt2.x, pt2.y);
    await sleep(1200);
    const h2 = await pg.eval("__pst.top().getBoundingClientRect().height");
    return Math.abs(h2 - h0) <= 4 ? true : `a second tap left it at ${Math.round(h2)} (was ${Math.round(h0)})`;
  });
  await check("D3", "the abstract opens with the same height animation and curve as Explore's abstracts", async () => {
    await need();
    if (!cardAnim) return "the card's abstract did not open";
    if (!rowProf) return "no Explore row with an Abstract button (test problem)";
    const a = profile(cardAnim), b = rowProf;
    if (!b.moved) return "Explore's abstract did not open (test problem)";
    if (!a.moved) return "the card did not change height";
    if (a.dur < 60) return `the card jumped (${Math.round(a.dur)} ms)`;
    const dd = Math.abs(a.dur - b.dur), dp = Math.abs(a.prog - b.prog);
    return dd <= Math.max(70, 0.3 * b.dur) && dp <= 0.2 ? true :
      `card ${Math.round(a.dur)} ms (half-time ${a.prog.toFixed(2)}), Explore ${Math.round(b.dur)} ms (half-time ${b.prog.toFixed(2)})`;
  });
  await pg.eval("(() => { const d = __pst.deck(); if (d) __pst.scroller(d).scrollTop = 0; return true; })()");
  await sleep(300);

  // E1-E3: Explore's rows, before anything is decided
  await explorerMarks(pg, "390");
  await check("390", "nothing in the deck or the marked rows is wider than the screen", async () => {
    const bad = await pg.eval(`__pst.overflow([__pst.deck(), ...__pst.rows().map(r => r.li)])`);
    return bad.length ? bad.join("; ") : true;
  });

  // D5: drags on the top card
  const geo = () => pg.fn(() => { const t = __pst.top(); return t ? Object.assign(__pst.rect(t), {id: t.getAttribute("data-id")}) : null; });
  const exploreOn = () => pg.eval("__pst.on(__pst.tabs()[1])");
  const sw0 = () => JSON.stringify(readJ(SW));
  let g = null;
  if (await hasDeck()) g = await geo();
  await check("D5", "a short drag right: the card follows the finger with a slight tilt, \"Add\" (left top, green) fades in", async () => {
    await need();
    if (!g) return "no top card";
    const before = sw0(), t0 = Date.now();
    const rest = await pg.eval(`__pst.label("Add")`);
    const seen = [];
    await pg.drag(g.x, g.y, [[0.10 * g.width, 0, 120], [0.26 * g.width, 0, 160]], {at: async () => seen.push(await pg.fn(() => ({r: __pst.rect(__pst.top()), rot: __pst.rot(__pst.top()), add: __pst.label("Add")})))});
    await sleep(900);
    const after = await geo();
    const shift = seen[1].r.left - g.left, want = 0.26 * g.width;
    const errs = [];
    if (Math.abs(shift - want) > 0.25 * want + 6) errs.push(`moved ${Math.round(shift)} px for ${Math.round(want)}`);
    if (!(Math.abs(seen[1].rot) >= 0.2 && Math.abs(seen[1].rot) <= 25)) errs.push(`tilt ${seen[1].rot.toFixed(2)}°`);
    const a1 = seen[0].add, a2 = seen[1].add;
    if (!a2) errs.push('no "Add" label');
    else {
      if (rest && rest.op > 0.05) errs.push(`"Add" shows at rest (opacity ${rest.op.toFixed(2)})`);
      if (!(a2.op > 0.15 && (!a1 || a2.op > a1.op))) errs.push(`"Add" opacity ${a1 ? a1.op.toFixed(2) : "-"} -> ${a2.op.toFixed(2)}`);
      if (!(a2.rect.x < seen[1].r.x && a2.rect.y < seen[1].r.top + seen[1].r.height / 2)) errs.push('"Add" not at the left top');
      if (a2.hue === null || a2.hue < 70 || a2.hue > 175) errs.push('"Add" not green (hue ' + a2.hue + ")");
    }
    if (!after || after.id !== g.id || Math.abs(after.left - g.left) > 2) errs.push("did not spring back");
    if (sw0() !== before || puts(srv, "swipes.json", t0).length) errs.push("a swipe was written");
    if (!(await exploreOn())) errs.push("the drag moved to the other tab");
    return errs.length ? errs.join("; ") : true;
  });
  await check("D5", "a short drag left (under 30%): \"Not for me\" (right top, red) fades in, the card springs back", async () => {
    await need();
    const before = sw0(), t0 = Date.now(), seen = [];
    await pg.drag(g.x, g.y, [[-0.12 * g.width, 0, 120], [-0.26 * g.width, 0, 160]], {at: async () => seen.push(await pg.fn(() => ({r: __pst.rect(__pst.top()), no: __pst.label("Not for me")})))});
    await sleep(900);
    const after = await geo(), errs = [];
    const n1 = seen[0].no, n2 = seen[1].no;
    if (!n2) errs.push('no "Not for me" label');
    else {
      if (!(n2.op > 0.15 && (!n1 || n2.op > n1.op))) errs.push(`opacity ${n1 ? n1.op.toFixed(2) : "-"} -> ${n2.op.toFixed(2)}`);
      if (!(n2.rect.x > seen[1].r.x && n2.rect.y < seen[1].r.top + seen[1].r.height / 2)) errs.push("not at the right top");
      if (n2.hue === null || !(n2.hue >= 330 || n2.hue <= 25)) errs.push("not red (hue " + n2.hue + ")");
    }
    if (!after || after.id !== g.id || Math.abs(after.left - g.left) > 2) errs.push("did not spring back");
    if (sw0() !== before || puts(srv, "swipes.json", t0).length) errs.push("a swipe was written");
    return errs.length ? errs.join("; ") : true;
  });
  await check("D5", "a vertical drag on the card scrolls the page and decides nothing", async () => {
    await need();
    const before = sw0(), t0 = Date.now();
    const s0 = await pg.eval("__pst.scroller(__pst.deck()).scrollTop");
    await pg.drag(g.x, g.y + 60, [[0, -260, 300]], {hold: 0});
    await sleep(800);
    const s1 = await pg.eval("__pst.scroller(__pst.deck()).scrollTop");
    const id = await pg.eval("__pst.deck().querySelector('.pick-card[data-top]').getAttribute('data-id')");
    await pg.eval("(() => { __pst.scroller(__pst.deck()).scrollTop = 0; return true; })()");
    await sleep(400);
    if (!(s1 - s0 >= 40)) return `the page scrolled ${Math.round(s1 - s0)} px`;
    if (id !== g.id) return "the top card changed to " + id;
    if (sw0() !== before || puts(srv, "swipes.json", t0).length) return "a swipe was written";
    return true;
  });
  await check("D5", "a vertical drag on Explore's rows scrolls the page", async () => {
    const p = await pg.fn(() => { const rs = __pst.rows(); const li = rs.find(r => { const b = r.li.getBoundingClientRect(); return b.top > 120 && b.bottom < innerHeight - 40; }) || rs[0]; return Object.assign(__pst.rect(li.li || li), {s: __pst.scroller(li.li || li).scrollTop}); });
    await pg.drag(p.x, Math.min(p.y, PHONE_H - 120), [[0, -240, 300]], {hold: 0});
    await sleep(800);
    const s1 = await pg.eval("__pst.scroller(__pst.rows()[0].li).scrollTop");
    await pg.eval("(() => { __pst.scroller(__pst.rows()[0].li).scrollTop = 0; return true; })()");
    await sleep(300);
    return s1 - p.s >= 40 ? true : `scrolled ${Math.round(s1 - p.s)} px`;
  });
  await check("D5", "a sideways swipe on Explore's rows (not the card) still moves to Library", async () => {
    const r = await pg.fn(() => {
      const d = __pst.deck(), rows = __pst.rows(), sc = __pst.scroller(rows[0].li);
      const li = rows[Math.min(2, rows.length - 1)].li;
      sc.scrollTop += li.getBoundingClientRect().top - innerHeight / 2;
      return null;
    });
    await sleep(400);
    const p = await pg.fn(() => { const li = __pst.rows()[Math.min(2, __pst.rows().length - 1)].li; return __pst.rect(li); });
    await pg.drag(40, Math.min(p.y, PHONE_H - 100), [[250, 0, 200]], {hold: 0});
    const lib = await pg.waitFor(() => __pst.on(__pst.tabs()[0]), [], 2000);
    await openExplore(pg);
    await pg.eval("(() => { const d = __pst.deck() || __pst.rows()[0].li; __pst.scroller(d).scrollTop = 0; return true; })()");
    await sleep(400);
    return lib ? true : "still on Explore";
  });

  // the queue, decided card by card (D2 order, D4 writes, D5 decisive drags, D6 messages, D8 count)
  const decided = {};
  let order = [];                        // the tops seen in turn
  async function decideBy(how, id, v) {
    const t0 = Date.now();
    if (how === "drag-right" || how === "drag-left") {
      const gg = await geo();
      await pg.drag(gg.x, gg.y, [[(how === "drag-right" ? 1 : -1) * 0.42 * gg.width, 0, 260]]);
    } else if (how === "fling-left") {
      const gg = await geo();
      await pg.drag(gg.x, gg.y, [[-0.2 * gg.width, 0, 48]], {hold: 0, fast: true});
    } else {
      await pg.click(a => __pst.act(a), how);
    }
    const next = await pg.waitFor(prev => { const t = __pst.topId(); return t !== prev ? (t || "none") : null; }, [id], 3000, 60);
    const file = await waitFile(SW, s => s && s[id] && s[id].v === v, 6000);
    if (file) decided[id] = v;
    return {next, file, t0};
  }
  const expectTop = async (id) => { const t = await pg.waitFor(want => __pst.topId() === want, [id], 3000); order.push(t ? id : await H.topId(pg)); return !!t; };

  // 1. left drag past 30%: no; then Undo
  await check("D5", `a drag left past 30% decides "no" (${Q[0]})`, async () => {
    await need();
    const r = await decideBy("drag-left", Q[0], "no");
    if (r.next !== Q[1]) return "the next top card is " + r.next;
    if (!r.file) return "swipes.json has no {v: no} for " + Q[0];
    return true;
  });
  await check("D4", 'a left decision writes {v: "no", at, day} to swipes.json, keeping the entries there', async () => {
    const s = readJ(SW);
    const e = s && s[Q[0]];
    if (!e) return "no entry";
    const errs = [];
    if (e.v !== "no") errs.push("v " + e.v);
    if (e.day !== dayOfPick(Q[0])) errs.push("day " + e.day);
    if (!(typeof e.at === "string" && !isNaN(Date.parse(e.at)))) errs.push("at " + e.at);
    for (const k of Object.keys(SWIPES)) if (JSON.stringify(s[k]) !== JSON.stringify(SWIPES[k])) errs.push(k + " changed");
    return errs.length ? errs.join("; ") : true;
  });
  await check("D6", 'a message "Not for me" with Undo', async () => {
    await need();
    const m = await pg.waitFor(() => __pst.undo() ? __pst.message() : null, [], 2000);
    if (!m) return "no visible button[data-pick-undo]";
    return /not for me/i.test(m) ? true : `the message says "${m}"`;
  });
  await check("D8", "the count goes down by one", async () => {
    const b = await pg.waitFor(n => __pst.badge() === n ? n : null, [String(Q.length - 1)], 2000);
    return b ? true : "badge " + (await pg.eval("__pst.badge()"));
  });
  await check("D6", "Undo brings the card back on top and removes the swipe", async () => {
    await need();
    await pg.click(() => __pst.undo());
    const back = await pg.waitFor(id => __pst.topId() === id, [Q[0]], 2500);
    const file = await waitFile(SW, s => s && !s[Q[0]] && s[SWIPED_NO[0]], 6000);
    if (!back) return "top card is " + (await H.topId(pg));
    if (!file) return "swipes.json still has " + JSON.stringify((readJ(SW) || {})[Q[0]]);
    delete decided[Q[0]];
    const b = await pg.waitFor(n => __pst.badge() === n, [String(Q.length)], 2000);
    return b ? true : "the count did not go back up";
  });
  // 2. right drag: add
  let tAdd = 0;
  await check("D5", `a drag right past 30% decides "add" (${Q[0]})`, async () => {
    await need();
    const r = await decideBy("drag-right", Q[0], "add");
    tAdd = r.t0;
    if (r.next !== Q[1]) return "the next top card is " + r.next;
    if (!r.file) return "swipes.json has no {v: add} for " + Q[0];
    return true;
  });
  await check("D4", "a right decision adds the paper as Explore's ＋ does (convert.yml with its id)", async () => {
    const p = await waitPost(srv, /convert\.yml/, tAdd, 4000);
    if (!p.length) return "no convert.yml dispatch";
    return p.some(l => l.line.includes(Q[0])) ? true : "convert.yml without " + Q[0] + ": " + p[0].line;
  });
  await check("D6", 'a message "Added" with Undo, for 5 seconds', async () => {
    await need();
    const m = await pg.waitFor(() => __pst.undo() ? __pst.message() : null, [], 2000);
    if (!m) return "no visible button[data-pick-undo]";
    if (!/added/i.test(m)) return `the message says "${m}"`;
    const wait = tAdd + 3800 - Date.now();
    if (wait > 0) await sleep(wait);
    if (!(await pg.eval("!!__pst.undo()"))) return "gone before 4 s";
    await sleep(tAdd + 7200 - Date.now());
    return (await pg.eval("!!__pst.undo()")) ? "still there after 7 s" : true;
  });
  // 3. a fast fling
  await check("D5", `a fast fling left (20% of the width) decides "no" (${Q[1]})`, async () => {
    await need();
    const r = await decideBy("fling-left", Q[1], "no");
    if (r.next !== Q[2]) return "the next top card is " + r.next;
    return r.file ? true : "swipes.json has no {v: no} for " + Q[1];
  });
  // 4. later, by its button
  await check("D4", `the ◷ button puts the card back for later (${Q[2]}): {v: "later"}`, async () => {
    await need();
    const r = await decideBy("later", Q[2], "later");
    if (r.next !== Q[3]) return "the next top card is " + r.next;
    if (!r.file) return "swipes.json has no {v: later} for " + Q[2];
    const e = readJ(SW)[Q[2]];
    return e.day === dayOfPick(Q[2]) && !isNaN(Date.parse(e.at)) ? true : "entry " + JSON.stringify(e);
  });
  await check("D6", 'a message "Later" with Undo', async () => {
    await need();
    const m = await pg.waitFor(() => __pst.undo() ? __pst.message() : null, [], 2000);
    if (!m) return "no visible button[data-pick-undo]";
    return /later/i.test(m) ? true : `the message says "${m}"`;
  });
  await check("D8", "a card put back for later is not counted", async () => {
    const want = String(Q.length - 3);
    const b = await pg.waitFor(n => __pst.badge() === n, [want], 2000);
    return b ? true : `badge ${await pg.eval("__pst.badge()")}, want ${want}`;
  });
  if (FIFTH) await check("D3", "at most four why chips", async () => {
    await need();
    const top = await pg.waitFor(id => __pst.topId() === id, [FIFTH.id], 2000);
    if (!top) return "the card with five reasons (" + FIFTH.id + ") is not on top";
    const t = norm(await pg.eval("__pst.top().innerText"));
    const four = paperOf(FIFTH.id).why.slice(0, 4).map(w => norm(w[1]).slice(0, 18));
    if (four.some(w => !t.includes(w))) return "the first four are not all shown";
    return t.includes(FIFTH.why[1]) ? "the fifth is shown" : true;
  });
  // 5. the rest, by the buttons: the queue's order across days
  const plan = Q.slice(3).map((id, i) => [id, i === 2 ? "add" : "no"]);
  const EXPECT = Object.assign({[Q[0]]: "add", [Q[1]]: "no", [Q[2]]: "later"}, Object.fromEntries(plan));
  let walkErr = null, tLast = 0, foldRec = null;
  for (let i = 0; i < plan.length && !walkErr; i++) {
    const [id, v] = plan[i];
    if (!(await hasDeck())) { walkErr = "no #picks-deck"; break; }
    const top = await H.topId(pg);
    if (top !== id) { walkErr = `card ${i + 4}: top is ${top}, want ${id}`; break; }
    if (i === plan.length - 1) foldRec = pg.eval(`__pst.rec(() => __pst.deck() || document.getElementById("picks-done"), 1500)`);
    tLast = Date.now();
    const r = await decideBy(v, id, v);
    if (!r.file) { walkErr = `no {v: ${v}} for ${id} in swipes.json`; break; }
  }
  await check("D2", "the queue: the newest day's picks in order, then the day before's (no swipe or later)", async () => walkErr ? walkErr : true);
  await check("D4", "the ＋ button adds (convert.yml with the id, {v: \"add\"})", async () => {
    const id = plan[2] && plan[2][0];
    if (!id) return "no card";
    if (!decided[id]) return "no {v: add} for " + id;
    const p = posts(srv, /convert\.yml/, tAdd + 1000);
    return p.some(l => l.line.includes(id)) ? true : "no convert.yml with " + id;
  });
  const fold = foldRec ? await foldRec : null;
  // D7: the deck folded to one line
  const nd = PICKS.days[0];
  const count = v => nd.picks.filter(id => (EXPECT[id] || (SWIPES[id] && SWIPES[id].v)) === v).length;
  const doneLine = `Today's picks are done · ${count("add")} added · ${count("no")} not for me` + (count("later") ? ` · ${count("later")} for later` : "");
  await check("D7", `no undecided card left: the deck folds to "${doneLine}"`, async () => {
    if (walkErr) return "the queue was not decided: " + walkErr;
    const t = await pg.waitFor(() => { const d = __pst.done(); return d ? __pst.norm(d.innerText) : null; }, [], 3000);
    if (!t) return "no visible #picks-done";
    return norm(t).includes(norm(doneLine)) ? true : `it says "${t}"`;
  });
  await check("D7", "the fold is a height animation", async () => {
    if (!fold) return "no fold";
    const hs = fold.map(x => x[1]).filter(h => h >= 0);
    const h0 = hs[0], h1 = hs[hs.length - 1];
    if (!(h0 - h1 > 40)) return `height ${Math.round(h0)} -> ${Math.round(h1)}`;
    const mid = hs.filter(h => h < h0 - 5 && h > h1 + 5).length;
    return mid >= 3 ? true : "it jumped (" + mid + " frames between)";
  });
  await check("D8", "no count at zero", async () => {
    if (walkErr) return "the queue was not decided";
    return (await pg.eval("__pst.badge()")) === null ? true : "badge " + (await pg.eval("__pst.badge()"));
  });
  await check("D4", "swipes.json holds every decision, each with its day", async () => {
    const s = readJ(SW) || {}, errs = [];
    const want = Object.assign({}, Object.fromEntries(Object.entries(SWIPES).map(([k, e]) => [k, e.v])), EXPECT);
    for (const [id, v] of Object.entries(want)) {
      if (!s[id]) errs.push(id + " missing");
      else if (s[id].v !== v) errs.push(`${id} ${s[id].v} (want ${v})`);
      else if (s[id].day !== (SWIPES[id] ? SWIPES[id].day : dayOfPick(id))) errs.push(id + " day " + s[id].day);
    }
    for (const id of Object.keys(s)) if (!want[id]) errs.push("extra " + id);
    return errs.length ? errs.slice(0, 5).join("; ") : true;
  });
  await check("D7", "\"Show\" opens the deck again with the later cards", async () => {
    if (!(await pg.eval("!!__pst.done()"))) return "no #picks-done";
    await pg.click(() => { const d = __pst.done(); return d && d.querySelector("button[data-pick-show]"); });
    const t = await pg.waitFor(id => __pst.topId() === id, [Q[2]], 2500);
    return t ? true : "top card " + (await H.topId(pg));
  });
  await check("D6", "Undo of a decision on a later card restores {v: \"later\"}", async () => {
    await need();
    if ((await H.topId(pg)) !== Q[2]) return "the later card is not on top";
    await pg.click(() => __pst.act("no"));
    const no = await waitFile(SW, s => s[Q[2]] && s[Q[2]].v === "no", 5000);
    if (!no) return "no {v: no} written";
    if (!(await pg.waitFor(() => !!__pst.undo(), [], 2000))) return "no Undo";
    await pg.click(() => __pst.undo());
    const back = await waitFile(SW, s => s[Q[2]] && s[Q[2]].v === "later", 5000);
    return back ? true : "swipes.json has " + JSON.stringify(readJ(SW)[Q[2]]);
  });
  // the Taste tab at 390 (layout only; its edits are checked on the wide screen)
  await check("390", "the Taste tab is no wider than the screen", async () => {
    await pg.click(() => document.querySelector('button[aria-label="Settings"]'));
    await sleep(500);
    const tab = await pg.waitFor(() => { const t = document.querySelector('[data-settings-tab="taste"]'); return t && __pst.vis(t); }, [], 2000);
    if (!tab) { await pg.click(() => document.querySelector('button[aria-label="Settings"]')).catch(() => {}); return "no Taste tab"; }
    await pg.click(() => document.querySelector('[data-settings-tab="taste"]'));
    await sleep(700);
    const bad = await pg.eval(`__pst.overflow([...document.querySelectorAll("[data-taste]")])`);
    const secs = await pg.eval(`document.querySelectorAll("[data-taste]").length`);
    await pg.click(() => document.querySelector('button[aria-label="Settings"]')).catch(() => {});
    await sleep(400);
    if (!secs) return "no [data-taste] sections";
    return bad.length ? bad.join("; ") : true;
  });
  await pg.close();
}
const PHONE_H = PHONE.height;
async function waitPost(srv, re, since, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const p = posts(srv, re, since); if (p.length) return p; await sleep(100); }
  return posts(srv, re, since);
}
function profile(data) {
  const hs = data.filter(x => x[1] >= 0);
  if (hs.length < 3) return {moved: false};
  const h0 = hs[0][1], h1 = hs[hs.length - 1][1];
  if (Math.abs(h1 - h0) < 4) return {moved: false};
  let ts = null, te = null;
  for (const [t, h] of hs) if (ts === null && Math.abs(h - h0) > 0.5) ts = t;
  for (let i = hs.length - 1; i >= 0; i--) if (Math.abs(hs[i][1] - h1) > 0.5) { te = hs[Math.min(i + 1, hs.length - 1)][0]; break; }
  if (ts === null || te === null) return {moved: true, dur: 0, prog: 1};
  // the move began somewhere in the frame before the first changed one
  const i0 = hs.findIndex(x => x[0] === ts), tb = i0 > 0 ? (hs[i0 - 1][0] + ts) / 2 : ts;
  const dur = te - tb, mid = tb + dur / 2;
  const pt = hs.find(x => x[0] >= mid) || hs[hs.length - 1];
  return {moved: true, dur, prog: (pt[1] - h0) / (h1 - h0)};
}

// ---- E1-E3: Explore's rows (the days shown)
async function explorerMarks(pg, w) {
  const rows = await pg.fn(() => __pst.rows().map(({id, li}) => {
    const marks = [...li.querySelectorAll(".fit-mark")].filter(__pst.vis);
    const tags = [...li.querySelectorAll(".for-you-tag")].filter(__pst.vis);
    const fol = [...li.querySelectorAll(".au-follow")].filter(__pst.vis);
    const m = marks[0];
    let one = null;
    if (m) {
      const cs = getComputedStyle(m), lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
      const r = m.getBoundingClientRect(), lr = li.getBoundingClientRect();
      one = {h: r.height, lh, top: r.top, right: r.right, rowRight: lr.right};
    }
    return {
      id, text: __pst.norm(li.innerText),
      marks: marks.map(m => ({level: m.getAttribute("data-level"), text: __pst.norm(m.textContent)})), one,
      tags: tags.map(t => __pst.norm(t.textContent)),
      fol: fol.map(f => ({name: __pst.norm(f.textContent), w: parseInt(getComputedStyle(f).fontWeight, 10), c: getComputedStyle(f).color,
        pc: getComputedStyle(f.parentElement).color, ink: getComputedStyle(document.body).color})),
    };
  }));
  const ours = rows.filter(r => FEED_DAY[r.id] && PICKS.days.some(d => d.day === FEED_DAY[r.id]));
  const shownDays = [...new Set(ours.map(r => FEED_DAY[r.id]))];
  note(`${w}: Explore shows ${rows.length} rows, ${ours.length} of picks.json's days (${shownDays.join(", ")})`);
  await check("E1", `each row's mark matches its level in picks.json, with the first reason (${w})`, async () => {
    if (!ours.length) return "no Explore rows of picks.json's days";
    const bad = [];
    let n2 = 0, n1 = 0;
    for (const r of ours) {
      const p = paperOf(r.id), lv = p ? p.level : 0;
      if (lv === 0) { if (r.marks.length) bad.push(`${r.id}: level 0 but a mark`); continue; }
      if (r.marks.length !== 1) { bad.push(`${r.id}: ${r.marks.length} marks (level ${lv})`); continue; }
      if (r.marks[0].level !== String(lv)) bad.push(`${r.id}: data-level ${r.marks[0].level}, want ${lv}`);
      const why = p.why[0] ? norm(p.why[0][1]) : "", shown = r.marks[0].text.replace(/…\s*$/, "").trim();
      if (why && !(why.startsWith(shown.slice(0, 12)) || shown.includes(why.slice(0, 12)))) bad.push(`${r.id}: "${shown.slice(0, 30)}" for "${why.slice(0, 30)}"`);
      lv === 2 ? n2++ : n1++;
    }
    if (!n2 || !n1) bad.push(`marks seen: ${n2} level 2, ${n1} level 1`);
    return bad.length ? bad.slice(0, 4).join("; ") + (bad.length > 4 ? ` (+${bad.length - 4})` : "") : true;
  });
  await check("E1", `a mark is one line under the authors, inside the row (${w})`, async () => {
    const withMark = ours.filter(r => r.one);
    if (!withMark.length) return "no marks";
    const bad = [];
    for (const r of withMark) {
      if (r.one.h > r.one.lh * 1.6) bad.push(`${r.id}: ${Math.round(r.one.h)} px tall`);
      if (r.one.right > r.one.rowRight + 1) bad.push(`${r.id}: sticks out`);
    }
    const under = await pg.fn((ids, firsts) => ids.map((id, i) => {
      const li = __pst.row(id), m = li && [...li.querySelectorAll(".fit-mark")].find(__pst.vis), a = li && __pst.textRect(li, firsts[i]);
      return m && a ? m.getBoundingClientRect().top >= a.bottom - 2 : null;
    }), withMark.map(r => r.id), withMark.map(r => (FEED_ITEM[r.id] || {authors: [""]}).authors[0]));
    under.forEach((u, i) => { if (u === false) bad.push(withMark[i].id + ": not under the authors"); });
    return bad.length ? bad.slice(0, 4).join("; ") : true;
  });
  await check("E2", `a pick's title starts with a "For you" tag; other rows have none (${w})`, async () => {
    if (!ours.length) return "no Explore rows of picks.json's days";
    const bad = [];
    let n = 0;
    for (const r of ours) {
      const isPick = PICKS.days.some(d => d.picks.includes(r.id));
      if (!isPick) { if (r.tags.length) bad.push(r.id + ": a tag on a paper that is not a pick"); continue; }
      n++;
      if (r.tags.length !== 1 || !/for you/i.test(r.tags[0])) { bad.push(r.id + ": tag " + JSON.stringify(r.tags)); continue; }
      const t = (FEED_ITEM[r.id] || {}).title || "";
      const words = norm(t).split(" ").slice(0, 3).join(" ");
      if (!/\$/.test(words)) { const a = r.text.indexOf("For you"), b = r.text.indexOf(words); if (!(a >= 0 && b > a)) bad.push(r.id + ": the tag is not before the title"); }
    }
    if (!n) bad.push("no pick among the rows");
    return bad.length ? bad.slice(0, 4).join("; ") : true;
  });
  await check("E3", `a followed author's name is in ink and semibold (${w}; followed: ${FOLLOW_NAMES.length})`, async () => {
    if (!ours.length) return "no Explore rows of picks.json's days";
    const bad = [];
    let n = 0;
    for (const r of ours) {
      const au = (FEED_ITEM[r.id] || {}).authors || [];
      const want = au.filter(a => FOLLOW_NAMES.includes(a));
      const got = r.fol.map(f => f.name);
      if (want.length !== got.length || want.some(a => !got.includes(a))) { bad.push(`${r.id}: wrapped ${JSON.stringify(got)}, followed ${JSON.stringify(want)}`); continue; }
      for (const f of r.fol) {
        n++;
        if (!(f.w >= 600)) bad.push(`${f.name}: weight ${f.w}`);
        if (!(f.c === f.ink || f.c !== f.pc)) bad.push(`${f.name}: the authors' color`);
      }
    }
    if (!n) bad.push("no followed author among the rows");
    return bad.length ? bad.slice(0, 4).join("; ") : true;
  });
}
let FEED_ITEM = {};

// ---- wide (1400): layout, keys, Undo of an add, a mouse drag, E4, the Taste tab
async function wide(srv) {
  note("wide, 1400: " + srv.origin);
  const pg = await openPage(srv, DESK, ghPrefs(srv));
  const lib = srv.lib, SW = path.join(lib, "swipes.json"), TF = path.join(lib, "taste.json");
  const need = async () => { if (!(await pg.eval("!!__pst.deck()"))) throw new Error("no #picks-deck"); };
  await openExplore(pg);
  await pg.waitFor(() => !!__pst.topId(), [], 8000);
  await check("D1", "the deck stands in the text column (1400)", async () => {
    await need();
    return pg.fn(() => {
      const d = __pst.deck().getBoundingClientRect(), r = __pst.rows()[0].li.getBoundingClientRect();
      if (d.bottom > r.top + 1) return "the deck is not above the rows";
      return d.left >= r.left - 2 && d.right <= r.right + 2 ? true : `deck ${Math.round(d.left)}..${Math.round(d.right)}, rows ${Math.round(r.left)}..${Math.round(r.right)}`;
    });
  });
  await check("D9", "wide: the three buttons under the card", async () => {
    await need();
    return pg.fn(() => {
      const top = __pst.top().getBoundingClientRect(), out = [];
      for (const a of ["no", "later", "add"]) {
        const b = [...__pst.deck().querySelectorAll('button[data-pick-act="' + a + '"]')].find(__pst.vis);
        if (!b) { out.push(a + " missing"); continue; }
        if (b.getBoundingClientRect().top < top.bottom - 2) out.push(a + " not under the card");
      }
      return out.length ? out.join("; ") : true;
    });
  });
  await check("D9", 'wide: the line of keys "← not for me · ↓ later · → add · Space abstract"', async () => {
    await need();
    const t = norm(await pg.eval("__pst.deck().innerText"));
    return t.includes("← not for me · ↓ later · → add · Space abstract") ? true : `not in "${t.slice(-160)}"`;
  });
  await check("D9", "the keys do nothing while the deck does not have focus", async () => {
    await need();
    const t0 = Date.now(), id = await H.topId(pg);
    await pg.eval("(() => { if (document.activeElement) document.activeElement.blur(); return true; })()");
    await pg.key("ArrowLeft");
    await sleep(1200);
    const now = await H.topId(pg);
    if (!(await pg.eval("__pst.on(__pst.tabs()[1])"))) await openExplore(pg);
    if (puts(srv, "swipes.json", t0).length) return "a swipe was written";
    return now === id ? true : "the top card changed to " + now;
  });
  const focusDeck = async () => {
    const keysLine = await pg.fn(() => { const e = __pst.find(__pst.deck(), "Space abstract"); return e ? __pst.rect(e) : null; });
    if (keysLine) await pg.clickAt(keysLine.x, keysLine.y);
    else { const r = await pg.fn(() => __pst.rect(__pst.deck())); await pg.clickAt(r.left + 4, r.top + 4); }
    await sleep(150);
  };
  await check("D9", "the deck is focusable and takes focus when clicked", async () => {
    await need();
    await focusDeck();
    return pg.fn(() => {
      const d = __pst.deck(), a = document.activeElement;
      if (!(d.tabIndex >= 0)) return "#picks-deck has no tabindex";
      return a && (a === d || d.contains(a)) ? true : "focus is on " + (a ? a.tagName : "nothing");
    });
  });
  const keyDecide = async (k, id, v) => {
    const t0 = Date.now();
    await pg.key(k);
    const next = await pg.waitFor(prev => { const t = __pst.topId(); return t !== prev ? (t || "none") : null; }, [id], 2500, 60);
    const file = await waitFile(SW, s => s && s[id] && s[id].v === v, 5000);
    return {next, file, t0};
  };
  // meanwhile another device passes on the last card: the next write must keep it (a 409, re-read, merged by id)
  const QL = Q[Q.length - 1], other = {v: "no", at: new Date(NOW - 3600000).toISOString(), day: dayOfPick(QL)};
  if (await pg.eval("!!__pst.deck()")) { const s0 = readJ(SW) || {}; s0[QL] = other; writeJ(SW, s0); }
  await check("D9", `↓ puts the card back for later (${Q[0]})`, async () => {
    await need();
    const r = await keyDecide("ArrowDown", Q[0], "later");
    if (!r.file) return "no {v: later} for " + Q[0];
    return r.next === Q[1] ? true : "next top " + r.next;
  });
  await check("D4", "a write keeps a swipe another device made meanwhile (merged by id)", async () => {
    await need();
    const f = await waitFile(SW, s => s[Q[0]] && s[Q[0]].v === "later" && s[QL] && s[QL].v === "no", 5000);
    return f ? true : "swipes.json: " + JSON.stringify(Object.fromEntries(Object.entries(readJ(SW) || {}).map(([k, e]) => [k, e.v])));
  });
  await check("D9", `← not for me (${Q[1]})`, async () => {
    await need();
    const r = await keyDecide("ArrowLeft", Q[1], "no");
    if (!r.file) return "no {v: no} for " + Q[1];
    return r.next === Q[2] ? true : "next top " + r.next;
  });
  let tAdd = 0, msgs = [];
  await check("D9", `→ adds (${Q[2]})`, async () => {
    await need();
    const r = await keyDecide("ArrowRight", Q[2], "add");
    tAdd = r.t0;
    msgs.push(await pg.eval("__pst.message()"));
    if (!r.file) return "no {v: add} for " + Q[2];
    if (!(await waitPost(srv, /convert\.yml/, tAdd, 3000)).some(l => l.line.includes(Q[2]))) return "no convert.yml with " + Q[2];
    return r.next === Q[3] ? true : "next top " + r.next;
  });
  await check("D6", 'Undo of an add: the card back on top, the swipe removed, the paper kept ("it stays in your library")', async () => {
    await need();
    if (!(await pg.waitFor(() => !!__pst.undo(), [], 2000))) return "no Undo";
    msgs.push(await pg.eval("__pst.message()"));
    await pg.click(() => __pst.undo());
    const back = await pg.waitFor(id => __pst.topId() === id, [Q[2]], 2500);
    for (let i = 0; i < 6; i++) { msgs.push(await pg.eval("__pst.message()")); await sleep(150); }
    const gone = await waitFile(SW, s => s && !s[Q[2]], 5000);
    const errs = [];
    if (!back) errs.push("top card " + (await H.topId(pg)));
    if (!gone) errs.push("swipes.json still has it");
    if (posts(srv, /remove\.yml/, tAdd).length) errs.push("the paper was removed from the library");
    if (!msgs.some(m => /stays in your library/i.test(m))) errs.push(`no "it stays in your library" (${JSON.stringify([...new Set(msgs)].slice(0, 3))})`);
    return errs.length ? errs.join("; ") : true;
  });
  await check("D9", "Space opens the top card's abstract, and closes it", async () => {
    await need();
    await focusDeck();
    const h0 = await pg.eval("__pst.top().getBoundingClientRect().height");
    await pg.key(" ");
    await sleep(1000);
    const h1 = await pg.eval("__pst.top().getBoundingClientRect().height");
    await pg.key(" ");
    await sleep(1000);
    const h2 = await pg.eval("__pst.top().getBoundingClientRect().height");
    if (!(h1 > h0 + 20)) return `the card did not grow (${Math.round(h0)} -> ${Math.round(h1)})`;
    return Math.abs(h2 - h0) <= 4 ? true : `did not close (${Math.round(h2)})`;
  });
  await check("D5", "wide: a short mouse drag springs back; one past 30% decides", async () => {
    await need();
    const g = await pg.fn(() => Object.assign(__pst.rect(__pst.top()), {id: __pst.topId()}));
    const t0 = Date.now();
    await pg.drag(g.x, g.y, [[-0.22 * g.width, 0, 200]]);
    await sleep(900);
    const same = await H.topId(pg);
    if (same !== g.id || puts(srv, "swipes.json", t0).length) return "a short drag decided";
    await pg.drag(g.x, g.y, [[-0.4 * g.width, 0, 260]]);
    const f = await waitFile(SW, s => s && s[g.id] && s[g.id].v === "no", 5000);
    return f ? true : "no {v: no} for " + g.id;
  });
  await check("1400", "nothing in the deck is wider than the screen", async () => {
    const bad = await pg.eval(`__pst.overflow([__pst.deck()])`);
    return bad.length ? bad.join("; ") : true;
  });

  // E4: the order control
  const dayRows = async () => {
    const ids = await pg.eval("__pst.rowIds()");
    return ids.filter(id => FEED_DAY[id] && PICKS.days.some(d => d.day === FEED_DAY[id]));
  };
  const arxivOrder = ids => ids.slice().sort((a, b) => (FEED_DAY[a] === FEED_DAY[b] ? FEED_ORDER[a] - FEED_ORDER[b] : FEED_DAY[a] > FEED_DAY[b] ? -1 : 1));
  const sortedByFit = ids => {
    const errs = [];
    for (let i = 1; i < ids.length; i++) {
      const a = ids[i - 1], b = ids[i];
      if (FEED_DAY[a] < FEED_DAY[b]) errs.push(`day ${FEED_DAY[b]} after ${FEED_DAY[a]}`);
      if (FEED_DAY[a] !== FEED_DAY[b]) continue;
      const sa = paperOf(a) ? paperOf(a).score : null, sb = paperOf(b) ? paperOf(b).score : null;
      if (sa !== null && sb !== null && sb > sa + 1e-9) errs.push(`${b} (${sb}) after ${a} (${sa})`);
      if (sa === null && sb !== null) errs.push(`${b} (scored) after ${a} (unscored)`);
    }
    return errs;
  };
  const sortState = () => pg.fn(() => {
    const a = [...document.querySelectorAll('button[data-fit-sort="arxiv"]')].find(__pst.vis), f = [...document.querySelectorAll('button[data-fit-sort="fit"]')].find(__pst.vis);
    return {a: !!a, f: !!f, aOn: __pst.on(a), fOn: __pst.on(f), aText: a ? __pst.norm(a.textContent) : "", fText: f ? __pst.norm(f.textContent) : "",
      top: a ? a.getBoundingClientRect().top : null, row: __pst.rows().length ? __pst.rows()[0].li.getBoundingClientRect().top : null};
  });
  await check("E4", 'a control "arXiv order | For you first" at the top of the list; arXiv order by default', async () => {
    const s = await sortState();
    if (!s.a || !s.f) return "no visible button[data-fit-sort]";
    const errs = [];
    if (!/arxiv order/i.test(s.aText) || !/for you first/i.test(s.fText)) errs.push(`labels "${s.aText}" | "${s.fText}"`);
    if (!(s.top < s.row)) errs.push("not above the rows");
    if (!s.aOn || s.fOn) errs.push("arXiv order is not the one chosen");
    const ids = await dayRows();
    if (JSON.stringify(ids) !== JSON.stringify(arxivOrder(ids))) errs.push("rows not in arXiv order");
    return errs.length ? errs.join("; ") : true;
  });
  await check("E4", '"For you first" orders each day\'s papers by score, highest first', async () => {
    const s = await sortState();
    if (!s.f) return "no button[data-fit-sort=fit]";
    await pg.click(() => [...document.querySelectorAll('button[data-fit-sort="fit"]')].find(__pst.vis));
    await sleep(900);
    const s2 = await sortState();
    if (!s2.fOn || s2.aOn) return "the choice did not move to For you first";
    const ids = await dayRows();
    if (ids.length < 5) return "only " + ids.length + " rows";
    const errs = sortedByFit(ids);
    if (JSON.stringify(ids) === JSON.stringify(arxivOrder(ids))) errs.push("still in arXiv order");
    return errs.length ? errs.slice(0, 4).join("; ") : true;
  });
  await check("E4", "the choice is kept on the device (after a reload)", async () => {
    const s = await sortState();
    if (!s.f) return "no control";
    await pg.reload();
    await openExplore(pg);
    await sleep(500);
    const s2 = await sortState();
    if (!s2.fOn) return "after a reload arXiv order is chosen";
    const errs = sortedByFit(await dayRows());
    return errs.length ? "chosen, but the rows are not by score: " + errs[0] : true;
  });
  await check("E4", "arXiv order restores the list's own order", async () => {
    const s = await sortState();
    if (!s.a) return "no control";
    await pg.click(() => [...document.querySelectorAll('button[data-fit-sort="arxiv"]')].find(__pst.vis));
    await sleep(900);
    const ids = await dayRows();
    return JSON.stringify(ids) === JSON.stringify(arxivOrder(ids)) ? true : "not in arXiv order";
  });
  await explorerMarks(pg, "1400");

  // T1-T4: the Taste tab
  await taste(pg, srv, TF);
  await pg.close();
}

async function openTaste(pg) {
  const open = await pg.eval(`(() => { const g = document.querySelector('button[aria-label="Settings"]'); return g ? g.getAttribute("aria-expanded") : null; })()`);
  if (open !== "true") await pg.click(() => document.querySelector('button[aria-label="Settings"]'));
  await sleep(600);
  const t = await pg.waitFor(() => { const t = document.querySelector('[data-settings-tab="taste"]'); return t && __pst.vis(t); }, [], 2500);
  if (!t) return false;
  await pg.click(() => document.querySelector('[data-settings-tab="taste"]'));
  await sleep(700);
  return true;
}
async function taste(pg, srv, TF) {
  const T = readJ(TF);
  const SECTIONS = ["perDay", "follow", "mute", "places", "notable", "topics", "less", "crossLists", "learned"];
  let have = false;
  await check("T1", 'Settings have a third tab "Taste", after View and System', async () => {
    have = await openTaste(pg);
    const r = await pg.fn(() => {
      const t = document.querySelector('[data-settings-tab="taste"]');
      if (!t) return "no [data-settings-tab=taste]";
      const tabs = [...document.querySelectorAll('[role="tab"]')].filter(__pst.vis);
      const v = tabs.find(b => __pst.norm(b.textContent) === "View"), s = tabs.find(b => __pst.norm(b.textContent) === "System");
      if (!v || !s) return "no visible View and System tabs";
      if (!/taste/i.test(__pst.norm(t.textContent))) return "the tab says " + __pst.norm(t.textContent);
      const tr = t.getBoundingClientRect(), sr = s.getBoundingClientRect(), vr = v.getBoundingClientRect();
      return vr.left < sr.left && sr.right <= tr.left + 1 ? true : "not after View and System";
    });
    return r;
  });
  const need = () => { if (!have) throw new Error("no Taste tab"); };
  await check("T2", "the sections, top to bottom: " + SECTIONS.join(", "), async () => {
    need();
    return pg.fn(secs => {
      const tops = secs.map(k => { const s = __pst.taste(k); return s && __pst.vis(s) ? s.getBoundingClientRect().top : null; });
      const miss = secs.filter((k, i) => tops[i] === null);
      if (miss.length) return "missing: " + miss.join(", ");
      const bad = secs.filter((k, i) => i && tops[i] < tops[i - 1] - 1);
      return bad.length ? "out of order: " + bad.join(", ") : true;
    }, SECTIONS);
  });
  await check("T2", "the chips show taste.json (people by name, places by name, topics)", async () => {
    need();
    const errs = [];
    for (const [k, want] of [["follow", T.follow.map(f => f.name)], ["places", T.places.map(p => p[0])], ["topics", T.topics]]) {
      const got = await pg.eval(`__pst.chips(${JSON.stringify(k)})`);
      if (!got) { errs.push(k + ": no section"); continue; }
      const miss = want.filter(w => !got.includes(norm(w)));
      if (miss.length) errs.push(`${k}: missing ${miss.slice(0, 3).join(", ")}`);
    }
    return errs.length ? errs.join("; ") : true;
  });
  await check("T2", 'learned from the swipes: name and "+2" / "−1"', async () => {
    need();
    const t = norm(await pg.eval(`(() => { const s = __pst.taste("learned"); return s ? s.innerText : ""; })()`));
    const errs = [];
    for (const l of PICKS.learned || []) {
      const n = l.n > 0 ? "+" + l.n : "−" + Math.abs(l.n);
      if (!t.includes(l.name)) errs.push(l.name + " missing");
      else if (!t.includes(n)) errs.push(`no "${n}" for ${l.name}`);
    }
    return errs.length ? errs.join("; ") : true;
  });

  await check("T2", `Picks a day offers 1 to 7 (the fewest), ${T.perDay[0]} chosen`, async () => {
    need();
    return pg.fn(cur => {
      const s = __pst.taste("perDay");
      const bs = [...s.querySelectorAll("button[data-value]")].filter(__pst.vis);
      const vals = bs.map(b => b.getAttribute("data-value"));
      if (JSON.stringify(vals) !== JSON.stringify(["1", "2", "3", "4", "5", "6", "7"])) return "choices " + JSON.stringify(vals);
      const on = bs.filter(__pst.on).map(b => b.getAttribute("data-value"));
      return JSON.stringify(on) === JSON.stringify([String(cur)]) ? true : "chosen: " + JSON.stringify(on);
    }, T.perDay[0]);
  });
  // T3: one write, 800 ms after the last change; nothing shown while saving
  let t2 = 0;
  await check("T3", 'two quick changes (Picks a day 4, then 6), one write to taste.json 800 ms after the last ("perDay": [6]), nothing shown meanwhile', async () => {
    need();
    const panel = `(() => { const s = __pst.taste("perDay"); const p = s && (s.closest('[role="dialog"]') || s.parentElement); return p ? __pst.norm(p.innerText) : ""; })()`;
    const t0 = Date.now();
    await pg.click(() => { const s = __pst.taste("perDay"); return s && s.querySelector('button[data-value="4"]'); });
    await sleep(150);
    await pg.click(() => { const s = __pst.taste("perDay"); return s && s.querySelector('button[data-value="6"]'); });
    t2 = Date.now();
    await sleep(60);
    const p0 = await pg.eval(panel);
    await sleep(350);
    const p1 = await pg.eval(panel);
    await sleep(800);
    const p2 = await pg.eval(panel);
    await sleep(1600);
    const w = puts(srv, "taste.json", t0), f = readJ(TF);
    const errs = [];
    if (w.length !== 1) errs.push(w.length + " writes");
    else if (w[0].t < t2 + 700) errs.push(`written ${w[0].t - t2} ms after the last change`);
    if (!f || JSON.stringify(f.perDay) !== "[6]") errs.push("perDay " + JSON.stringify(f && f.perDay));
    if (w.length && !/^PUT \/taste\.json Taste: \S/.test(w[0].line)) errs.push("message: " + w[0].line.slice(16, 70));
    if (p1 !== p0 || p2 !== p0) errs.push("the tab changed while saving: " + JSON.stringify([p0.slice(0, 60), p1.slice(0, 60), p2.slice(0, 60)].filter((x, i, a) => a.indexOf(x) === i)));
    const on = await pg.eval(`(() => { const b = __pst.taste("perDay").querySelector('button[data-value="6"]'); return __pst.on(b); })()`);
    if (!on) errs.push("6 is not shown as chosen");
    return errs.length ? errs.join("; ") : true;
  });

  // T2/T4: the chip sections
  const add = async (k, text) => {
    const has = await pg.eval(`(() => { const s = __pst.taste(${JSON.stringify(k)}); const i = s && s.querySelector("input[data-taste-input]"); return !!(i && __pst.vis(i)); })()`);
    if (!has) await pg.click(k => { const s = __pst.taste(k); return s && s.querySelector("button[data-taste-add]"); }, k);
    const inp = await pg.waitFor(k => { const s = __pst.taste(k); const i = s && s.querySelector("input[data-taste-input]"); return !!(i && __pst.vis(i)); }, [k], 1500);
    if (!inp) throw new Error(k + ": no text field after + Add");
    await pg.click(k => __pst.taste(k).querySelector("input[data-taste-input]"), k);
    await pg.eval(`(() => { const i = __pst.taste(${JSON.stringify(k)}).querySelector("input[data-taste-input]"); i.focus(); i.select && i.select(); return true; })()`);
    await pg.type(text);
    await pg.key("Enter");
    await sleep(300);
  };
  const remove = async (k, text) => {
    await pg.click((k, text) => {
      const s = __pst.taste(k);
      const c = s && [...s.querySelectorAll(".taste-chip")].find(c => __pst.vis(c) && __pst.norm(c.textContent).includes(text));
      return c && c.querySelector("button[data-taste-remove]");
    }, k, text);
    await sleep(300);
  };
  const chips = k => pg.eval(`__pst.chips(${JSON.stringify(k)})`);
  const settle = async () => { await sleep(2000); return readJ(TF); };
  const JM = "Juan Maldacena", dup = T.follow[0].name, rm = T.follow.find((f, i) => i > 0 && f.key) || T.follow[1];
  const learnedRm = (PICKS.learned || [])[0];
  let fin = null;
  await check("T4", `+ Add in People you follow: Enter adds the name as typed, trimmed ("  ${JM}  ")`, async () => {
    need();
    await add("follow", "  " + JM + "  ");
    const c = await chips("follow");
    if (!c || !c.includes(JM)) return "no chip " + JM + ": " + JSON.stringify(c);
    const f = await waitFile(TF, f => f.follow.some(x => x.name === JM), 3000);
    if (!f) return "not in taste.json";
    const e = f.follow.find(x => x.name === JM);
    return JSON.stringify(e) === JSON.stringify({name: JM}) ? true : "stored as " + JSON.stringify(e);
  });
  await check("T4", `a duplicate is not added ("${dup}" again)`, async () => {
    need();
    const before = (await chips("follow")) || [];
    await add("follow", dup);
    await sleep(300);
    const after = (await chips("follow")) || [];
    const f = await settle();
    if (after.filter(x => x === dup).length !== 1) return "chips: " + after.filter(x => x === dup).length + " × " + dup;
    if (after.length !== before.length) return `${before.length} chips -> ${after.length}`;
    return f.follow.filter(x => x.name === dup).length === 1 ? true : "taste.json has it twice";
  });
  await check("T2", `× removes a followed person (${rm.name})`, async () => {
    need();
    await remove("follow", rm.name);
    const c = await chips("follow");
    if (c && c.includes(rm.name)) return "the chip is still there";
    const f = await waitFile(TF, f => !f.follow.some(x => x.name === rm.name), 3000);
    return f ? true : "still in taste.json";
  });
  await check("T2", "Muted people: + Add", async () => {
    need();
    await add("mute", "Some Person");
    const f = await waitFile(TF, f => f.mute.some(x => x.name === "Some Person"), 3000);
    return f ? true : "taste.json mute: " + JSON.stringify((readJ(TF) || {}).mute);
  });
  await check("T2", 'Places: + Add by name; the pattern is the name, escaped ("Tel Aviv U.")', async () => {
    need();
    await add("places", "Tel Aviv U.");
    const f = await waitFile(TF, f => f.places.some(p => p[0] === "Tel Aviv U."), 3000);
    if (!f) return "not in taste.json";
    const p = f.places.find(p => p[0] === "Tel Aviv U.");
    let re;
    try { re = new RegExp(p[1]); } catch (e) { return "pattern does not compile: " + p[1]; }
    return re.test("Tel Aviv U.") && !re.test("Tel Aviv Ux") ? true : "pattern " + JSON.stringify(p[1]);
  });
  await check("T4", "a duplicate place is not added (IAS)", async () => {
    need();
    await add("places", "IAS");
    const f = await settle();
    const c = (await chips("places")) || [];
    if (c.filter(x => x === "IAS").length !== 1) return "IAS chips: " + c.filter(x => x === "IAS").length;
    return f.places.filter(p => p[0] === "IAS").length === 1 ? true : "taste.json has IAS twice";
  });
  await check("T2", 'Well-known people and places: "A nudge" stores 0.5', async () => {
    need();
    await pg.click(() => { const s = __pst.taste("notable"); return s && [...s.querySelectorAll("button[data-value]")].find(b => /nudge/i.test(b.textContent)); });
    const f = await waitFile(TF, f => f.notable === 0.5, 3000);
    const on = await pg.eval(`(() => { const s = __pst.taste("notable"); const b = s && [...s.querySelectorAll("button[data-value]")].find(b => /nudge/i.test(b.textContent)); return __pst.on(b); })()`);
    if (!f) return "notable " + JSON.stringify((readJ(TF) || {}).notable);
    return on ? true : "not shown as chosen";
  });
  await check("T4", 'Topics: + Add, trimmed ("  de Sitter holography ")', async () => {
    need();
    await add("topics", "  de Sitter holography ");
    const f = await waitFile(TF, f => f.topics.includes("de Sitter holography"), 3000);
    return f ? true : "topics " + JSON.stringify(((readJ(TF) || {}).topics || []).slice(-3));
  });
  await check("T4", "a duplicate topic is not added (" + T.topics[1] + ")", async () => {
    need();
    await add("topics", T.topics[1]);
    const f = await settle();
    return f.topics.filter(t => t === T.topics[1]).length === 1 ? true : "taste.json has it twice";
  });
  await check("T2", "Less of: + Add", async () => {
    need();
    await add("less", "lattice");
    const f = await waitFile(TF, f => (f.less || []).includes("lattice"), 3000);
    return f ? true : "less " + JSON.stringify((readJ(TF) || {}).less);
  });
  await check("T2", "Cross-lists in picks: off", async () => {
    need();
    await pg.click(() => { const s = __pst.taste("crossLists"); const t = s && (s.matches("[data-taste-toggle]") ? s : s.querySelector("[data-taste-toggle]")); return t; });
    const f = await waitFile(TF, f => f.crossLists === false, 3000);
    return f ? true : "crossLists " + JSON.stringify((readJ(TF) || {}).crossLists);
  });
  await check("T2", `Learned: × puts the key in forget (${learnedRm ? learnedRm.name + " " + learnedRm.key : "none"})`, async () => {
    need();
    if (!learnedRm) return "no learned entries in the fixture";
    await remove("learned", learnedRm.name);
    const f = await waitFile(TF, f => (f.forget || []).includes(learnedRm.key), 3000);
    const t = norm(await pg.eval(`(() => { const s = __pst.taste("learned"); return s ? s.innerText : ""; })()`));
    if (!f) return "forget " + JSON.stringify((readJ(TF) || {}).forget);
    return t.includes(learnedRm.name) ? "still shown" : true;
  });
  await check("T3", 'every write says "Taste: <what changed>", and the rest of taste.json is kept', async () => {
    need();
    fin = readJ(TF);
    const w = puts(srv, "taste.json");
    if (!w.length) return "no writes";
    const bad = w.filter(l => !/^PUT \/taste\.json Taste: \S/.test(l.line));
    if (bad.length) return bad.length + " writes without it, e.g. " + bad[0].line.slice(16, 70);
    const errs = [];
    if (fin.me !== T.me) errs.push("me");
    if (JSON.stringify(fin.perDay) !== "[6]") errs.push("perDay " + JSON.stringify(fin.perDay));
    for (const k of ["follow", "places"]) if (fin[k].length !== T[k].length + (k === "follow" ? 0 : 1)) errs.push(`${k}: ${fin[k].length}`);
    for (const f of T.follow) if (f !== rm && !fin.follow.some(x => x.name === f.name && x.key === f.key)) errs.push("lost " + f.name);
    return errs.length ? errs.join("; ") : true;
  });
  await check("T3", "a failed write shows a quiet line in the tab", async () => {
    need();
    const panel = `(() => { const s = __pst.taste("notable"); const p = s && (s.closest('[role="dialog"]') || s.parentElement); return p ? __pst.norm(p.innerText) : ""; })()`;
    fs.writeFileSync(path.join(srv.lib, ".fail-put"), "");
    const t0 = Date.now(), before = await pg.eval(panel);
    await pg.click(() => { const s = __pst.taste("notable"); return s && [...s.querySelectorAll("button[data-value]")].find(b => /off/i.test(b.textContent)); });
    await sleep(3000);
    const after = await pg.eval(panel);
    fs.rmSync(path.join(srv.lib, ".fail-put"), {force: true});
    if (!srv.log.some(l => l.t >= t0 && /^PUTFAIL \/taste\.json/.test(l.line))) return "no write was tried";
    return after !== before ? true : "nothing shown";
  });
}

// ---- D10, T1: no picks.json (and no taste.json); then picks.json with no picks
async function noPicks(srv) {
  note("no picks.json, 390: " + srv.origin);
  let pg = await openPage(srv, PHONE, ghPrefs(srv));
  await openExplore(pg);
  await sleep(2500);
  await check("D10", "no picks.json: no deck, no line, no badge", async () => {
    const r = await pg.fn(() => ({rows: __pst.rows().length, deck: !!__pst.deck(), done: !!document.getElementById("picks-done"), badge: __pst.badge()}));
    if (!r.rows) return "Explore shows no rows (test problem)";
    const errs = [];
    if (r.deck) errs.push("#picks-deck");
    if (r.done) errs.push("#picks-done");
    if (r.badge !== null) errs.push("badge " + r.badge);
    return errs.length ? errs.join(", ") : true;
  });
  await check("E1", "no picks.json: no marks, no tags", async () => {
    const n = await pg.eval(`[...document.querySelectorAll(".fit-mark,.for-you-tag")].filter(__pst.vis).length`);
    return n ? n + " marks or tags" : true;
  });
  await check("T1", 'no taste.json yet: "Your taste settings appear after the first picks are made."', async () => {
    if (!(await openTaste(pg))) return "no Taste tab";
    const t = norm(await pg.eval("document.body.innerText"));
    return t.includes("Your taste settings appear after the first picks are made.") ? true : "the sentence is not shown";
  });
  await pg.close();
  // picks.json whose days have no picks
  const p = JSON.parse(JSON.stringify(PICKS));
  p.days.forEach(d => { d.picks = []; });
  writeJ(path.join(srv.lib, "picks.json"), p);
  pg = await openPage(srv, PHONE, ghPrefs(srv));
  await openExplore(pg);
  await sleep(2500);
  await check("D10", "no picks in the last 10 days: no deck, no line, no badge", async () => {
    const r = await pg.fn(() => ({rows: __pst.rows().length, deck: !!__pst.deck(), done: !!document.getElementById("picks-done") && __pst.vis(document.getElementById("picks-done")), badge: __pst.badge()}));
    if (!r.rows) return "Explore shows no rows (test problem)";
    const errs = [];
    if (r.deck) errs.push("#picks-deck");
    if (r.done) errs.push("#picks-done");
    if (r.badge !== null) errs.push("badge " + r.badge);
    return errs.length ? errs.join(", ") : true;
  });
  await pg.close();
}

// ---- D11, T1: a library without write access (a site with its own lists: no src.putJSON)
async function readOnly(srv) {
  note("without write access (a site with its lists), 390: " + srv.origin);
  const pg = await openPage(srv, PHONE, {feedSeen: dayBefore(OLDEST)});
  await openExplore(pg);
  await pg.waitFor(() => !!__pst.topId(), [], 8000);
  const q = queueOf({}).und;
  const need = async () => { if (!(await pg.eval("!!__pst.deck()"))) throw new Error("no #picks-deck"); };
  await check("D11", "the deck shows", async () => {
    const t = await H.topId(pg);
    return t === q[0] ? true : "top card " + t;
  });
  await check("D11", "the add is not offered (no visible ＋ button)", async () => {
    await need();
    const n = await pg.eval(`[...__pst.deck().querySelectorAll('button[data-pick-act="add"]')].filter(__pst.vis).length`);
    return n ? "a visible add button" : true;
  });
  await check("D11", "a right drag past 30% springs back", async () => {
    await need();
    const g = await pg.fn(() => Object.assign(__pst.rect(__pst.top()), {id: __pst.topId()}));
    await pg.drag(g.x, g.y, [[0.42 * g.width, 0, 260]]);
    await sleep(1000);
    const now = await pg.fn(() => Object.assign(__pst.rect(__pst.top()), {id: __pst.topId()}));
    return now.id === g.id && Math.abs(now.left - g.left) <= 2 ? true : `top ${now.id}, moved ${Math.round(now.left - g.left)} px`;
  });
  await check("D11", "× and ◷ work, kept on the device (after a reload)", async () => {
    await need();
    await pg.click(() => __pst.act("no"));
    const a = await pg.waitFor(id => __pst.topId() === id, [q[1]], 2500);
    if (!a) return "× did not move on (top " + (await H.topId(pg)) + ")";
    await pg.click(() => __pst.act("later"));
    const b = await pg.waitFor(id => __pst.topId() === id, [q[2]], 2500);
    if (!b) return "◷ did not move on (top " + (await H.topId(pg)) + ")";
    await sleep(800);
    await pg.reload();
    await openExplore(pg);
    const c = await pg.waitFor(id => __pst.topId() === id, [q[2]], 6000);
    return c ? true : "after a reload the top card is " + (await H.topId(pg));
  });
  await check("D11", "nothing is written or started", async () => {
    const w = srv.log.filter(l => /^(PUT|POST)/.test(l.line));
    return w.length ? w.length + " requests: " + w[0].line.slice(0, 80) : true;
  });
  await check("T1", "no Taste tab without write access", async () => {
    await pg.click(() => document.querySelector('button[aria-label="Settings"]')).catch(() => {});
    await sleep(700);
    const t = await pg.eval(`(() => { const t = document.querySelector('[data-settings-tab="taste"]'); return !!(t && __pst.vis(t)); })()`);
    return t ? "a Taste tab" : true;
  });
  await pg.close();
}

// ---- D12: feed.json newer than picks.json
async function stale(srv) {
  note("feed.json newer than picks.json, 1400: " + srv.origin);
  const re = /\/actions\/workflows\/picks\.yml\/dispatches/;
  const t0 = Date.now();
  const pg = await openPage(srv, DESK, ghPrefs(srv));
  await openExplore(pg);
  await check("D12", "the app starts picks.yml when feed.json's newest day is newer than picks.json's", async () => {
    const p = await waitPost(srv, re, t0, 10000);
    if (!p.length) return "no POST to picks.yml";
    await sleep(2000);
    const n = posts(srv, re, t0).length;
    return n === 1 ? true : n + " POSTs";
  });
  await check("D12", "not again within 45 minutes (a reload)", async () => {
    if (!posts(srv, re, t0).length) return "it was never started";
    const t1 = Date.now();
    await pg.reload();
    await openExplore(pg);
    await sleep(7000);
    const n = posts(srv, re, t1).length;
    return n === 0 ? true : n + " more POSTs";
  });
  await check("D12", "again after 45 minutes", async () => {
    if (!posts(srv, re, t0).length) return "it was never started";
    const t1 = Date.now();
    await pg.setClock(46 * 60000);
    await pg.reload();
    await openExplore(pg);
    const p = await waitPost(srv, re, t1, 10000);
    return p.length === 1 ? true : p.length + " POSTs";
  });
  await check("D12", "picks.json is read again when Explore next refreshes (after a feed check): its new picks in the deck, the top card staying (S6)", async () => {
    const before = await H.topId(pg);
    const want = PICKS.days[0].picks.find(id => !SWIPES[id]);
    if (before === want) return "the newest day's picks show before the refresh (test problem)";
    writeJ(path.join(srv.lib, "picks.json"), PICKS);
    const t1 = Date.now();
    await pg.click(() => [...document.querySelectorAll('button[aria-label="Check arXiv for new papers"]')].find(__pst.vis));
    const f = await waitPost(srv, /feed\.yml/, t1, 5000);
    if (!f.length) return "the refresh did not start feed.yml (test problem)";
    const feed = JSON.parse(JSON.stringify(FEED));
    feed.updated = feed.checked = new Date(NOW + (Date.now() - T0) + 46 * 60000).toISOString().replace(/\.\d+Z$/, "+00:00");
    writeJ(path.join(srv.lib, "feed.json"), feed);
    const ok = await pg.waitFor(id => !!document.querySelector('.pick-card[data-id="' + id + '"]'), [want], 30000, 250);
    const top = await H.topId(pg);
    return !ok ? want + " is not in the deck's first three" : top === before ? true : "the top card moved: " + top + ", was " + before;
  });
  await pg.close();
}

// ================================================================== main
async function main() {
  // the library's lists, the feed up to picks.json's newest day
  const feed = readJ(path.join(LIBSRC, "feed.json"));
  if (!feed) { console.error("cannot read " + path.join(LIBSRC, "feed.json")); process.exit(2); }
  FEED = Object.assign({}, feed, {items: feed.items.filter(i => i.announced <= NEWEST)});
  FEED.items.forEach((i, n) => { const id = String(i.id).replace(/v\d+$/, ""); FEED_DAY[id] = i.announced; FEED_ORDER[id] = n; FEED_ITEM[id] = i; });
  for (const d of DAYS) if (!FEED.items.some(i => i.announced === d.day)) note("feed.json has no papers of " + d.day + " (Explore's checks of that day are empty)");
  // E3: one more followed name, an author of the newest day's paper that is not a pick (none of the fixture's wrote one)
  const cand = FEED.items.filter(i => i.announced === NEWEST && i.authors.length >= 2 && !DAYS[0].picks.includes(i.id) && (!paperOf(i.id) || paperOf(i.id).level === 0))
    .sort((a, b) => (paperOf(a.id) ? 0 : 1) - (paperOf(b.id) ? 0 : 1));
  if (cand.length) EXTRA_FOLLOW = cand[0].authors[0];
  FOLLOW_NAMES = TASTE.follow.map(f => f.name).concat(EXTRA_FOLLOW ? [EXTRA_FOLLOW] : []);
  // D3: a fifth reason on a pick that has four
  const four = Q.slice(3).find(id => paperOf(id).why.length === 4);
  if (four) FIFTH = {id: four, why: ["topic", "zq fifth reason for the test"]};
  note(`queue from the fixtures: ${Q.join(" ")}; followed for E3: ${EXTRA_FOLLOW}; five reasons: ${FIFTH && FIFTH.id}`);

  // ports
  const free = [];
  for (const p of PORTS) if (await portFree(p)) free.push(p);
  if (free.length < 6) { console.error("need 6 free ports in 9461-9469, have " + free.join(" ")); process.exit(2); }
  // the site
  const site = path.join(TMP, "site");
  const b = spawnSync("python3", [path.join(REPO, "epsilon_viewer.py"), "build", "-q", site]);
  if (b.status !== 0) { console.error("build failed:\n" + b.stderr); process.exit(2); }
  // the libraries
  const libA = makeLib("A"), libB = makeLib("B", {picks: false, taste: false, swipes: false});
  const libC = makeLib("C", {tweak: false});
  const pc = JSON.parse(JSON.stringify(PICKS)); pc.days = pc.days.slice(1); writeJ(path.join(libC, "picks.json"), pc);
  // a site with its own lists (no GitHub: no writing)
  const siteR = path.join(TMP, "site-readonly");
  fs.cpSync(site, siteR, {recursive: true});
  for (const f of ["library.json", "reading.json", "config.json"]) if (fs.existsSync(path.join(LIBSRC, f))) fs.copyFileSync(path.join(LIBSRC, f), path.join(siteR, f));
  writeJ(path.join(siteR, "feed.json"), FEED);
  writeJ(path.join(siteR, "picks.json"), PICKS);
  fs.copyFileSync(path.join(FIX, "taste.json"), path.join(siteR, "taste.json"));
  const emptyLib = path.join(TMP, "lib-empty"); fs.mkdirSync(emptyLib);

  // Chrome
  const [pChrome, pA, pB, pC, pR] = free;
  const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${pChrome}`, `--user-data-dir=${path.join(TMP, "chrome")}`,
    "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--hide-scrollbars", "--mute-audio",
    "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
    "--window-size=1400,900", "about:blank"], {stdio: ["ignore", "ignore", "pipe"]});
  procs.push(chrome);
  chrome.stderr.on("data", d => fs.appendFileSync(path.join(TMP, "chrome.err"), d));
  let ws = null;
  for (let i = 0; i < 100 && !ws; i++) {
    try { ws = (await (await fetch(`http://127.0.0.1:${pChrome}/json/version`)).json()).webSocketDebuggerUrl; } catch (e) { await sleep(100); }
  }
  if (!ws) { console.error("Chrome did not start"); process.exit(2); }
  cdp = await CDP.connect(ws);

  const sA = startMock(pA, site, libA), sB = startMock(pB, site, libB), sC = startMock(pC, site, libC), sR = startMock(pR, siteR, emptyLib);
  for (const s of [sA, sB, sC, sR]) if (!(await waitHttp(s.origin + "/index.html", 8000))) { console.error("stand-in on " + s.port + " did not start"); process.exit(2); }

  const run = async (name, f) => {
    try { await f(); } catch (e) { fail(name, "the scenario stopped", String((e && e.message) || e).split("\n")[0]); }
  };
  await run("phone", () => phone(sA));
  // the wide screen starts again from the fixtures
  const libA2 = makeLib("A2");
  const sA2 = Object.assign(startMock(free[5], site, libA2));
  await waitHttp(sA2.origin + "/index.html", 8000);
  await run("wide", () => wide(sA2));
  await run("no picks", () => noPicks(sB));
  await run("read-only", () => readOnly(sR));
  await run("stale", () => stale(sC));

  const rules = [...new Set(failed)];
  console.log(`\n${nOk} ok, ${nFail} FAIL` + (rules.length ? ` (rules failing: ${rules.join(" ")})` : ""));
  if (KEEP) console.log("kept: " + TMP);
  try { cdp.ws.close(); } catch (e) {}
  process.exit(nFail ? 1 : 0);
}
main().catch(e => { console.error("crashed: " + (e && e.stack || e)); cleanup(); process.exit(2); });
