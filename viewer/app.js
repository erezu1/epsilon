// Epsilon app: your library, new papers in your arXiv categories, reading, settings, offline copies.
//
// Where papers come from:
//   - a static site built by epsilon_viewer.py (library.json next to this page), or
//   - the private GitHub repo made for the library (erezu1/epsilon-library), read through GitHub's API with a
//     token the reader types into Settings; it is stored on this device only. Converting a paper starts
//     the repo's "convert" workflow; the paper appears in the library a few minutes later.
// Addresses: ./ (library), ?v=new (new papers; &a=<arXiv id>: at that paper, its abstract open), ?p=<key> (a paper, #id for a place in it).
(function () {
  "use strict";
  var main = document.querySelector("main");
  var root = document.documentElement;
  var theme = window.L2M_THEME || null;
  // A keyboard lies over the page, which keeps its size and does not slide (Chrome's VirtualKeyboard API): with only
  // the view shrunk instead, scrolling with a keyboard up first slides the view down the page, and the bar, fixed to
  // the page's top, out of sight. What sits at the foot rises over it (theme.css: env(keyboard-inset-height)); a field
  // it would cover is brought above it
  var keys = navigator.virtualKeyboard || null;
  if (keys) {
    try { keys.overlaysContent = true; } catch (e) {}
    keys.addEventListener("geometrychange", function () { setTimeout(fieldInSight, 80); });
    document.addEventListener("focusin", function () { setTimeout(fieldInSight, 400); });
  }
  function fieldInSight() {
    var el = document.activeElement, h = keys && keys.boundingRect ? keys.boundingRect.height : 0;
    if (!h || !el || !/^(INPUT|TEXTAREA)$/.test(el.tagName) || el.closest(".l2m-fnsheet, .l2m-bar, #app-bar")) return;   // (risen with it, or at the top)
    var over = el.getBoundingClientRect().bottom - (window.innerHeight - h - 16);
    if (over <= 0) return;
    var box = el.closest(".menu-inner, .app-sheet-body");
    if (box) box.scrollBy({top: over, behavior: "smooth"}); else window.scrollBy({top: over, behavior: "smooth"});
  }
  var src = null;              // where papers come from (see staticSource / githubSource)
  var lib = null, feed = null, config = null;
  var view = null, current = null, urls = [];
  var PREFS = "l2m-app";
  // the library repo was renamed (l2m-library -> epsilon-library): a device that kept the old name moves over
  try {
    var saved0 = JSON.parse(localStorage.getItem(PREFS) || "{}");
    if (saved0.repo === "erezu1/l2m-library") { saved0.repo = "erezu1/epsilon-library"; localStorage.setItem(PREFS, JSON.stringify(saved0)); }
  } catch (e) {}
  var OFFLINE_CACHE = "l2m-offline-v1";

  // ---------------------------------------------------------------- small helpers
  function esc(t) {
    return String(t == null ? "" : t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function store(k, v) {
    try {
      var all = JSON.parse(localStorage.getItem(PREFS) || "{}") || {};
      if (v === undefined) return all[k];
      all[k] = v;
      localStorage.setItem(PREFS, JSON.stringify(all));
    } catch (e) { return undefined; }
  }
  // every message is one sheet at the foot of the screen: words, and what can be done about them (an answer, an Undo)
  function toast(html, ms) {
    var t = document.getElementById("app-toast");
    if (!t) { t = document.createElement("div"); t.id = "app-toast"; t.className = "app-toast glass glass-bottom"; t.setAttribute("role", "status"); document.body.appendChild(t); }
    ms = ms || 4000;
    t.innerHTML = html;
    t.onclick = null; t.l2mAway = null;            // (what the message before had to do goes with it)
    if (window.L2M_footer) L2M_footer(t, true);
    clearTimeout(t.l2mTimer);
    t.l2mTimer = setTimeout(function () { if (window.L2M_footer) L2M_footer(t, false); }, ms);
  }
  // a message that asks: the question, and two pills (the answer one first); it stays until answered
  function ask(html, yes, onYes, onNo) {
    toast('<span class="app-ask"><span class="app-ask-q">' + html + '</span><span class="app-confirm-acts">' +
          '<button type="button" class="app-pill" data-ask="no">Not now</button>' +
          '<button type="button" class="app-pill app-ask-yes" data-ask="yes">' + yes + "</button></span></span>", 600000);
    var t = document.getElementById("app-toast");
    t.onclick = function (e) {
      var b = e.target.closest("[data-ask]");
      if (!b) return;
      t.onclick = null;
      clearTimeout(t.l2mTimer);
      if (window.L2M_footer) L2M_footer(t, false);
      if (b.getAttribute("data-ask") === "yes") onYes(); else if (onNo) onNo();
    };
  }
  // a message with one thing to do about it (Undo): gone by itself after a few seconds; its x closes it at once
  function toastAct(html, label, fn, ms) {
    toast('<span class="app-ask app-act-row"><span class="app-ask-q">' + html + '</span><span class="app-confirm-acts">' +
          '<button type="button" class="app-pill app-ask-yes" data-act-go>' + label + "</button>" +
          '<button type="button" class="bar-btn app-toast-x" data-toast-x aria-label="Close">' + ((theme && theme.icons && theme.icons.close) || "&times;") +
          "</button></span></span>", ms || 5000);
    var t = document.getElementById("app-toast");
    function away(go) {
      t.onclick = null; t.l2mAway = null;
      clearTimeout(t.l2mTimer);
      if (window.L2M_footer) L2M_footer(t, false);
      if (go) fn();
    }
    t.l2mAway = function () { away(false); };
    t.onclick = function (e) {
      var go = e.target.closest("[data-act-go]");
      if (go || e.target.closest("[data-toast-x]")) away(!!go);
    };
  }
  function toastAway() {                  // a message with a thing to do, gone as its x would take it (nothing done)
    var t = document.getElementById("app-toast");
    if (t && t.classList.contains("open") && t.l2mAway) t.l2mAway();
  }
  function eatClick() {                    // the click a gesture ends in: not also a tap
    var stop = function (ev) { ev.preventDefault(); ev.stopPropagation(); window.removeEventListener("click", stop, true); };
    window.addEventListener("click", stop, true);
    setTimeout(function () { window.removeEventListener("click", stop, true); }, 600);
  }
  // a long press (touch, pen, a held mouse button, or the context menu): FN, and the click it ends in is eaten
  function onLong(el, fn) {
    var t = null, x = 0, y = 0, eat = eatClick;
    function fire() { t = null; if (navigator.vibrate) { try { navigator.vibrate(12); } catch (e) {} } eat(); fn(); }
    el.addEventListener("pointerdown", function (e) {
      if (e.button !== 0) return;
      x = e.clientX; y = e.clientY;
      clearTimeout(t); t = setTimeout(fire, 480);
    });
    el.addEventListener("pointermove", function (e) { if (t && Math.abs(e.clientX - x) + Math.abs(e.clientY - y) > 10) { clearTimeout(t); t = null; } });
    ["pointerup", "pointercancel", "pointerleave"].forEach(function (n) { el.addEventListener(n, function () { clearTimeout(t); t = null; }); });
    el.addEventListener("contextmenu", function (e) { e.preventDefault(); if (t) { clearTimeout(t); t = null; fn(); } else fn(); });
  }
  // A folder's chip dragged to a new place among the folders (All, Unfiled and + stay where they are): on a touch
  // screen after a long press (it lifts), with a mouse as soon as it moves. Lifted, it leaves a gap of its size in the
  // row and floats over the page (in a layer of its own, so the row, which scrolls, cuts neither it nor its shadow); the
  // others give way to the gap, and the row scrolls along at its edges. Past the first or last folder, or up and
  // down, it follows held back; let go, it glides into the gap. A long press let go where it began (or a right click)
  // opens the folder's sheet instead.
  // All and Unfiled (PINNED) move the same way, but about their own place only, and always come back to it.
  function chipDrag(chip, id, pinned) {
    var st = null, gap = null;
    function row() { return (gap || chip).parentNode; }
    function peers() { return Array.prototype.slice.call(row().querySelectorAll("[data-folder-chip]")); }
    function slotLeft(el) { var r = el.parentNode; return r.getBoundingClientRect().left + el.offsetLeft - r.scrollLeft; }
    function order() { return peers().map(function (p) { return p.getAttribute("data-view"); }).join(); }
    function slide(el, from) {                           // from where it was to its new place
      var d = from - slotLeft(el);
      el.style.transition = "none";
      el.style.transform = "translateX(" + d + "px)";
      void el.offsetWidth;
      el.style.transition = "transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)";
      el.style.transform = "";
    }
    // held back: at first it keeps up with the finger, then falls behind more and more, but never stops following
    // (it keeps moving however far the finger goes; d sets how soon it falls behind)
    function band(v, d) { return d * Math.log(1 + v / d); }
    function follow(x, y) {
      st.lastX = x;
      if (y != null) st.lastY = y;
      if (Math.abs(x - st.x) > 6) st.moved = true;
      var ps = pinned ? [gap] : peers(), rw = row(), w = gap.offsetWidth, first = ps[0], last = ps[ps.length - 1];
      var lo = slotLeft(first), hi = slotLeft(last) + last.offsetWidth - w;     // (pinned: its own place, both ends)
      var raw = x - st.off, left = Math.max(lo, Math.min(hi, raw));
      var shown = raw < lo ? lo - band(lo - raw, 40) : raw > hi ? hi + band(raw - hi, 40) : left;
      var dy = st.lastY - st.y, ty = (dy < 0 ? -1 : 1) * band(Math.abs(dy), 10);   // (up and down held back harder)
      // a neighbour gives way to the gap once the chip covers half of it
      for (var k = 0; !pinned && k < ps.length; k++) {
        ps = peers();
        var i = ps.indexOf(gap), n = ps[i + 1], p = ps[i - 1], was;
        if (n && left + w > slotLeft(n) + n.offsetWidth / 2) { was = slotLeft(n); rw.insertBefore(n, gap); slide(n, was); }
        else if (p && left < slotLeft(p) + p.offsetWidth / 2) { was = slotLeft(p); rw.insertBefore(p, gap.nextSibling); slide(p, was); }
        else break;
      }
      chip.style.left = shown + "px";
      chip.style.top = (st.top0 + ty) + "px";
    }
    function edges() {                                   // held by an edge of the row: it scrolls along
      if (!st || !st.lifted || pinned) return;           // (not for All, Unfiled: they stay about their place)
      var rw = row(), r = rw.getBoundingClientRect(), x = st.lastX;
      var v = x == null ? 0 : x < r.left + 36 ? -7 : x > r.right - 36 ? 7 : 0;
      if (v && rw.scrollWidth > rw.clientWidth) { rw.scrollLeft += v; follow(x, st.lastY); }
      st.raf = requestAnimationFrame(edges);
    }
    function lift() {
      st.lifted = true;
      st.timer = null;
      sw = null; pull = null; mousePull = null;          // (not the lists' swipe, nor the pull to refresh)
      var r = chip.getBoundingClientRect();
      st.off = st.x - r.left;
      st.top0 = r.top;
      st.lastY = st.y;
      st.order0 = pinned ? "" : order();
      gap = document.createElement("span");
      gap.className = "lib-folder-gap";
      if (!pinned) gap.setAttribute("data-folder-chip", "");
      gap.setAttribute("data-view", id);
      gap.style.width = r.width + "px";
      gap.style.height = r.height + "px";
      chip.parentNode.insertBefore(gap, chip);
      document.body.appendChild(chip);
      chip.style.cssText = "position:fixed;left:" + r.left + "px;top:" + r.top + "px;width:" + r.width + "px;height:" + r.height +
        "px;box-sizing:border-box;margin:0;z-index:70;transition:none;";      // (its whole size as it was: no jump)
      chip.classList.add("lifted");
      if (st.pid != null) { try { chip.setPointerCapture(st.pid); } catch (x) {} }   // (moved: taken back)
      if (st.touch && navigator.vibrate) { try { navigator.vibrate(12); } catch (e) {} }
      edges();
    }
    function cancel() { if (st && st.timer) clearTimeout(st.timer); st = null; }
    function drop() {
      var s0 = st;
      st = null;
      if (!s0) return;
      if (s0.timer) clearTimeout(s0.timer);
      cancelAnimationFrame(s0.raf);
      if (!s0.lifted) return;
      eatClick();
      var t = gap.getBoundingClientRect(), changed = !pinned && order() !== s0.order0, at = pinned ? -1 : peers().indexOf(gap), g = gap;
      chip.classList.remove("lifted");
      chip.style.transition = "left 180ms cubic-bezier(0.2, 0.8, 0.2, 1), top 180ms cubic-bezier(0.2, 0.8, 0.2, 1), transform 180ms ease";
      chip.style.left = t.left + "px";
      chip.style.top = t.top + "px";
      setTimeout(function () {                           // landed: back in the row, in the gap's place
        g.replaceWith(chip);
        chip.style.cssText = "";
        if (gap === g) gap = null;
        if (changed) moveFolder(id, at);
      }, 190);
      if (!changed && s0.touch && !s0.moved && !pinned) folderSheet(id);
    }
    chip.addEventListener("pointerdown", function (e) {
      if (e.button !== 0 || gap) return;
      st = {x: e.clientX, y: e.clientY, touch: e.pointerType !== "mouse", lifted: false, moved: false, lastX: null, pid: e.pointerId};
      if (st.touch) st.timer = setTimeout(lift, 450);
      else { try { chip.setPointerCapture(e.pointerId); } catch (x) {} }
    });
    chip.addEventListener("pointermove", function (e) {
      if (!st) return;
      if (!st.lifted) {
        var d = Math.abs(e.clientX - st.x) + Math.abs(e.clientY - st.y);
        if (st.touch) { if (d > 10) cancel(); return; }
        if (Math.abs(e.clientX - st.x) > 6 || Math.abs(e.clientY - st.y) > 6) lift(); else return;
      }
      follow(e.clientX, e.clientY);
    });
    chip.addEventListener("touchmove", function (e) {   // lifted: the finger moves the chip, not the page
      if (st && st.lifted) { e.preventDefault(); follow(e.touches[0].clientX, e.touches[0].clientY); }
    }, {passive: false});
    chip.addEventListener("pointerup", function () { if (st && st.lifted) drop(); else cancel(); });
    chip.addEventListener("pointercancel", function () { if (st && st.lifted) drop(); else cancel(); });
    chip.addEventListener("touchend", function () { if (st && st.lifted) drop(); });
    chip.addEventListener("contextmenu", function (e) {
      e.preventDefault();
      if (st && st.touch) return;                       // (a touch's long press lifts it; its sheet comes as it is let go)
      if (!pinned) folderSheet(id);
    });
  }
  // ---------------------------------------------------------------- a sheet from the bottom, for a paper's folder
  // (and removing it) and for a folder's name: a tap outside it, back or Escape closes it, and does nothing else
  var appSheet = null, appSheetOpen = false, appSheetAt = 0;
  function openAppSheet(title, html, wire) {
    var I = theme.icons || {};
    if (!appSheet) {
      appSheet = document.createElement("div");
      appSheet.className = "l2m-fnsheet app-sheet glass glass-bottom";
      appSheet.setAttribute("role", "dialog");
      appSheet.setAttribute("aria-modal", "true");
      appSheet.setAttribute("aria-hidden", "true");
      appSheet.tabIndex = -1;
      appSheet.innerHTML = '<div class="sheet-inner"><div class="sheet-head"><span class="sheet-title"></span>' +
        '<button type="button" class="bar-btn" data-sheet-close aria-label="Close">' + (I.close || "&times;") + "</button></div>" +
        '<div class="app-sheet-body"></div></div>';
      document.body.appendChild(appSheet);
      appSheet.querySelector("[data-sheet-close]").addEventListener("click", function () { closeAppSheet(); });
    }
    appSheet.querySelector(".sheet-title").innerHTML = title;
    appSheet.setAttribute("aria-label", appSheet.querySelector(".sheet-title").textContent);
    var body = appSheet.querySelector(".app-sheet-body");
    body.innerHTML = html;
    wire(body);
    if (!appSheetOpen) {
      closePanel("jump");
      try { if (!(history.state || {}).l2mSheet) history.pushState(Object.assign({}, history.state || {}, {l2mSheet: true}), ""); } catch (e) {}
    }
    appSheetOpen = true;
    appSheetAt = Date.now();
    if (window.L2M_footer) L2M_footer(appSheet, true);
  }
  function closeAppSheet(how) {       // how: "pop" (closed by back), "jump" (something else follows at once)
    if (!appSheetOpen) return;
    appSheetOpen = false;
    if (window.L2M_footer) L2M_footer(appSheet, false);
    if (document.activeElement && appSheet.contains(document.activeElement)) document.activeElement.blur();
    try {
      if (how !== "pop" && (history.state || {}).l2mSheet) {
        if (how === "jump") { var st = Object.assign({}, history.state); delete st.l2mSheet; history.replaceState(st, ""); }
        else { skipPop = true; history.back(); }
      }
    } catch (e) {}
  }
  // the folders as a choice: none, each folder, and a new one (named in place)
  function folderChoice(cur) {
    var I = theme.icons || {};
    return '<p class="menu-head">Folder</p><div class="opt-list" role="radiogroup" aria-label="Folder">' +
      [{id: "", name: "No folder"}].concat(folderList()).map(function (f) {
        return '<button type="button" class="opt" role="radio" aria-checked="' + ((f.id || null) === cur) + '" data-folder="' + esc(f.id) + '">' +
          '<span class="opt-name">' + esc(f.name) + '</span><span class="opt-check">' + (I.check || "&#10003;") + "</span></button>";
      }).join("") +
      '<button type="button" class="opt app-opt-new" data-folder-new><span class="opt-name">New folder&hellip;</span></button></div>' +
      '<form class="app-newfolder" hidden><input class="app-field" name="n" placeholder="Folder name" maxlength="40" autocomplete="off" ' +
      'aria-label="The new folder\u2019s name"><button type="submit" class="app-pill">Create</button></form>';
  }
  function wireChoice(body, pick) {
    Array.prototype.forEach.call(body.querySelectorAll("[data-folder]"), function (b) {
      b.addEventListener("click", function () {
        Array.prototype.forEach.call(body.querySelectorAll("[data-folder]"), function (o) { o.setAttribute("aria-checked", o === b ? "true" : "false"); });
        pick(b.getAttribute("data-folder") || null);
      });
    });
    var form = body.querySelector(".app-newfolder");
    body.querySelector("[data-folder-new]").addEventListener("click", function () {
      form.hidden = false;
      form.querySelector("input").focus();
    });
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var name = form.querySelector("input").value.trim();
      if (!name) return;
      var same = folderList().filter(function (f) { return f.name.toLowerCase() === name.toLowerCase(); })[0];
      pick(same ? same.id : makeFolder(name), true);
    });
  }
  function paperTitle(k) {
    var x = ((lib && lib.papers) || []).filter(function (p) { return keyOf(p) === k; })[0];
    if (x) return x.titleHtml || esc(x.title || k);
    var f = ((feed && feed.items) || []).filter(function (i) { return arxivKey(i.id) === k; })[0];
    return f ? f.titleHtml || esc(f.title) : esc(k);
  }
  // a paper's sheet: its folder; and, for one in the library, removing it (the row's own confirmation)
  function paperSheet(k) {
    var inLib = ((lib && lib.papers) || []).some(function (p) { return keyOf(p) === k; });
    openAppSheet(paperTitle(k), folderChoice(folderOf(k)) +
      (inLib && src && src.run ? '<p class="app-row app-sheet-acts"><button type="button" class="app-pill app-danger" data-sheet-remove>Remove from the library</button></p>' : ""),
      function (body) {
        wireChoice(body, function (id) {
          placeIn(k, id);
          toast(id ? "Moved to <em>" + esc(folders[id].name) + "</em>." : "Out of its folder.");
          setTimeout(function () { closeAppSheet(); }, 220);
        });
        var rm = body.querySelector("[data-sheet-remove]");
        if (rm) rm.addEventListener("click", function () {
          closeAppSheet();
          var li = main.querySelector('[data-pane="app:library"] li[data-k="' + (window.CSS && CSS.escape ? CSS.escape(k) : k) + '"]');
          var c = li && li.querySelector(".app-confirm");
          if (c) { confirmOpen(c, true); setTimeout(function () { c.scrollIntoView({block: "nearest", behavior: "smooth"}); }, 320); }
        });
      });
  }
  // Explore's long press on "+": the folder first, then added
  function addSheet(b) {
    var id = b.getAttribute("data-convert"), k = arxivKey(id), chosen = folderOf(k);
    openAppSheet(paperTitle(k), folderChoice(chosen) +
      '<p class="app-row app-sheet-acts"><button type="button" class="app-pill app-ask-yes" data-sheet-add>Add to the library</button></p>',
      function (body) {
        function pick(fid, made) {
          chosen = fid;
          if (!made) return;
          store("folders", folders);                // a new folder: kept, shown chosen, the name field folded away
          var n = document.createElement("div");
          n.innerHTML = folderChoice(fid);
          body.querySelector(".opt-list").replaceWith(n.querySelector(".opt-list"));
          body.querySelector(".app-newfolder").replaceWith(n.querySelector(".app-newfolder"));
          wireChoice(body, pick);
        }
        wireChoice(body, pick);
        body.querySelector("[data-sheet-add]").addEventListener("click", function () {
          closeAppSheet();
          if (chosen) placeIn(k, chosen);
          b.disabled = true; b.classList.add("app-busy-btn"); b.innerHTML = SPIN;
          convert([id]);
        });
      });
  }
  // a folder's sheet (a long press on its chip): its name, or it deleted (its papers unfiled)
  function folderSheet(id) {
    var f = folders[id];
    if (!f || f.gone) return;
    var l = folderList(), at = l.map(function (x) { return x.id; }).indexOf(id);
    openAppSheet("Folder", '<form class="app-newfolder app-rename"><input class="app-field" name="n" value="' + esc(f.name) +
      '" maxlength="40" autocomplete="off" aria-label="The folder\u2019s name"><button type="submit" class="app-pill">Rename</button></form>' +
      (l.length > 1 ? '<p class="app-row app-sheet-move"><button type="button" class="app-pill" data-folder-move="-1"' + (at <= 0 ? " disabled" : "") + ">Move left</button>" +
        '<button type="button" class="app-pill" data-folder-move="1"' + (at >= l.length - 1 ? " disabled" : "") + ">Move right</button></p>" : "") +
      '<p class="app-row app-sheet-acts"><button type="button" class="app-pill app-danger" data-folder-drop>Delete the folder</button></p>',
      function (body) {
        Array.prototype.forEach.call(body.querySelectorAll("[data-folder-move]"), function (b) {
          b.addEventListener("click", function () {
            var i = folderList().map(function (x) { return x.id; }).indexOf(id) + +b.getAttribute("data-folder-move");
            moveFolder(id, i);
            folderSheet(id);                           // (the sheet again, its buttons for the new place)
          });
        });
        body.querySelector("form").addEventListener("submit", function (e) {
          e.preventDefault();
          var name = body.querySelector("input").value.trim();
          if (name && name !== f.name) renameFolder(id, name);
          closeAppSheet();
        });
        body.querySelector("[data-folder-drop]").addEventListener("click", function () {
          var name = f.name;
          dropFolder(id);
          closeAppSheet();
          toast("Deleted <em>" + esc(name) + "</em>; its papers are unfiled.");
        });
      });
  }
  function newFolderSheet() {
    openAppSheet("New folder", '<form class="app-newfolder"><input class="app-field" name="n" placeholder="Folder name" maxlength="40" autocomplete="off" ' +
      'aria-label="The new folder\u2019s name"><button type="submit" class="app-pill">Create</button></form>',
      function (body) {
        var inp = body.querySelector("input");
        setTimeout(function () { inp.focus(); }, 60);
        body.querySelector("form").addEventListener("submit", function (e) {
          e.preventDefault();
          var name = inp.value.trim();
          if (!name) return;
          var id = makeFolder(name);
          closeAppSheet("jump");
          orgChanged();
          showFolder(id);
        });
      });
  }
  // copying from the lists: their formulas as LaTeX ($...$), as in a paper
  document.addEventListener("copy", function (e) {
    if (!isPage(current) || !e.clipboardData) return;
    var sel = window.getSelection && window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return;
    var range = sel.getRangeAt(0);
    if (!main.contains(range.commonAncestorContainer)) return;
    function formulaOf(n) { var el = n.nodeType === 1 ? n : n.parentElement; return el && el.closest && el.closest("mjx-container[data-tex]"); }
    var r = range.cloneRange(), a = formulaOf(r.startContainer), b = formulaOf(r.endContainer);
    if (a) r.setStartBefore(a);
    if (b) r.setEndAfter(b);
    var frag = r.cloneContents(), forms = frag.querySelectorAll("mjx-container[data-tex]");
    if (!forms.length) return;
    Array.prototype.forEach.call(forms, function (f) { f.replaceWith(document.createTextNode("$" + f.getAttribute("data-tex") + "$")); });
    Array.prototype.forEach.call(frag.querySelectorAll("button, .bar-btn, svg"), function (x) { x.remove(); });
    var box = document.createElement("div");
    box.style.cssText = "position:fixed;left:-9999px;top:0;width:600px";
    box.appendChild(frag);
    document.body.appendChild(box);
    var text = box.innerText;
    box.remove();
    e.clipboardData.setData("text/plain", text.replace(/\n{3,}/g, "\n\n").trim());
    e.preventDefault();
  });
  // the loading screen: the app's icon and a progress bar (a fraction, or null while it is not known)
  var SPIN = '<span class="app-spin" aria-hidden="true"></span>';
  // ---------------------------------------------------------------- stand-ins while things load
  // grey, gently pulsing shapes where the text will be: paper rows in the lists, a page in the viewer
  function skelLine(w, cls) { return '<span class="skel' + (cls ? " " + cls : "") + '" style="width:' + w + '%"></span>'; }
  function skelRows(n, seed) {
    var out = "", r = seed || 3;
    function rnd(lo, hi) { r = (r * 9301 + 49297) % 233280; return lo + (hi - lo) * r / 233280; }   // the same shapes every time
    for (var i = 0; i < n; i++) {
      out += '<li class="skel-row">' + skelLine(rnd(78, 96), "skel-title") + (rnd(0, 1) > 0.45 ? skelLine(rnd(35, 70), "skel-title") : "") +
        skelLine(rnd(40, 65), "skel-small") + skelLine(rnd(22, 34), "skel-small") +
        skelLine(100) + skelLine(100) + skelLine(rnd(55, 85)) + "</li>";
    }
    return '<ol class="l2m-library skel-list" aria-hidden="true">' + out + "</ol>";
  }
  function skelPaper() {                      // text in general: the same wherever the paper opens
    var p = function (lines, last) { var h = ""; for (var i = 0; i < lines; i++) h += skelLine(i === lines - 1 ? last : 100); return '<p class="skel-par">' + h + "</p>"; };
    return '<div class="skel-paper" aria-hidden="true">' + p(4, 64) + p(6, 80) + skelLine(44, "skel-h2") + p(5, 52) + p(6, 75) + p(4, 40) + "</div>";
  }
  function skelBar(loading) {                 // the paper's bar as the viewer will draw it, until it does (loading: with
                                              // the reading line, lit as far as the paper has come)
    dropSkelBar();
    var I = theme.icons || {}, h = document.createElement("div");
    h.innerHTML = '<header class="l2m-bar glass glass-top show skel-bar" id="l2m-skel-bar" aria-hidden="true"><div class="bar-inner">' +
      '<button type="button" class="bar-btn swap" tabindex="-1"><span class="ico ico-back">' + (I.back || "") + '</span><span class="ico ico-close">' +
      (I.close || "") + '</span></button><button type="button" class="bar-title" tabindex="-1"><span class="bar-title-inner"><span class="skel skel-bar-title"></span>' +
      '</span></button><button type="button" class="bar-btn" tabindex="-1">' + (I.search || "") + "</button>" +
      '<button type="button" class="bar-btn" tabindex="-1">' + (I.settings || "") + "</button>" +
      (loading ? '<span class="bar-progress"><i><b></b></i></span>' : "") + "</div></header>";
    var bar = h.firstChild;
    document.body.insertBefore(bar, main);
    root.style.setProperty("--l2m-bar-h", bar.getBoundingClientRect().height + "px");   // the page starts where it will
  }
  // the stand-in's line over the text's margins, as the viewer places its reading line: measured once the page is laid
  // out as a paper (as the library, the page's margins are others), from its layout (not as a slide moves it)
  function placeSkelLine() {
    var line = document.querySelector("#l2m-skel-bar .bar-progress");
    if (!line) return;
    var cs = getComputedStyle(main), b = line.parentNode.getBoundingClientRect();
    var left = main.offsetLeft + parseFloat(cs.paddingLeft), right = main.offsetLeft + main.offsetWidth - parseFloat(cs.paddingRight);
    line.style.left = (left - b.left).toFixed(1) + "px";
    line.style.right = (b.right - right).toFixed(1) + "px";
  }
  function dropSkelBar() { var b = document.getElementById("l2m-skel-bar"); if (b) b.remove(); }
  function dropBoot() {                        // the page's own stand-ins (in index.html), shown until the app starts
    ["boot-chrome", "boot-paper-bar"].forEach(function (id) { var b = document.getElementById(id); if (b) b.remove(); });
    root.classList.remove("l2m-boot-paper");
  }
  // INSPIRE (the high-energy physics literature database) knows papers from these archives
  function inspire(id, cats) {
    var hep = (cats || []).some(function (c) { return /^(hep-|gr-qc|nucl-|astro-ph|math-ph)/.test(c || ""); });
    return hep ? "https://inspirehep.net/arxiv/" + encodeURIComponent(String(id).replace(/v\d+$/, "")) : null;
  }
  function inspireLink(id, cats) {
    var u = inspire(id, cats);
    return u ? ' &middot; <a class="app-ext" href="' + u + '" target="_blank" rel="noopener">INSPIRE</a>' : "";
  }
  function arxivKey(id) { return String(id).replace(/v\d+$/, "").replace("/", "_"); }
  function keyOf(p) { return p.key || String(p.path || "").replace(/^papers\//, ""); }
  function authorsLine(a) {
    a = a || [];
    return a.length > 4 ? a.slice(0, 3).join(", ") + " et al." : a.join(", ");
  }
  // a paper's authors under its title: every name, on one line cut short by "…" where the row ends while its abstract is
  // shut, wrapped in full once it is open (foldAbstracts: the line sliding to its new height with the abstract)
  function authorsSpan(a) {
    return '<span class="lib-authors" data-all>' + esc((a || []).join(", ")) + "</span>";
  }

  // ---------------------------------------------------------------- where papers come from
  // a file's body, its bytes counted as they come (onBytes(n) for each piece), for the line that fills as a paper loads
  function bodyOf(r, onBytes) {
    if (!onBytes || !r.body || !r.body.getReader) return r.blob();
    var reader = r.body.getReader(), parts = [];
    function next() {
      return reader.read().then(function (x) {
        if (x.done) return new Blob(parts, {type: (r.headers.get("Content-Type") || "").split(";")[0]});
        parts.push(x.value); onBytes(x.value.byteLength);
        return next();
      });
    }
    return next();
  }
  function staticSource() {
    function get(path) {
      return fetch(path, {cache: "no-cache"}).then(function (r) { if (!r.ok) throw new Error(path + ": " + r.status); return r; });
    }
    return {
      kind: "site",
      json: function (p) { return get(p).then(function (r) { return r.json(); }); },
      blob: function (p, onBytes) { return get(p).then(function (r) { return bodyOf(r, onBytes); }); },
      base: function (p) { return p; }
    };
  }
  function githubSource(repo, token) {
    var api = (store("api") || "https://api.github.com") + "/repos/" + repo;   // "api": a stand-in for tests
    function call(path, opts) {
      opts = opts || {};
      opts.headers = Object.assign({"Authorization": "Bearer " + token, "X-GitHub-Api-Version": "2022-11-28",
                                    "Accept": "application/vnd.github+json"}, opts.headers || {});
      // reading: always checked with GitHub, but an unchanged file is not sent again (it answers "not modified", and the
      // copy the browser keeps is used; such answers do not count against GitHub's limit); writing: never kept. (A blob,
      // which never changes, is taken from the browser's copy without asking)
      opts.cache = opts.cache || (opts.method && opts.method !== "GET" ? "no-store" : "no-cache");
      return fetch(api + path, opts).then(function (r) {
        if (!r.ok) {
          var why = r.status === 401 ? "the token was not accepted" : r.status === 404 ? "not found (check the repo name and the token's access)" :
            r.status === 403 ? "not allowed (the token lacks a permission, or GitHub's rate limit)" : "error " + r.status;
          throw new Error(why);
        }
        return r;
      });
    }
    function raw(path) {
      return call("/contents/" + path.split("/").map(encodeURIComponent).join("/"), {headers: {"Accept": "application/vnd.github.raw+json"}});
    }
    // A file is read as its blob (git/blobs/<sha>), which GitHub sends compressed (the contents API never does: a
    // paper's formulas come in a tenth of the bytes); its sha from the listing of its folder (git/trees; a paper's
    // folder at once, its images in it), asked afresh for each read, once for the files asked together. A blob never
    // changes: the browser's copy serves until it is gone. Should any of it fail, the file as before
    var trees = {};
    function shaOf(path) {
      var paper = /^papers\/[^/]+(?=\/)/.exec(path), dir = paper ? paper[0] : path.slice(0, Math.max(0, path.lastIndexOf("/")));
      var t = trees[dir];
      if (!t || Date.now() - t.at > 3000) {
        t = trees[dir] = {at: Date.now(), list: call("/git/trees/" + encodeURI("main" + (dir ? ":" + dir : "")) + (paper ? "?recursive=1" : ""))
          .then(function (r) { return r.json(); }).then(function (j) {
            var m = {};
            (j.tree || []).forEach(function (e) { if (e.type === "blob") m[e.path] = e.sha; });
            return m;
          })};
        t.list.catch(function () { if (trees[dir] === t) delete trees[dir]; });
      }
      return t.list.then(function (m) {
        var sha = m[dir ? path.slice(dir.length + 1) : path];
        if (!sha) throw new Error("not listed");
        return sha;
      });
    }
    function read(path) {
      return shaOf(path).then(function (sha) {
        return call("/git/blobs/" + sha, {headers: {"Accept": "application/vnd.github.raw+json"}, cache: "force-cache"})
          .then(function (r) { r.l2mSha = sha; return r; });           // (which version it is: kept, getJSON)
      }).catch(function () { return raw(path); });
    }
    function b64(s) { return btoa(unescape(encodeURIComponent(s))); }
    return {
      kind: "github", repo: repo,
      json: function (p) { return read(p).then(function (r) { return r.json(); }); },
      blob: function (p, onBytes) { return read(p).then(function (r) { return bodyOf(r, onBytes).then(function (b) { b.l2mSha = r.l2mSha; return b; }); }); },
      run: function (workflow, inputs) {
        return call("/actions/workflows/" + workflow + "/dispatches", {method: "POST",
          headers: {"Content-Type": "application/json"}, body: JSON.stringify({ref: "main", inputs: inputs || {}})});
      },
      // a workflow's newest run ({id, status, conclusion}, or null), and how much of a run is done (0 to 1, by its steps)
      newestRun: function (workflow) {
        return call("/actions/workflows/" + workflow + "/runs?per_page=1").then(function (r) { return r.json(); })
          .then(function (j) { return (j.workflow_runs || [])[0] || null; });
      },
      runDone: function (id) {
        return call("/actions/runs/" + id + "/jobs").then(function (r) { return r.json(); }).then(function (j) {
          var all = 0, done = 0;
          (j.jobs || []).forEach(function (b) { (b.steps || []).forEach(function (x) { all++; if (x.status === "completed") done++; }); });
          return all ? done / all : 0;
        });
      },
      readWithSha: function (path) {
        return call("/contents/" + path).then(function (r) { return r.json(); }).then(function (j) {
          return {data: JSON.parse(decodeURIComponent(escape(atob(j.content.replace(/\s/g, ""))))), sha: j.sha};
        });
      },
      putJSON: function (path, data, sha, message, keepalive) {
        return call("/contents/" + path, {method: "PUT", keepalive: !!keepalive, headers: {"Content-Type": "application/json"},
          body: JSON.stringify({message: message, content: b64(JSON.stringify(data) + "\n"), sha: sha || undefined})})
          .then(function (r) { return r.json(); }).then(function (j) { return j.content && j.content.sha; });
      },
      writeJSON: function (path, data, message) {
        var url = "/contents/" + path;
        return call(url).then(function (r) { return r.json(); }, function () { return {}; }).then(function (old) {
          return call(url, {method: "PUT", headers: {"Content-Type": "application/json"},
            body: JSON.stringify({message: message, content: b64(JSON.stringify(data, null, 1) + "\n"), sha: old.sha})});
        });
      }
    };
  }

  // ---------------------------------------------------------------- offline copies (Cache Storage)
  function cacheKey(path) { return new URL("__offline/" + path, location.href).href; }
  function cacheOpen() { return window.caches ? caches.open(OFFLINE_CACHE) : Promise.reject(new Error("no offline storage here")); }
  function remember(path, blob) {
    return cacheOpen().then(function (c) { return c.put(cacheKey(path), new Response(blob)); }).catch(function () {});
  }
  function fromCache(path) {
    return cacheOpen().then(function (c) { return c.match(cacheKey(path)); }).then(function (r) {
      if (!r) throw new Error("not saved on this device");
      return r;
    });
  }
  // network first, the saved copy when offline; lists are remembered for next time
  var kept = {};                     // the version of each list saved on the device this time (a poll every few seconds
  function getJSON(path, keep) {     // while waiting for GitHub writes the same megabytes again otherwise)
    return src.blob(path).then(function (b) {
      if (keep && !(b.l2mSha && kept[path] === b.l2mSha)) { remember(path, b); kept[path] = b.l2mSha; }
      return b.text().then(JSON.parse);
    }, function (e) {
      return fromCache(path).then(function (r) { return r.json(); }, function () { throw e; });
    });
  }
  function offlineSet() { return store("offline") || {}; }
  function isOffline(key) { return !!offlineSet()[key]; }
  var PAPER_CACHE = "l2m-papers-v1", KEEP_PAPERS = 30;
  var IMAGE_TYPES = {svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp"};
  function paperFile(key, entry, name, onBytes) {      // (onBytes: told the bytes as they come; a saved copy's at once)
    var base = entry.path || "papers/" + key, path = base + "/" + name, ver = entry.converted || "";
    function counted(b) { if (onBytes) onBytes(b.size); return b; }
    if (isOffline(key)) {
      // the copy on this device, unless the paper has been converted again since it was saved: then the new one (and the
      // copy is saved afresh); with no network, the copy as it is
      var saved = offlineSet()[key] || {};
      if (ver && saved.ver !== ver) {
        return src.blob(path, onBytes).then(function (b) { refreshOffline(entry); return b; },
                                    function () { return fromCache(path).then(function (r) { return r.blob(); }); });
      }
      return fromCache(path).then(function (r) { return r.blob(); }).then(counted, function () { return src.blob(path, onBytes); });
    }
    if (!window.caches || !ver || src.kind === "site") return src.blob(path, onBytes);
    var ck = new URL("__papers/" + path + "?v=" + encodeURIComponent(ver), location.href).href;
    return caches.open(PAPER_CACHE).then(function (c) {
      return c.match(ck).then(function (hit) {
        if (hit) return hit.blob().then(counted);
        return src.blob(path, onBytes).then(function (b) {
          c.put(ck, new Response(b)).then(function () { notePaper(c, key, base, ver); }, function () {});
          return b;
        });
      });
    }, function () { return src.blob(path, onBytes); });
  }
  // the papers kept: the last ones opened; an older conversion of a paper goes when a newer one comes
  function notePaper(c, key, base, ver) {
    var kept = store("kept") || {}, was = kept[key];
    kept[key] = {t: Date.now(), base: base, ver: ver};
    var drop = [];
    if (was && was.ver !== ver) drop.push({base: was.base, ver: was.ver});
    var keys = Object.keys(kept).sort(function (a, b) { return kept[b].t - kept[a].t; });
    keys.slice(KEEP_PAPERS).forEach(function (k) { drop.push({base: kept[k].base}); delete kept[k]; });
    store("kept", kept);
    if (!drop.length) return;
    c.keys().then(function (reqs) {
      reqs.forEach(function (r) {
        var u = decodeURIComponent(r.url);
        drop.forEach(function (d) {
          if (u.indexOf("/__papers/" + d.base + "/") >= 0 && (!d.ver || u.indexOf("?v=" + d.ver) >= 0)) c.delete(r);
        });
      });
    });
  }
  // a saved paper converted again: its new version is saved over the old copy (never left without one), as soon as
  // the library knows of it; meanwhile its download button in the list turns (as while it was first saved)
  var updating = {};
  function staleOffline(x, off) { var o = (off || offlineSet())[keyOf(x)]; return !!(o && x.converted && o.ver !== x.converted); }
  function paintOffline(key) {
    var I = theme.icons || {};
    Array.prototype.forEach.call(document.querySelectorAll('[data-offline="' + key + '"]'), function (b) {
      var busy = !!updating[key], on = isOffline(key);
      b.classList.toggle("app-busy-btn", busy);
      b.disabled = busy;
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.setAttribute("aria-label", busy ? "Saving the new version on this device" : on ? "Saved on this device; tap to remove the copy" : "Keep offline");
      b.innerHTML = busy ? SPIN : on ? I.offlineDone || "&#10003;" : I.offline || "&darr;";
    });
  }
  var noRoom = {};                                  // papers whose new version could not be written this session: {key: version}
  function refreshOffline(entry, soon) {
    var key = keyOf(entry);
    if (updating[key] || !staleOffline(entry) || noRoom[key] === entry.converted) return;
    updating[key] = true;
    paintOffline(key);
    setTimeout(function () {                       // (opened: after the paper has come in)
      keepOffline(entry, true).then(function () { delete updating[key]; paintOffline(key); }, function (e) {
        delete updating[key];
        paintOffline(key);
        if (!e.full && !e.write) return;           // (no network: tried again with the next look at the library)
        noRoom[key] = entry.converted;
        toast((e.full ? "No room for the new version of <em>" : "Couldn’t save the new version of <em>") + esc(entry.title) + "</em>; " +
              (isOffline(key) ? "the earlier one stays." : "its offline copy was removed."), 7000);
        if (isPage(current)) renderLibrary();
      });
    }, soon ? 0 : 1500);
  }
  function noSpace(e) {                             // the error of a write that found no room
    var x = new Error("out of storage space");
    x.full = !e || e.name === "QuotaExceededError" || /quota|space|storage/i.test(e.message || "");
    if (!x.full) x.message = "the device refused it (" + (e.message || e.name || e) + ")";
    return x;
  }
  function roomFor(bytes) {                         // room for BYTES more on the device (as far as the browser can tell)
    if (!navigator.storage || !navigator.storage.estimate) return Promise.resolve();
    return navigator.storage.estimate().then(function (s) {
      if (s && s.quota && s.usage != null && s.quota - s.usage < bytes * 1.2 + 1e6) throw noSpace();
    }, function () {});
  }
  function dropCopy(base, but) {                    // the saved files of a paper (but those named in BUT)
    return cacheOpen().then(function (c) {
      return c.keys().then(function (ks) {
        return Promise.all(ks.filter(function (k) { return k.url.indexOf(cacheKey(base + "/")) === 0 && !(but && but[k.url]); })
                             .map(function (k) { return c.delete(k); }));
      });
    });
  }
  function drawnFits(paperText, drawnText) {       // math.json drawn from exactly this paper's formulas (as the viewer asks)
    try {
      var m = JSON.parse(paperText).math || {items: []}, c = drawnText ? JSON.parse(drawnText) : null;
      return !m.items.length || !!(c && c.format === "l2m-math" && m.key && c.key === m.key && c.svg && c.svg.length === m.items.length);
    } catch (e) { return false; }
  }
  function keepOffline(entry, on) {
    var key = keyOf(entry), base = entry.path || "papers/" + key, set = offlineSet();
    if (!on) return dropCopy(base).then(function () { delete set[key]; store("offline", set); });
    // everything downloaded first, then written: a dropped connection leaves nothing half saved (and a saved copy being
    // brought up to date stays whole); the room is checked before writing, and should a write fail anyway (the device
    // full), no copy is left that looks saved (half of it would be the new version)
    var files = {};
    function grab(name, optional) {
      return src.blob(base + "/" + name).then(function (b) { files[name] = b; }, function (e) { if (!optional) throw e; });
    }
    var paper;
    return grab("paper.json").then(function () { return files["paper.json"].text(); }).then(function (t) {
      var names = {};
      paper = t;
      t.replace(/src=\\?"images\/([^"\\]+)\\?"/g, function (m, n) { names[n] = 1; });
      return Promise.all([grab("math.json", true)].concat(Object.keys(names).map(function (n) { return grab("images/" + n); })));
    }).then(function () {
      return files["math.json"] ? files["math.json"].text() : "";
    }).then(function (drawn) {
      // formulas not drawn beforehand (no math.json, or one of other formulas): what draws them is fetched now too,
      // for the service worker to keep, so the paper reads offline with its formulas
      if (drawnFits(paper, drawn) || !theme.mathjaxApp) return;
      return fetch(theme.mathjaxApp).then(function (r) {
        if (!r.ok) throw new Error("its formulas couldn’t be fetched");
        return r.blob();
      });
    }).then(function () {
      var bytes = 0, names = Object.keys(files), keys = {}, had = (offlineSet()[key] || {}).bytes || 0;
      names.forEach(function (n) { bytes += files[n].size; keys[cacheKey(base + "/" + n)] = 1; });
      return roomFor(Math.max(0, bytes - had)).then(function () {        // (a copy brought up to date: written over)
        return cacheOpen().then(function (c) {
          return Promise.all(names.map(function (n) { return c.put(cacheKey(base + "/" + n), new Response(files[n])); }));
        }).then(function () {
          set = offlineSet();
          set[key] = {bytes: bytes, saved: new Date().toISOString(), ver: entry.converted || ""};
          store("offline", set);
          if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
          return dropCopy(base, keys).catch(function () {});        // (files of the earlier version no longer used)
        }, function (e) {
          return dropCopy(base).catch(function () {}).then(function () {
            set = offlineSet(); delete set[key]; store("offline", set);
            var x = noSpace(e);
            x.write = true;
            throw x;
          });
        });
      });
    });
  }

  // ---------------------------------------------------------------- where each paper was left, on all devices
  // A place is kept as "this far into this block": the paragraph, heading or figure at the top of the screen
  // (its number in the paper), and how far into it. The same place on any width and font.
  // Kept on the device, and in reading.json in the library repo for the other devices.
  var reading = store("reading") || {}, readingSha = null, readingDirty = false, readingTimer = null;
  // pinned papers stay at the top of the library: {key: {on, at}}, the latest change winning across devices
  var pins = store("pins") || {};
  function isPinned(k) { return !!(pins[k] && pins[k].on); }
  function togglePin(k) {
    pins[k] = {on: !isPinned(k), at: Date.now()};
    store("pins", pins);
    readingDirty = true;
    clearTimeout(readingTimer);
    readingTimer = setTimeout(pushReading, 1500);
    if (isPage(current)) renderLibrary();
  }
  // what reading.json keeps for the devices (pins, archived papers, folders and their papers, mark counts, reading
  // places) is merged by one rule: for each key, the latest change wins ("at")
  function latest(mine, theirs) {
    Object.keys(theirs || {}).forEach(function (k) { if (!mine[k] || (theirs[k].at || 0) > (mine[k].at || 0)) mine[k] = theirs[k]; });
    return mine;
  }
  function mergePins(remote) { store("pins", latest(pins, remote)); }
  // archived papers: out of All (and Unfiled), still in their folder, and together under Archive; kept as the pins are
  var archived = store("archived") || {};
  function isArchived(k) { return !!(archived[k] && archived[k].on); }
  function toggleArchive(k, quiet) {
    archived[k] = {on: !isArchived(k), at: Date.now()};
    store("archived", archived);
    readingDirty = true;
    clearTimeout(readingTimer);
    readingTimer = setTimeout(pushReading, 1500);
    if (isPage(current)) renderLibrary();
    if (!quiet) toastAct(isArchived(k) ? "Archived." : "Back from the archive.", "Undo", function () { toggleArchive(k, true); }, 6000);
  }
  function mergeArchived(remote) { store("archived", latest(archived, remote)); }
  // Folders: the reader's own, each paper in at most one (kept as a list, so tags could come later). Kept with the
  // reading places and pins (reading.json), synced the same way: per folder and per paper, the latest change wins; a
  // folder deleted stays as a mark ("gone"), so the deletion reaches the other devices. Its papers are then unfiled.
  var folders = store("folders") || {}, placed = store("placed") || {};
  // how many marks (and notes) each paper has, for the library's rows: kept beside the reading places, so another
  // device knows them before it opens the paper ({key: {n, w (with a note), at}}; the latest wins)
  var markCounts = store("markCounts") || {};
  function mergeMarkCounts(remote) { store("markCounts", latest(markCounts, remote)); }
  // their order: the reader's (dragged), a position each; folders from before it (none) by name, ahead
  function folderList() {
    return Object.keys(folders).filter(function (id) { return !folders[id].gone; })
      .map(function (id) { return {id: id, name: folders[id].name, pos: folders[id].pos}; })
      .sort(function (a, b) {
        var pa = typeof a.pos === "number", pb = typeof b.pos === "number";
        if (pa !== pb) return pa ? 1 : -1;
        return pa ? a.pos - b.pos : a.name.localeCompare(b.name, undefined, {sensitivity: "base"});
      });
  }
  function givePositions() {                // every folder a position, as it stands (once, before the first move)
    var l = folderList();
    if (!l.some(function (f) { return typeof f.pos !== "number"; })) return;
    l.forEach(function (f, i) { folders[f.id] = Object.assign({}, folders[f.id], {pos: i + 1, at: Date.now()}); });
  }
  // a folder moved to INDEX among the others: a position between its new neighbours' (only its own changes, so
  // moves on two devices never scramble the order)
  function moveFolder(id, index) {
    givePositions();
    var l = folderList().filter(function (f) { return f.id !== id; }), a = l[index - 1], b = l[index];
    var pos = a && b ? (a.pos + b.pos) / 2 : a ? a.pos + 1 : b ? b.pos - 1 : 1;
    folders[id] = Object.assign({}, folders[id], {pos: pos, at: Date.now()});
    orgChanged();
  }
  function folderOf(k) {
    var f = placed[k] && placed[k].folders && placed[k].folders[0];
    return f && folders[f] && !folders[f].gone ? f : null;
  }
  // the folder shown in the library: its address says (?f=<folder>, ?f=none for Unfiled); not remembered, not synced.
  // From All a folder is a step (back returns to All before anything else); from one folder to another, the same step.
  function urlFolder() { return new URLSearchParams(location.search).get("f") || "all"; }
  // (opened on the library's plain address: the folder it was last on, on this device)
  var libView = location.search ? urlFolder() : store("libView") || "all", libChipsView = null;       // (the chip shown chosen, for the fade to the next)
  function showFolder(id) {
    if (id === libView) return;
    var st = history.state || {};
    try {
      if (id === "all") {
        if (st.l2mFolderStep) { libView = "all"; history.back(); }        // (back to the All it came from)
        else history.replaceState({l2mPaper: "app:library"}, "", location.pathname);
      } else {
        var next = {l2mPaper: "app:library", l2mFolderStep: true};
        if (libView === "all" && !st.l2mFolderStep) history.pushState(next, "", "?f=" + encodeURIComponent(id));
        else history.replaceState(next, "", "?f=" + encodeURIComponent(id));
      }
    } catch (e) {}
    libView = id;
    renderLibrary();
  }
  function orgChanged() {
    store("folders", folders);
    store("placed", placed);
    readingDirty = true;
    clearTimeout(readingTimer);
    readingTimer = setTimeout(pushReading, 1500);
    if (isPage(current)) { renderLibrary(); renderNew(); }
  }
  function placeIn(k, id) { placed[k] = {folders: id ? [id] : [], at: Date.now()}; orgChanged(); }
  function makeFolder(name) {
    var id = "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    givePositions();
    var l = folderList();
    folders[id] = {name: name, at: Date.now(), pos: l.length ? l[l.length - 1].pos + 1 : 1};    // (at the end)
    return id;
  }
  function renameFolder(id, name) { folders[id] = Object.assign({}, folders[id], {name: name, at: Date.now()}); orgChanged(); }
  function dropFolder(id) {
    folders[id] = Object.assign({}, folders[id], {at: Date.now(), gone: true});
    orgChanged();
    if (libView === id) showFolder("all");
  }
  function mergeOrg(rf, rp) { store("folders", latest(folders, rf)); store("placed", latest(placed, rp)); }
  function listState() { return JSON.stringify(store("opened") || {}) + JSON.stringify(pins) + JSON.stringify(archived) + JSON.stringify(folders) + JSON.stringify(placed) + JSON.stringify(markCounts); }
  function barBottom() { var b = document.getElementById("l2m-bar"); return b ? b.getBoundingClientRect().bottom : 0; }
  // the paper's blocks (paragraphs, list items, headings, figures, tables) in the order of its text: the same on
  // every device and at any moment, whatever is laid out yet
  var NOT_TEXT = ".l2m-chrome, .l2m-bar, .l2m-panel, .skel-paper";
  function anchors() {
    var all = main.querySelectorAll("p, li, h1, h2, h3, h4, h5, figure, table");
    if (!main.querySelector(NOT_TEXT)) return Array.prototype.slice.call(all);   // (as usual, nothing to leave out: no test a block)
    return Array.prototype.filter.call(all, function (e) { return !e.closest(NOT_TEXT); });
  }
  function shown(e) { return e.getClientRects().length > 0; }
  function span(list, k) {                  // from a block's top to the next shown one's (or its own bottom)
    var r = list[k].getBoundingClientRect(), n = r.bottom;
    for (var i = k + 1; i < list.length; i++) if (shown(list[i])) { n = list[i].getBoundingClientRect().top; break; }
    return Math.max(n, r.top + 1) - r.top;
  }
  function capturePlace() {
    var p = spot();
    p.progress = window.L2M_progress ? Math.round(L2M_progress() * 1000) / 1000 : 0;   // how far through, for Library
    return p;
  }
  function spot() {                         // the block at the top of the screen, and how far into it
    var top = barBottom() + 4, list = anchors(), k = -1;
    if (window.pageYOffset < 40 || !list.length) return {n: -1, frac: 0};
    // the blocks are in page order, each no higher than the one before: halved down to the last one at or above the
    // line (a few steps), not every block above the reader asked where it is (thousands, deep into a long paper)
    var lo = 0, hi = list.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1, j = mid;
      while (j < hi && !shown(list[j])) j++;
      if (j === hi) { hi = mid; continue; }
      if (list[j].getBoundingClientRect().top <= top) { k = j; lo = j + 1; } else hi = mid;
    }
    if (k < 0) return {n: -1, frac: 0};
    var a = list[k].getBoundingClientRect().top, h = span(list, k);
    return {n: k, frac: h > 0 ? Math.max(0, Math.min(1, (top - a) / h)) : 0};
  }
  function restorePlace(p) {
    var list = anchors();
    if (!p || !(p.n >= 0) || p.of || !list[p.n]) {           // (a place kept by the earlier count, "of", is not this one)
      if (view && view.land) view.land(function () { return null; });   // (nowhere to land: the bar's title now)
      return;
    }
    function want() { return window.pageYOffset + list[p.n].getBoundingClientRect().top + span(list, p.n) * (p.frac || 0) - barBottom() - 4; }
    window.scrollTo(0, want());
    // held there while the page around it is laid out (its blocks' heights were estimates till then: nav.js)
    if (view && view.land) view.land(function () { return list[p.n].isConnected ? want() : null; });
  }
  // A place is written to the library (a commit there) only when it moved, and only when the paper is left, the app
  // is put away, or every ten minutes while reading: a device that hides and shows the app over and over, or a
  // reader who scrolls on, never floods the library with commits (which also held up the papers sent to it)
  function savePlace(key, leaving) {
    if (!key || isPage(key) || !view) return;
    var p = capturePlace(), was = reading[key];
    if (!was || was.n !== p.n || Math.abs((was.frac || 0) - p.frac) > 0.02 || Math.abs((was.progress || 0) - (p.progress || 0)) > 0.01 || was.of) {
      p.at = Date.now();
      reading[key] = p;
      store("reading", reading);
      readingDirty = true;
    }
    if (leaving) { clearTimeout(readingTimer); pushReading(true); }
  }
  setInterval(function () {                     // while reading: the place written every ten minutes (if it moved)
    if (document.visibilityState === "visible" && current && !isPage(current)) savePlace(current, true);
  }, 600000);
  function mergeReading(remote) {
    store("reading", latest(reading, remote));
    var opened = store("opened") || {};                 // the library's reading order follows too
    Object.keys(reading).forEach(function (k) { opened[k] = Math.max(opened[k] || 0, reading[k].at || 0); });
    store("opened", opened);
  }
  function pullReading(asked) {               // (asked: already on its way)
    if (!src || !src.readWithSha) return Promise.resolve();
    return (asked || src.readWithSha("reading.json")).then(function (r) { readingSha = r.sha; readingRest = r.data || {}; mergeReading((r.data || {}).papers); mergePins((r.data || {}).pins); mergeArchived((r.data || {}).archived); mergeOrg((r.data || {}).folders, (r.data || {}).placed); mergeMarkCounts((r.data || {}).marks); },
                                                function () {});
  }
  var readingSent = "";                        // what was last written: the same again is not written
  // what the file held as last read: written back with ours, so that what a newer version of the app keeps there
  // (unknown to this one) is never lost when this one writes
  var readingRest = {};
  function pushReading(keepalive) {
    if (!readingDirty || !src || !src.putJSON) return;
    readingDirty = false;
    var data = Object.assign({}, readingRest, {papers: reading, pins: pins, archived: archived, folders: folders, placed: placed, marks: markCounts}), text = JSON.stringify(data);
    if (text === readingSent) return;
    readingSent = text;
    src.putJSON("reading.json", data, readingSha, "Reading places", keepalive).then(function (sha) {
      readingSha = sha || readingSha;
    }, function () {
      // someone else (another device) wrote it meanwhile: take theirs in, then write ours again
      readingDirty = true;
      readingSent = "";
      setTimeout(function () {                    // (after a while: never a quick loop of attempts)
        if (document.visibilityState !== "hidden") pullReading().then(function () { pushReading(false); });
      }, 20000);
    });
  }
  // ---------------------------------------------------------------- a paper's marks (marks.js draws them)
  // Kept on this device first (at once, and offline: localStorage "l2m-marks:<key>"), and in the library as
  // notes/<key>.json, merged mark by mark: each has its own id and the time it last changed, and a removed one stays
  // as a mark of its removal, so two devices never lose each other's. Written a few seconds after a change, and when
  // the paper is left or the app put away; a change not written yet (offline, or the app closed first) is written the
  // next time the app starts.
  function marksFor(key, entry) {
    var LS = "l2m-marks:" + key, path = "notes/" + key + ".json";
    var st = (function () { try { return JSON.parse(localStorage.getItem(LS) || "null"); } catch (e) { return null; } })() || {};
    var marks = st.marks || {}, sha = st.sha || null, dirty = !!st.dirty, timer = null, sending = false, again = false;
    function keep() {                             // (nothing kept for a paper without marks)
      try {
        if (!dirty && !Object.keys(marks).length) localStorage.removeItem(LS);
        else localStorage.setItem(LS, JSON.stringify({marks: marks, sha: sha, dirty: dirty}));
      } catch (e) {}
    }
    function merge(remote) {                      // theirs taken in where newer; whether anything here changed
      var changed = false;
      Object.keys(remote || {}).forEach(function (id) {
        var r = remote[id], l = marks[id];
        if (r && r.id === id && (!l || (r.at || 0) > (l.at || 0))) { marks[id] = r; changed = true; }
      });
      return changed;
    }
    function recount() {
      var n = 0, w = 0, was = markCounts[key] || {};
      Object.keys(marks).forEach(function (id) { var m = marks[id]; if (m && !m.gone && m.quote) { n++; if (m.note) w++; } });
      if ((was.n || 0) === n && (was.w || 0) === w) return;
      markCounts[key] = {n: n, w: w, at: Date.now()};
      store("markCounts", markCounts);
      readingDirty = true;
    }
    function ahead(remote) {                      // ours has what theirs has not
      return Object.keys(marks).some(function (id) { var r = (remote || {})[id]; return !r || (marks[id].at || 0) > (r.at || 0); });
    }
    function pull() {
      if (!src || !src.readWithSha) return Promise.resolve(false);
      return src.readWithSha(path).catch(function (e) {
        if (/not found/.test(e.message)) return {data: null, sha: null};    // (no marks on this paper yet)
        throw e;
      }).then(function (r) {
        var remote = (r.data && r.data.marks) || {}, changed = merge(remote);
        sha = r.sha;
        dirty = ahead(remote);                    // (what is left to write: only what theirs has not)
        if (dirty) soon(0);
        keep();
        recount();
        return changed;
      }, function () { return false; });
    }
    function send(keepalive) {
      if (!dirty || !src || !src.putJSON) return;
      if (sending) { again = true; return; }
      sending = true;
      dirty = false;
      keep();
      src.putJSON(path, {paper: key, marks: marks}, sha, "Notes on " + key, keepalive).then(function (s2) {
        sha = s2 || sha;
        keep();
      }, function () {
        // another device wrote meanwhile (or no network): theirs taken in, then ours written again, after a while
        dirty = true;
        keep();
        setTimeout(function () { if (document.visibilityState !== "hidden") pull(); }, 15000);
      }).then(function () { sending = false; if (again) { again = false; send(); } });
    }
    function soon(ms) { clearTimeout(timer); timer = setTimeout(function () { send(false); }, ms == null ? 4000 : ms); }
    return {
      version: (entry && entry.converted) || "",
      all: function () { return marks; },
      put: function (m) { m.at = Date.now(); marks[m.id] = m; dirty = true; keep(); soon(); recount(); },
      place: function (m) { marks[m.id] = m; keep(); },       // found anew in another conversion: nothing to write
      pull: pull,
      flush: function (keepalive) { clearTimeout(timer); send(keepalive); },
      link: function (id) { return location.origin + location.pathname + "?p=" + encodeURIComponent(key) + "#mark-" + encodeURIComponent(id); },
      toast: toast, toastAct: toastAct, toastAway: toastAway
    };
  }
  function sendPendingMarks() {                   // marks changed while the app could not write them (not the open paper's)
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!/^l2m-marks:/.test(k) || k === "l2m-marks:" + current) continue;
        var v = JSON.parse(localStorage.getItem(k) || "null");
        if (v && v.dirty) marksFor(k.slice(10), null).pull();
      }
    } catch (e) {}
  }
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "hidden") savePlace(current, true);
    else if (src) refreshNow();                  // back in the app: the lists (and reading places) afresh
  });
  window.addEventListener("pagehide", function () { savePlace(current, true); });

  // ---------------------------------------------------------------- conversions started here
  function pending() { return store("pending") || {}; }
  function convert(ids, opts) {                 // opts.choose: offer the folder in the message (one paper, from Explore); quiet: no message
    ids = ids.map(function (i) { return i.trim().replace(/^(https?:\/\/)?(www\.)?arxiv\.org\/(abs|pdf|html)\//, "").replace(/\.pdf$/, ""); })
      .filter(function (i) { return /^(\d{4}\.\d{4,5}|[a-z-]+(\.[A-Z]{2})?\/\d{7})(v\d+)?$/.test(i); });
    if (!ids.length) { toast("That is not an arXiv id or link."); return Promise.resolve(); }
    if (!src.run) { toast("Converting needs the GitHub library (Settings)."); return Promise.resolve(); }
    // the papers still waiting go along: GitHub keeps one run waiting behind the running one, and drops the others
    var p0 = pending(), have = {};
    ((lib && lib.papers) || []).forEach(function (x) { have[keyOf(x)] = x; });
    ids.forEach(function (i) { have[arxivKey(i)] = null; });
    Object.keys(p0).forEach(function (k) {
      var x = have[k];
      if (x === null || (x && x.converted && Date.parse(x.converted) >= p0[k].since - 60000)) return;
      if (p0[k].id) ids.push(p0[k].id);
    });
    return src.run("convert.yml", {ids: ids.join(" ")}).then(function () {
      var p = pending();
      ids.forEach(function (i) { if (!p[arxivKey(i)]) p[arxivKey(i)] = {id: i, since: Date.now()}; });
      store("pending", p);
      var one = ids.length === 1 && opts && opts.choose ? arxivKey(ids[0]) : null;
      if (opts && opts.quiet) {}                // (the deck says it itself: D6)
      else if (one && !folderOf(one)) toastAct("Adding it to your library; it takes a few minutes.", "Choose folder", function () { paperSheet(one); });
      else toast("Converting " + esc(ids.join(", ")) + ". It takes a few minutes; it will appear in your library.", 6000);
      watch();
      refresh();
    }, function (e) { toast("Could not start the conversion: " + esc(e.message), 7000); });
  }
  function removing() { return store("removing") || {}; }
  function removePaper(key, button) {
    button.disabled = true;
    button.innerHTML = SPIN + "Removing";
    var entry = ((lib && lib.papers) || []).filter(function (x) { return keyOf(x) === key; })[0];
    src.run("remove.yml", {keys: key}).then(function () {
      var r = removing();
      r[key] = Date.now();
      store("removing", r);
      if (folderOf(key)) placeIn(key, null);
      if (entry && isOffline(key)) keepOffline(entry, false);
      toast("Removed <em>" + esc(entry ? entry.title : key) + "</em>.");
      watch();
      refresh();
    }, function (e) {
      button.disabled = false;
      button.textContent = "Remove";
      toast("Could not remove it: " + esc(e.message), 7000);
    });
  }
  var watching = null;
  function watch() {
    if (watching || !(Object.keys(pending()).length || Object.keys(removing()).length)) return;
    watching = setInterval(function () {
      getJSON("library.json", true).then(function (l) {
        lib = l;
        var p = pending(), changed = false;
        Object.keys(p).forEach(function (k) {
          var e = (l.papers || []).filter(function (x) { return keyOf(x) === k; })[0];
          if (e && e.converted && Date.parse(e.converted) >= p[k].since - 60000) {
            delete p[k];
            changed = true;
            if (e.status === "ok") toast('Ready: <a href="?p=' + encodeURIComponent(k) + '" data-p="' + esc(k) + '">' + esc(e.title) + "</a>", 8000);
            else tellFailures();                     // with the converter's reason
          } else if (Date.now() - p[k].since > 30 * 60000) {
            delete p[k];
            changed = true;
            toast("Converting " + esc(p[k] ? p[k].id : k) + " is taking long; see the repo's Actions tab.", 8000);
          }
        });
        store("pending", p);
        var r = removing();
        Object.keys(r).forEach(function (k) {         // gone from the library, or given up on after half an hour
          if (!(l.papers || []).some(function (x) { return keyOf(x) === k; }) || Date.now() - r[k] > 30 * 60000) delete r[k];
        });
        store("removing", r);
        if (changed && isPage(current)) refresh();
        if (!Object.keys(p).length && !Object.keys(r).length) { clearInterval(watching); watching = null; }
      }).catch(function () {});
    }, 8000);                               // (only while a conversion or a removal is pending)
  }

  // ---------------------------------------------------------------- the app's own pages
  // Not papers: a bar of their own (Library / New, search, add, settings) built from the viewer's parts,
  // a panel with the app's settings (reading settings are in the papers), and the two lists side by side.
  var shell = null, panelOpen = false;
  function buildShell() {
    if (shell) return shell;
    var I = theme.icons || {};
    var holder = document.createElement("div");
    holder.className = "l2m-chrome app-chrome";
    holder.innerHTML =
      '<header class="l2m-bar glass glass-top show app-bar" id="app-bar"><div class="bar-inner">' +
      '<span class="app-lead"><svg class="app-logo" viewBox="119 117 290 290" width="28" height="28" aria-hidden="true"><path d="M 331.1 173.7 A 76 56 0 1 0 250.8 255.1 L 248.7 253.0 A 88 64 0 1 0 337.0 351.8" fill="none" stroke="currentColor" stroke-width="38" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
      '<button type="button" class="bar-btn app-close" id="app-close" aria-label="Close the settings" tabindex="-1">' + (I.close || "&times;") + "</button></span>" +
      '<span class="app-tabswap"><span class="swap-ind" aria-hidden="true"></span><div class="seg app-tabs" role="tablist" aria-label="Sections"><span class="sel-ind" aria-hidden="true"></span>' +
      '<button type="button" class="seg-btn" role="tab" data-go="library" aria-checked="false"><span>Library</span></button>' +
      '<button type="button" class="seg-btn" role="tab" data-go="new" aria-checked="false"><span>Explore</span></button></div>' +
      '<div class="seg app-tabs set-tabs" id="set-tabs" role="tablist" aria-label="Settings" aria-hidden="true"><span class="sel-ind" aria-hidden="true"></span>' +
      '<button type="button" class="seg-btn" role="tab" data-set-tab="view" aria-checked="true" tabindex="-1"><span>View</span></button>' +
      '<button type="button" class="seg-btn" role="tab" data-set-tab="system" aria-checked="false" tabindex="-1"><span>System</span></button>' +
      // the daily picks' taste (only with a library that can be written: openPanel)
      '<button type="button" class="seg-btn" role="tab" data-set-tab="taste" data-settings-tab="taste" aria-checked="false" tabindex="-1" hidden><span>Taste</span></button></div></span>' +
      '<span class="app-spacer"></span>' +
      '<div class="app-searchbar"><span class="find-box"><input class="app-field" id="lib-q" type="search" placeholder="Search your library" aria-label="Search your library" ' +
      'autocomplete="off" autocapitalize="off" spellcheck="false"></span></div>' +
      // Explore's refresh (wide screens: no pull to refresh with a mouse), fading with the tab as search does
      '<button type="button" class="bar-btn app-away app-refresh" id="app-refresh" aria-label="Check arXiv for new papers" tabindex="-1"><span>' +
        (I.refresh || "&#8635;") + "</span></button>" +
      // search (Library) and opening every abstract (Explore) share a place, each shown on its own tab
      '<span class="app-slot"><button type="button" class="bar-btn" id="app-search" aria-label="Search your library">' + (I.search || "?") + "</button>" +
      '<button type="button" class="bar-btn app-away" id="app-fold" aria-label="Expand all abstracts" tabindex="-1">' + (I.unfoldAll || "+") + "</button></span>" +
      '<button type="button" class="bar-btn" id="app-plus" aria-label="Add a paper" aria-expanded="false" aria-controls="app-addp">' + (I.add || "+") + "</button>" +
      '<button type="button" class="bar-btn" id="app-gear" aria-label="Settings" aria-expanded="false" aria-controls="app-settings">' +
      (I.gear || I.settings || "") + '</button></div><div class="app-bar-day" aria-hidden="true"></div></header>' +
      '<div class="l2m-menu l2m-settings app-settings glass glass-top" id="app-settings" role="dialog" aria-label="Settings" aria-hidden="true">' +
      '<div class="menu-inner"></div></div>' +
      '<div class="l2m-menu l2m-settings app-settings glass glass-top" id="app-addp" role="dialog" aria-label="Add a paper" aria-hidden="true">' +
      '<div class="menu-inner"></div></div>';
    dropBoot();
    main.parentNode.insertBefore(holder, main);
    root.classList.add("l2m-bar-always");
    shell = holder;
    setBarH();
    var ind0 = holder.querySelector(".app-tabs .sel-ind");
    ind0.classList.add("no-anim");
    setTimeout(function () { ind0.classList.remove("no-anim"); }, 60);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { if (shell) slide(shell.querySelector(".app-tabs")); });
    holder.querySelector("#app-gear").addEventListener("click", function (e) { e.stopPropagation(); panelOpen === "settings" ? closePanel() : openPanel("settings"); });
    holder.querySelector("#app-plus").addEventListener("click", function (e) { e.stopPropagation(); panelOpen === "add" ? closePanel() : openPanel("add"); });
    holder.querySelector("#app-search").addEventListener("click", function () { searching(true); });
    holder.querySelector("#app-fold").addEventListener("click", function () { foldAll(); });
    holder.querySelector("#app-refresh").addEventListener("click", function () { checkFeed(); });
    holder.querySelector("#app-close").addEventListener("click", function (e) {      // the settings' cross, or the search's
      e.stopPropagation();
      if (shell.querySelector("#app-bar").classList.contains("searching")) searching(false); else closePanel();
    });
    // the app's icon: to the top of the library, and the lists fetched afresh
    var logo = holder.querySelector(".app-logo");
    logo.setAttribute("role", "button"); logo.setAttribute("tabindex", "0"); logo.setAttribute("aria-label", "Library, from the top");
    logo.addEventListener("click", home);
    logo.addEventListener("pointerdown", function () { logo.classList.remove("tapped"); logo.classList.add("pressed"); });
    ["pointerup", "pointercancel", "pointerleave"].forEach(function (ev) {
      logo.addEventListener(ev, function () {
        if (!logo.classList.contains("pressed")) return;
        logo.classList.remove("pressed");
        void logo.getBoundingClientRect(); logo.classList.add("tapped");
      });
    });
    logo.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); home(); } });
    holder.querySelector("#lib-q").addEventListener("input", filterLibrary);
    return holder;
  }
  // the bar's own height, without a pinned date it may have taken in (lists and panels start below it)
  function setBarH() {
    var bar = shell && shell.querySelector("#app-bar"), row = bar && bar.querySelector(".app-bar-day");
    if (!bar) return;
    root.style.setProperty("--l2m-bar-h", (bar.getBoundingClientRect().height - (row ? row.getBoundingClientRect().height : 0)) + "px");
  }
  function dropShell() {
    closePanel();
    if (shell) { shell.remove(); shell = null; }
    root.classList.remove("l2m-bar-always", "l2m-app-lists");
  }
  // the bar's one underline: under the chosen tab of whichever set shows (Library / Explore, or System / View); it
  // stays through the flip between the sets, only sliding and stretching to its new tab
  function placeSwapInd(instant) {
    if (!shell) return;
    var sw = shell.querySelector(".app-tabswap"), ind = shell.querySelector(".swap-ind");
    if (!ind || !sw) return;
    if (ind.parentNode === sw) sw.parentNode.appendChild(ind);     // outside the tabs' soft edges (never faded)
    var set = shell.querySelector("#app-bar").classList.contains("set-mode") ? sw.querySelector("#set-tabs") : sw.querySelector(".app-tabs:not(.set-tabs)");
    var on = set.querySelector('[aria-checked="true"]');
    if (!on) return;
    if (instant) ind.classList.add("no-anim");
    ind.style.width = on.offsetWidth + "px";
    ind.style.transform = "translateX(" + (sw.offsetLeft + set.offsetLeft + on.offsetLeft) + "px)";
    if (instant) { void ind.offsetWidth; ind.classList.remove("no-anim"); }
  }
  function slide(group, instant) {         // the highlight of a segmented control or option list (instant: put, not slid)
    var ind = group.querySelector(".sel-ind"), on = group.querySelector('[aria-checked="true"]');
    if (!ind || !on) return;
    if (instant) ind.classList.add("no-anim");
    ind.style.width = on.offsetWidth + "px";
    if (group.classList.contains("app-tabs")) {      // the bar's tabs: a line under the current one
      ind.style.transform = "translateX(" + on.offsetLeft + "px)";
      if (group.closest(".app-tabswap")) placeSwapInd(!placeSwapInd.done), placeSwapInd.done = true;
      return;
    }
    ind.style.height = on.offsetHeight + "px";
    ind.style.transform = "translate(" + on.offsetLeft + "px," + on.offsetTop + "px)";
    if (instant) { void ind.offsetWidth; ind.classList.remove("no-anim"); }
  }
  // search: the field takes the whole bar; it filters the library as you type
  function filterLibrary() {
    var q = shell ? shell.querySelector("#lib-q").value.trim().toLowerCase() : "";
    Array.prototype.forEach.call(document.querySelectorAll(".lib-rows li"), function (li) {
      li.hidden = !!q && (li.getAttribute("data-hay") || "").indexOf(q) < 0;
    });
    Array.prototype.forEach.call(document.querySelectorAll(".lib-head"), function (h) {
      var list = h.nextElementSibling;
      h.hidden = !!list && !list.querySelector("li:not([hidden])");
    });
    if (shell && current === "app:library") joinBar("app:library");
  }
  function searching(on, how) {        // how: "pop" (closed by back)
    if (!shell) return;
    if (!on && !shell.querySelector("#app-bar").classList.contains("searching")) return;
    closePanel();
    var f = shell.querySelector("#lib-q"), bar = shell.querySelector("#app-bar"), x = shell.querySelector("#app-close");
    flap(bar);                                    // (the ε flips to the cross that closes the search, as for the settings)
    bar.classList.toggle("searching", on);
    x.tabIndex = on ? 0 : -1;
    x.setAttribute("aria-label", on ? "Close the search" : "Close the settings");
    bar.classList.remove("search-in", "search-out");
    void bar.offsetWidth;
    if (on) {
      try { if (!(history.state || {}).l2mSearch) history.pushState(Object.assign({}, history.state || {}, {l2mSearch: true}), ""); } catch (x) {}
      bar.classList.add("search-in");
      if (current !== "app:library") go("library");
      setTimeout(function () { f.focus(); }, 60);
    } else {
      if (how !== "pop") {
        try { if ((history.state || {}).l2mSearch) { skipPop = true; history.back(); } } catch (x) {}
      }
      f.value = ""; filterLibrary(); f.blur();
      bar.classList.add("search-out");
    }
    setTimeout(function () { bar.classList.remove("search-in", "search-out"); if (shell) slide(shell.querySelector(".app-tabs")); }, 320);
  }
  function setTab(name) {
    shell.querySelector("#app-plus").hidden = !(src && src.run);
    shell.querySelector("#app-search").classList.toggle("app-away", name !== "library");   // fades, keeps its place
    var fb = shell.querySelector("#app-fold");
    fb.classList.toggle("app-away", name !== "new");
    fb.tabIndex = name === "new" ? 0 : -1;
    var rb = shell.querySelector("#app-refresh");
    rb.hidden = !(src && src.run);                               // (as "+": only where GitHub can be asked)
    rb.classList.toggle("app-away", name !== "new");
    rb.tabIndex = name === "new" ? 0 : -1;
    if (name === "new") feedSeen();
    foldState();
    var dd = document.querySelector('[data-pane="app:' + name + '"] .app-day.stuck');
    shell.querySelector("#app-bar").classList.toggle("joined", !!dd);
    if (name !== "library" && shell.querySelector("#app-bar").classList.contains("searching")) searching(false);
    var tabs = shell.querySelector(".app-tabs");
    Array.prototype.forEach.call(tabs.querySelectorAll(".seg-btn"), function (b) {
      b.setAttribute("aria-checked", b.getAttribute("data-go") === name ? "true" : "false");
    });
    slide(tabs);
  }

  // the arXiv categories, by archive (for the category picker)
  var CATEGORIES = [["Physics",[["hep-th","High energy physics, theory"],["hep-ph","High energy physics, phenomenology"],["hep-lat","High energy physics, lattice"],["hep-ex","High energy physics, experiment"],["gr-qc","General relativity and quantum cosmology"],["quant-ph","Quantum physics"],["math-ph","Mathematical physics"],["nucl-th","Nuclear theory"],["nucl-ex","Nuclear experiment"],["astro-ph.CO","Cosmology and nongalactic astrophysics"],["astro-ph.EP","Earth and planetary astrophysics"],["astro-ph.GA","Astrophysics of galaxies"],["astro-ph.HE","High energy astrophysical phenomena"],["astro-ph.IM","Instrumentation and methods for astrophysics"],["astro-ph.SR","Solar and stellar astrophysics"],["cond-mat.dis-nn","Disordered systems and neural networks"],["cond-mat.mes-hall","Mesoscale and nanoscale physics"],["cond-mat.mtrl-sci","Materials science"],["cond-mat.other","Other condensed matter"],["cond-mat.quant-gas","Quantum gases"],["cond-mat.soft","Soft condensed matter"],["cond-mat.stat-mech","Statistical mechanics"],["cond-mat.str-el","Strongly correlated electrons"],["cond-mat.supr-con","Superconductivity"],["nlin.AO","Adaptation and self-organizing systems"],["nlin.CD","Chaotic dynamics"],["nlin.CG","Cellular automata and lattice gases"],["nlin.PS","Pattern formation and solitons"],["nlin.SI","Exactly solvable and integrable systems"],["physics.acc-ph","Accelerator physics"],["physics.ao-ph","Atmospheric and oceanic physics"],["physics.app-ph","Applied physics"],["physics.atm-clus","Atomic and molecular clusters"],["physics.atom-ph","Atomic physics"],["physics.bio-ph","Biological physics"],["physics.chem-ph","Chemical physics"],["physics.class-ph","Classical physics"],["physics.comp-ph","Computational physics"],["physics.data-an","Data analysis, statistics and probability"],["physics.ed-ph","Physics education"],["physics.flu-dyn","Fluid dynamics"],["physics.gen-ph","General physics"],["physics.geo-ph","Geophysics"],["physics.hist-ph","History and philosophy of physics"],["physics.ins-det","Instrumentation and detectors"],["physics.med-ph","Medical physics"],["physics.optics","Optics"],["physics.plasm-ph","Plasma physics"],["physics.pop-ph","Popular physics"],["physics.soc-ph","Physics and society"],["physics.space-ph","Space physics"]]],["Mathematics",[["math.AC","Commutative algebra"],["math.AG","Algebraic geometry"],["math.AP","Analysis of PDEs"],["math.AT","Algebraic topology"],["math.CA","Classical analysis and ODEs"],["math.CO","Combinatorics"],["math.CT","Category theory"],["math.CV","Complex variables"],["math.DG","Differential geometry"],["math.DS","Dynamical systems"],["math.FA","Functional analysis"],["math.GM","General mathematics"],["math.GN","General topology"],["math.GR","Group theory"],["math.GT","Geometric topology"],["math.HO","History and overview"],["math.IT","Information theory"],["math.KT","K-theory and homology"],["math.LO","Logic"],["math.MG","Metric geometry"],["math.NA","Numerical analysis"],["math.NT","Number theory"],["math.OA","Operator algebras"],["math.OC","Optimization and control"],["math.PR","Probability"],["math.QA","Quantum algebra"],["math.RA","Rings and algebras"],["math.RT","Representation theory"],["math.SG","Symplectic geometry"],["math.SP","Spectral theory"],["math.ST","Statistics theory"]]],["Computer science",[["cs.AI","Artificial intelligence"],["cs.AR","Hardware architecture"],["cs.CC","Computational complexity"],["cs.CE","Computational engineering, finance and science"],["cs.CG","Computational geometry"],["cs.CL","Computation and language"],["cs.CR","Cryptography and security"],["cs.CV","Computer vision and pattern recognition"],["cs.CY","Computers and society"],["cs.DB","Databases"],["cs.DC","Distributed, parallel and cluster computing"],["cs.DL","Digital libraries"],["cs.DM","Discrete mathematics"],["cs.DS","Data structures and algorithms"],["cs.ET","Emerging technologies"],["cs.FL","Formal languages and automata theory"],["cs.GL","General literature"],["cs.GR","Graphics"],["cs.GT","Computer science and game theory"],["cs.HC","Human-computer interaction"],["cs.IR","Information retrieval"],["cs.IT","Information theory"],["cs.LG","Machine learning"],["cs.LO","Logic in computer science"],["cs.MA","Multiagent systems"],["cs.MM","Multimedia"],["cs.MS","Mathematical software"],["cs.NA","Numerical analysis"],["cs.NE","Neural and evolutionary computing"],["cs.NI","Networking and internet architecture"],["cs.OH","Other computer science"],["cs.OS","Operating systems"],["cs.PF","Performance"],["cs.PL","Programming languages"],["cs.RO","Robotics"],["cs.SC","Symbolic computation"],["cs.SD","Sound"],["cs.SE","Software engineering"],["cs.SI","Social and information networks"],["cs.SY","Systems and control"]]],["Quantitative biology",[["q-bio.BM","Biomolecules"],["q-bio.CB","Cell behavior"],["q-bio.GN","Genomics"],["q-bio.MN","Molecular networks"],["q-bio.NC","Neurons and cognition"],["q-bio.OT","Other quantitative biology"],["q-bio.PE","Populations and evolution"],["q-bio.QM","Quantitative methods"],["q-bio.SC","Subcellular processes"],["q-bio.TO","Tissues and organs"]]],["Quantitative finance",[["q-fin.CP","Computational finance"],["q-fin.EC","Economics"],["q-fin.GN","General finance"],["q-fin.MF","Mathematical finance"],["q-fin.PM","Portfolio management"],["q-fin.PR","Pricing of securities"],["q-fin.RM","Risk management"],["q-fin.ST","Statistical finance"],["q-fin.TR","Trading and market microstructure"]]],["Statistics",[["stat.AP","Applications"],["stat.CO","Computation"],["stat.ME","Methodology"],["stat.ML","Machine learning"],["stat.OT","Other statistics"],["stat.TH","Statistics theory"]]],["Electrical engineering and systems science",[["eess.AS","Audio and speech processing"],["eess.IV","Image and video processing"],["eess.SP","Signal processing"],["eess.SY","Systems and control"]]],["Economics",[["econ.EM","Econometrics"],["econ.GN","General economics"],["econ.TH","Theoretical economics"]]]];
  var CATNAME = {};
  CATEGORIES.forEach(function (g) { g[1].forEach(function (c) { CATNAME[c[0]] = c[1]; }); });
  function panelHTML() {
    var off = offlineSet(), n = Object.keys(off).length, mb = 0;
    Object.keys(off).forEach(function (k) { mb += off[k].bytes || 0; });
    var cfg = config || {categories: ["hep-th"], crossLists: false};
    var h = "";
    if (src && src.writeJSON) {
      var chosen = {};
      cfg.categories.forEach(function (c) { chosen[c] = 1; });
      var check = (theme.icons || {}).check || "";
      h += '<p class="menu-head">New papers</p><div class="app-chips" id="cat-chips"></div>' +
        '<div class="app-picker" id="cat-picker" aria-hidden="true"><input class="app-field" id="cat-q" type="search" placeholder="Search arXiv categories" ' +
        'aria-label="Search arXiv categories" autocomplete="off" autocapitalize="off" spellcheck="false"><div class="app-picker-list" role="group" aria-label="arXiv categories">' +
        CATEGORIES.map(function (g) {
          return '<p class="app-group">' + esc(g[0]) + "</p>" + g[1].map(function (c) {
            return '<button type="button" class="opt" role="checkbox" data-cat="' + esc(c[0]) + '" aria-checked="' + !!chosen[c[0]] +
              '" data-hay="' + esc((c[0] + " " + c[1]).toLowerCase()) + '"><span class="opt-name">' + esc(c[0]) + '</span><span class="opt-note">' +
              esc(c[1]) + '</span><span class="opt-check">' + check + "</span></button>";
          }).join("");
        }).join("") + "</div></div>" +
        '<div class="seg" role="radiogroup" aria-label="Cross-lists"><span class="sel-ind" aria-hidden="true"></span>' +
        '<button type="button" class="seg-btn" role="radio" data-cross="0" aria-checked="' + !cfg.crossLists + '"><span>Primary only</span></button>' +
        '<button type="button" class="seg-btn" role="radio" data-cross="1" aria-checked="' + !!cfg.crossLists + '"><span>With cross-lists</span></button></div>' +
        '<p class="app-help app-pad" id="feed-status">Changes are saved as you make them; new papers come every weekday after arXiv&rsquo;s announcement.</p>';
    }
    h += '<p class="menu-head">Library</p><form class="app-form" id="gh-form"><p class="app-help">' +
      (src && src.kind === "github" ? "Reading " + esc(src.repo) + " on GitHub." : src && src.kind === "site" ? "Reading the papers of this site." : "Not connected yet.") + "</p>" +
      '<input class="app-field" id="gh-repo" aria-label="GitHub repo" autocomplete="off" autocapitalize="off" spellcheck="false" value="' +
      esc(store("repo") || "erezu1/epsilon-library") + '">' +
      '<input class="app-field" id="gh-token" type="password" aria-label="Access token" autocomplete="off" placeholder="' +
      (store("token") ? "Access token: saved on this device" : "Access token (github_pat_&hellip;)") + '">' +
      '<p class="app-row"><button type="submit" class="app-pill">Connect</button>' +
      (store("token") ? '<button type="button" class="app-pill app-danger" id="gh-forget">Forget the token</button>' : "") + "</p></form>" +
      '<p class="menu-head">On this device</p><p class="app-help app-pad">' +
      (n ? n + " paper" + (n > 1 ? "s" : "") + " saved for reading offline, " + (mb / 1e6).toFixed(1) + " MB." :
           "No papers saved offline yet. In the library, tap the download button next to a paper.") + "</p>" +
      (n ? '<p class="app-row app-pad"><button type="button" class="app-pill app-danger" id="off-clear">Remove offline copies</button></p>' : "");
    return h;
  }
  var skipPop = false;       // the history step of a panel closed by hand: already handled
  function openPanel(which) {
    var had = panelOpen, from = had ? shell.querySelector(had === "add" ? "#app-addp" : "#app-settings") : null;
    closePanel(had ? "pop" : "jump", window.L2M_panelSwitch ? from : null);   // from one panel to the other: the same step
    if (!had) try { if (!(history.state || {}).l2mPanel) history.pushState(Object.assign({}, history.state || {}, {l2mPanel: true}), ""); } catch (e) {}
    var el = shell.querySelector(which === "add" ? "#app-addp" : "#app-settings"), inner = el.querySelector(".menu-inner");
    if (which === "add") {
      inner.innerHTML = '<p class="menu-head">Add a paper</p><form class="app-form" id="add-form">' +
        '<input class="app-field" id="add-id" inputmode="url" placeholder="arXiv number or link, e.g. 2609.28331" aria-label="arXiv number or link" ' +
        'autocomplete="off" autocapitalize="off" spellcheck="false">' +
        '<p class="app-help">It is converted on GitHub and appears in your library in a few minutes. Several numbers at once are fine.</p>' +
        '<p class="app-row"><button type="submit" class="app-pill">Add</button></p></form>';
      inner.querySelector("#add-form").addEventListener("submit", function (e) {
        e.preventDefault();
        var ids = inner.querySelector("#add-id").value.split(/[\s,]+/).filter(Boolean);
        if (!ids.length) return;
        closePanel("jump");
        convert(ids);
      });
    } else {
      // two tabs: View (how papers and lists look), then System (the library, the feed, this device); a third, Taste
      // (the daily picks), with a library that can be written
      var tab = "view";                          // always opens on View
      var tasteOn = !!(src && src.writeJSON);
      shell.querySelector('#set-tabs [data-set-tab="taste"]').hidden = !tasteOn;
      inner.innerHTML = '<div class="set-view"><div class="set-track' + (tasteOn ? " set-3" : "") + '"><div class="set-pane l2m-settings" data-set="view">' + (window.L2M_readingSettings ? L2M_readingSettings(theme) : "") + "</div>" +
        '<div class="set-pane" data-set="system">' + panelHTML() + "</div>" +
        (tasteOn ? '<div class="set-pane taste-pane" data-set="taste"></div>' : "") + "</div></div>";
      bindPanel(inner);
      if (tasteOn) bindTaste(inner.querySelector('[data-set="taste"]'));
      bindSetTabs(inner, tab);
    }
    if (from && from !== el && window.L2M_panelSwitch) L2M_panelSwitch(from, el);   // (one glass, the one shape to the other)
    else {
      if (window.L2M_filmPace) L2M_filmPace(el, true);
      el.classList.add("open");
    }
    el.setAttribute("aria-hidden", "false");
    shell.querySelector("#app-bar").classList.add("menu-open");
    setMode(which === "settings");
    shell.querySelector(which === "add" ? "#app-plus" : "#app-gear").setAttribute("aria-expanded", "true");
    panelOpen = which;
    if (isPage(current)) joinBar(current);         // the bar lets go of a pinned header, shrinking as the panel comes down
    // the highlights where the chosen options are, from the start (made anew, they would slide in from the left)
    Array.prototype.forEach.call(inner.querySelectorAll(".seg, .opt-list"), function (g) { slide(g, true); });
    requestAnimationFrame(function () {
      var f = inner.querySelector("#add-id");
      if (f) f.focus();
    });
  }
  // settings open: the bar is the settings' bar (the icon a close button, the tabs the settings' tabs; search and
  // add step aside), and back again as they close
  function flap(bar) {                        // while the bar's tabs and first icon flip, their edges fade softly
    bar.classList.add("flapping", "flap-on");   // the soft edges fade in, and out again as the new ones settle
    clearTimeout(flap.t); clearTimeout(flap.u);
    flap.t = setTimeout(function () { bar.classList.remove("flap-on"); }, 240);     // (most of the way there)
    flap.u = setTimeout(function () { bar.classList.remove("flapping"); }, 540);
  }
  function setMode(on) {
    if (!shell) return;
    var bar = shell.querySelector("#app-bar");
    if (bar.classList.contains("set-mode") !== on) flap(bar);
    bar.classList.toggle("set-mode", on);
    placeSwapInd();
    shell.querySelector("#set-tabs").setAttribute("aria-hidden", on ? "false" : "true");
    shell.querySelector(".app-tabs:not(.set-tabs)").setAttribute("aria-hidden", on ? "true" : "false");
    Array.prototype.forEach.call(shell.querySelectorAll("#set-tabs .seg-btn, #app-close"), function (b) { b.tabIndex = on ? 0 : -1; });
    Array.prototype.forEach.call(shell.querySelectorAll(".app-tabs:not(.set-tabs) .seg-btn, #app-search, #app-plus"), function (b) { b.tabIndex = on ? -1 : 0; });
    var fb = shell.querySelector("#app-fold");
    fb.tabIndex = !on && !fb.classList.contains("app-away") ? 0 : -1;
    var rb = shell.querySelector("#app-refresh");
    rb.tabIndex = !on && !rb.classList.contains("app-away") ? 0 : -1;
  }
  function closePanel(how, keep) {  // how: "pop" (closed by back), "jump" (something else follows at once); keep: left
                                    // open, for the panel opening next to take its glass over (L2M_panelSwitch)
    if (panelOpen && window.L2M_endFade) L2M_endFade();
    if (shell) setMode(false);
    if (!panelOpen || !shell) { panelOpen = false; return; }
    // the keyboard goes down with the panel, not after it (a text field in it keeps focus otherwise)
    if (document.activeElement && shell.contains(document.activeElement) && document.activeElement.blur) document.activeElement.blur();
    try {
      if (how !== "pop" && (history.state || {}).l2mPanel) {
        if (how === "jump") { var st = Object.assign({}, history.state); delete st.l2mPanel; history.replaceState(st, ""); }
        else { skipPop = true; history.back(); }
      }
    } catch (e) {}
    ["#app-settings", "#app-addp"].forEach(function (id) {
      var el = shell.querySelector(id);
      if (el === keep) { el.setAttribute("aria-hidden", "true"); return; }
      if (el.classList.contains("open") && window.L2M_filmPace) L2M_filmPace(el, false);
      el.classList.remove("open");
      el.setAttribute("aria-hidden", "true");
    });
    shell.querySelector("#app-bar").classList.remove("menu-open");
    shell.querySelector("#app-gear").setAttribute("aria-expanded", "false");
    shell.querySelector("#app-plus").setAttribute("aria-expanded", "false");
    root.classList.remove("l2m-settings-open");
    panelOpen = false;
    if (isPage(current)) joinBar(current);           // the list's pinned header back in the bar, growing as the panel goes up
  }
  // the settings' tabs: the underline slides, the panes slide sideways (a swipe too), the panel takes each one's height
  function bindSetTabs(inner, tab) {
    var tabs = shell.querySelector("#set-tabs"), view = inner.querySelector(".set-view"), track = inner.querySelector(".set-track");
    var panes = Array.prototype.slice.call(inner.querySelectorAll(".set-pane"));
    var names = panes.map(function (p) { return p.getAttribute("data-set"); }), last = names.length - 1;   // (view, system[, taste])
    function fit(animate) {
      var h = panes[names.indexOf(tab)].offsetHeight;
      if (!animate) view.style.transition = "none";
      view.style.height = h + "px";
      if (!animate) { void view.offsetWidth; view.style.transition = ""; }
    }
    function show(name, animate) {
      // from a pane scrolled down (Taste is long): the panel back at its top at once, the pane leaving held where it
      // was seen (moved up as much), so that nothing jumps as the panel takes the new pane's height; it only slides
      var sc = view.parentNode, was = panes[names.indexOf(tab)];
      clearTimeout(show.t);
      panes.forEach(function (p) { p.style.transform = ""; });
      if (animate && name !== tab && sc && sc.scrollTop > 0 && was) {
        was.style.transform = "translateY(" + -sc.scrollTop + "px)";
        sc.scrollTop = 0;
        show.t = setTimeout(function () { was.style.transform = ""; }, 420);
      }
      tab = name;
      Array.prototype.forEach.call(tabs.querySelectorAll("[data-set-tab]"), function (b) { b.setAttribute("aria-checked", b.getAttribute("data-set-tab") === name ? "true" : "false"); });
      slide(tabs);
      track.style.transition = animate ? "" : "none";
      track.style.transform = "translateX(" + (-100 / names.length * names.indexOf(name)) + "%)";
      panes.forEach(function (p, i) { p.setAttribute("aria-hidden", i === names.indexOf(name) ? "false" : "true"); });
      fit(animate);
      requestAnimationFrame(function () { Array.prototype.forEach.call(inner.querySelectorAll(".seg, .opt-list"), slide); });
      if (name === "taste" && animate) tasteRead(panes[names.indexOf(name)], 30000);   // (read again if it is old)
    }
    tabs.onclick = function (e) {
      var b = e.target.closest("[data-set-tab]");
      if (b && names.indexOf(b.getAttribute("data-set-tab")) >= 0) show(b.getAttribute("data-set-tab"), true);
    };
    // a pane changing its own height (the font list unfolding, the category picker) resizes the panel with it
    if (window.ResizeObserver) panes.forEach(function (p) { new ResizeObserver(function () { fit(true); }).observe(p); });
    var sw0 = null;
    view.addEventListener("touchstart", function (e) {
      if (e.touches.length !== 1) return;
      sw0 = {x: e.touches[0].clientX, y: e.touches[0].clientY, dir: null, w: view.clientWidth, i: names.indexOf(tab)};
    }, {passive: true});
    view.addEventListener("touchmove", function (e) {
      if (!sw0) return;
      var dx = e.touches[0].clientX - sw0.x, dy = e.touches[0].clientY - sw0.y;
      if (!sw0.dir && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) sw0.dir = Math.abs(dx) > 1.2 * Math.abs(dy) ? "x" : "y";
      if (sw0.dir !== "x") return;
      e.preventDefault();
      var next = sw0.i - Math.sign(dx);
      if (next < 0 || next > last) dx *= 0.25;
      track.style.transition = "none";
      track.style.transform = "translateX(" + (-sw0.i * sw0.w + dx) + "px)";
    }, {passive: false});
    function end(e) {
      if (!sw0 || sw0.dir !== "x") { sw0 = null; return; }
      var dx = (e.changedTouches ? e.changedTouches[0].clientX : sw0.x) - sw0.x, to = sw0.i - Math.sign(dx), s0 = sw0;
      sw0 = null;
      if (to >= 0 && to <= last && Math.abs(dx) > s0.w * 0.2) show(names[to], true); else show(names[s0.i], true);
    }
    view.addEventListener("touchend", end);
    view.addEventListener("touchcancel", end);
    requestAnimationFrame(function () { show(tab, false); });
  }
  function bindPanel(inner) {
    var prefs = window.L2M_prefs ? L2M_prefs() : {};
    var D = theme.defaults || {};
    var want = {"data-font": prefs.font || D.font, "data-size-opt": prefs.size || D.size,
                "data-theme-opt": prefs.theme || D.appearance, "data-tone-opt": prefs.tone || D.tone, "data-width-opt": prefs.width || "narrow",
                "data-full-opt": prefs.full === "on" ? "on" : "off", "data-skin-opt": prefs.skin || theme.skin || "glass"};
    Object.keys(want).forEach(function (attr) {
      Array.prototype.forEach.call(inner.querySelectorAll("[" + attr + "]"), function (b) {
        b.setAttribute("aria-checked", b.getAttribute(attr) === want[attr] ? "true" : "false");
      });
    });
    var fonts = {};
    (theme.fonts || []).forEach(function (f) { fonts[f.key] = f; });
    function showFont(key) {
      var cur = inner.querySelector(".font-current"), f = fonts[key];
      if (!cur || !f) return;
      var nm = cur.querySelector(".opt-name");
      nm.textContent = f.name; nm.style.fontFamily = window.L2M_previewStack ? L2M_previewStack(key) : f.stack;
      cur.querySelector(".opt-note").textContent = f.note || "";
    }
    showFont(want["data-font"]);
    // (one listener, though the panel opens again and again: one more each time ran a choice as often, and the page
    // width's changes, laid over one another, left the narrow width held)
    if (inner.l2mClick) inner.removeEventListener("click", inner.l2mClick);
    inner.addEventListener("click", inner.l2mClick = function (e) {
      var t = e.target.closest("[data-font-toggle]");
      if (t) {
        var pick = t.closest(".font-pick"), on = !pick.classList.contains("open");
        if (on && window.L2M_loadFont && !(window.L2M_previewReady && L2M_previewReady()))    // (the names in their own faces)
          (theme.fonts || []).forEach(function (f) { L2M_loadFont(f.key); });
        pick.classList.toggle("open", on);
        t.setAttribute("aria-expanded", on ? "true" : "false");
        requestAnimationFrame(function () { Array.prototype.forEach.call(inner.querySelectorAll(".seg, .opt-list"), slide); });
        return;
      }
      var b = e.target.closest("[data-font], [data-size-opt], [data-theme-opt], [data-tone-opt], [data-full-opt], [data-width-opt], [data-skin-opt], [data-cross]");
      if (!b) return;
      if (b.hasAttribute("data-font")) {
        showFont(b.getAttribute("data-font"));
        var fp = b.closest(".font-pick");
        setTimeout(function () { fp.classList.remove("open"); fp.querySelector(".font-current").setAttribute("aria-expanded", "false"); }, 260);
      }
      var group = b.closest(".seg, .opt-list");
      Array.prototype.forEach.call(group.querySelectorAll('[role="radio"]'), function (x) { x.setAttribute("aria-checked", x === b ? "true" : "false"); });
      slide(group);
      if (b.hasAttribute("data-cross")) return;
      var p = window.L2M_prefs ? L2M_prefs() : {};
      if (b.hasAttribute("data-font")) { p.font = b.getAttribute("data-font"); L2M_applyFont(p.font); }
      if (b.hasAttribute("data-size-opt")) { p.size = b.getAttribute("data-size-opt"); L2M_applySize(p.size); }
      if (b.hasAttribute("data-full-opt")) p.full = b.getAttribute("data-full-opt");
      if (b.hasAttribute("data-width-opt")) { p.width = b.getAttribute("data-width-opt"); L2M_changeWidth(p.width); }
      if (b.hasAttribute("data-skin-opt")) { p.skin = b.getAttribute("data-skin-opt"); L2M_applySkin(p.skin); }
      var fade = function (f, to) { if (!(window.L2M_fade && L2M_fade(f, to))) f(); };
      if (b.hasAttribute("data-theme-opt")) { p.theme = b.getAttribute("data-theme-opt"); fade(function () { L2M_applyTheme(p.theme); }, {theme: p.theme}); }
      if (b.hasAttribute("data-tone-opt")) { p.tone = b.getAttribute("data-tone-opt"); fade(function () { L2M_applyTone(p.tone); }, {tone: p.tone}); }
      if (window.L2M_savePrefs) L2M_savePrefs(p);
      setBarH();
      requestAnimationFrame(function () { Array.prototype.forEach.call(inner.querySelectorAll(".seg, .opt-list"), slide); });
    });
    var saveTimer = null;
    function feedChoice() {
      return {categories: Array.prototype.map.call(inner.querySelectorAll('.app-picker [data-cat][aria-checked="true"]'), function (b) { return b.getAttribute("data-cat"); }),
              crossLists: !!inner.querySelector('[data-cross="1"][aria-checked="true"]')};
    }
    function saveFeedSoon() {
      var status = inner.querySelector("#feed-status");
      clearTimeout(saveTimer);
      saveTimer = setTimeout(function () {
        var next = feedChoice(), cfg = config || {categories: ["hep-th"], crossLists: false};
        if (next.categories.join(",") === cfg.categories.join(",") && next.crossLists === !!cfg.crossLists) return;
        status.textContent = "Saving\u2026";
        next = Object.assign({}, config || {}, next);      // (what else the file holds, kept)
        src.writeJSON("config.json", next, "Feed: " + next.categories.join(", ") + (next.crossLists ? " with cross-lists" : "")).then(function () {
          config = next;
          return src.run("feed.yml", {});
        }).then(function () { status.textContent = "Saved. The new papers are being fetched again; it takes a minute."; },
                function (err) { status.textContent = "Could not save: " + err.message; });
      }, 1200);
    }
    var chips = inner.querySelector("#cat-chips"), picker = inner.querySelector("#cat-picker");
    function drawChips() {
      if (!chips) return;
      var on = Array.prototype.map.call(inner.querySelectorAll('.app-picker [data-cat][aria-checked="true"]'), function (b) { return b.getAttribute("data-cat"); });
      chips.innerHTML = on.map(function (c) {
        return '<button type="button" class="app-chip" data-chip="' + esc(c) + '" title="' + esc(CATNAME[c] || c) + '" aria-label="Remove ' + esc(c) + '">' +
          esc(c) + '<span aria-hidden="true">&times;</span></button>';
      }).join("") + '<button type="button" class="app-chip app-chip-add" id="cat-add" aria-expanded="' + picker.classList.contains("open") + '">' +
        (picker.classList.contains("open") ? "Done" : "+ Add") + "</button>";
    }
    function pickerOpen(open) {
      picker.classList.toggle("open", open);
      picker.setAttribute("aria-hidden", open ? "false" : "true");
      drawChips();
      if (open) setTimeout(function () { inner.querySelector("#cat-q").focus({preventScroll: true}); }, 280);
    }
    if (chips) {
      drawChips();
      chips.addEventListener("click", function (e) {
        var add = e.target.closest("#cat-add"), chip = e.target.closest("[data-chip]");
        if (add) { pickerOpen(!picker.classList.contains("open")); return; }
        if (!chip) return;
        if (inner.querySelectorAll('.app-picker [data-cat][aria-checked="true"]').length === 1) { toast("Keep at least one category."); return; }
        var b = inner.querySelector('.app-picker [data-cat="' + chip.getAttribute("data-chip") + '"]');
        if (b) b.setAttribute("aria-checked", "false");
        drawChips();
        saveFeedSoon();
      });
      inner.querySelector("#cat-q").addEventListener("input", function (e) {
        var q = e.target.value.trim().toLowerCase();
        Array.prototype.forEach.call(picker.querySelectorAll("[data-cat]"), function (b) { b.hidden = !!q && b.getAttribute("data-hay").indexOf(q) < 0; });
        Array.prototype.forEach.call(picker.querySelectorAll(".app-group"), function (g) {
          var n = g.nextElementSibling, any = false;
          while (n && !n.classList.contains("app-group")) { if (!n.hidden) any = true; n = n.nextElementSibling; }
          g.hidden = !any;
        });
      });
    }
    Array.prototype.forEach.call(inner.querySelectorAll(".app-picker [data-cat]"), function (b) {
      b.addEventListener("click", function () {
        var on = b.getAttribute("aria-checked") !== "true";
        if (!on && inner.querySelectorAll('.app-picker [data-cat][aria-checked="true"]').length === 1) { toast("Keep at least one category."); return; }
        b.setAttribute("aria-checked", on ? "true" : "false");
        drawChips();
        saveFeedSoon();
      });
    });
    Array.prototype.forEach.call(inner.querySelectorAll("[data-cross]"), function (b) { b.addEventListener("click", saveFeedSoon); });
    inner.querySelector("#gh-form").addEventListener("submit", function (e) {
      e.preventDefault();
      var repo = inner.querySelector("#gh-repo").value.trim(), tok = inner.querySelector("#gh-token").value.trim() || store("token");
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { toast("The repo is owner/name, for example erezu1/epsilon-library."); return; }
      if (!tok) { toast("Paste the access token first."); return; }
      var s = githubSource(repo, tok);
      s.json("library.json").catch(function (err) { if (/not found/.test(err.message)) return {papers: []}; throw err; }).then(function () {
        store("repo", repo); store("token", tok);
        src = s;
        toast("Connected to " + esc(repo) + ".");
        closePanel("jump");
        load().then(function () { go("library"); });
      }, function (err) { toast("Could not connect: " + esc(err.message), 7000); });
    });
    var fg = inner.querySelector("#gh-forget");
    if (fg) fg.addEventListener("click", function () {
      store("token", null);
      if (src && src.kind === "github") src = null;
      toast("The token is removed from this device.");
      closePanel();
      show(current);
    });
    var oc = inner.querySelector("#off-clear");
    if (oc) oc.addEventListener("click", function () {
      (window.caches ? caches.delete(OFFLINE_CACHE) : Promise.resolve()).then(function () {
        store("offline", {}); closePanel(); toast("Offline copies removed."); show(current);
      });
    });
  }
  // the settings' Taste tab: how the daily picks are chosen (taste.json, docs/picks-design.md T1-T4). Read afresh as the
  // settings open (again as the tab is shown, if that read is old), drawn from the last one meanwhile; each change is
  // written whole 800 ms after the last one, the writes one after another; one that fails leaves a quiet line, and the
  // next change (or the next opening) tries again. Changes not yet written stand over what a read brings
  var tasteTab = {src: null, data: null, none: false, learned: [], at: 0, err: "", pending: [], timer: null, busy: 0, chain: null, reading: null};
  var TASTE_LISTS = {
    follow: {head: "People you follow", ph: "A name, e.g. Juan Maldacena", on: "follow ", off: "unfollow ", rm: "Unfollow ",
             help: "Also counted, more weakly: people you cite often, people who cite you, authors in your library."},
    mute: {head: "Muted people", ph: "A name, as on arXiv", on: "mute ", off: "unmute ", rm: "Unmute ",
           help: "Their papers are never picked."},
    places: {head: "Places", ph: "A place, e.g. Weizmann", on: "add place ", off: "remove place ", rm: "Remove ",
             help: "Matched against the authors’ affiliations in INSPIRE."},
    topics: {head: "Topics", ph: "A phrase, e.g. black hole microstates", on: "add topic ", off: "remove topic ", rm: "Remove ",
             help: "Found word for word in a title or abstract."},
    less: {head: "Less of", ph: "A phrase, e.g. dark matter", on: "less of ", off: "no longer less of ", rm: "Remove ",
           help: "Held against a paper whose title or abstract has them."}
  };
  var TASTE_NOTABLE = [[0, "Off"], [0.5, "A nudge"], [1, "Strong"]];
  function tasteText(key, x) { return key === "follow" || key === "mute" ? (x && x.name) || "" : key === "places" ? x[0] : String(x); }
  function tasteSame(a, b) { return a.replace(/\s+/g, " ").toLowerCase() === b.replace(/\s+/g, " ").toLowerCase(); }
  // picks a day: the fewest (1 to 7; 3 at first); there is no most: every paper that clears the bar is picked
  function tasteFewest() { var m = +((tasteTab.data.perDay || [])[0]) || 3; return Math.max(1, Math.min(7, m)); }
  function tasteNotable() {         // the nearest of the three
    var v = +tasteTab.data.notable;
    if (isNaN(v)) v = 1;
    return TASTE_NOTABLE.reduce(function (a, o) { return Math.abs(o[0] - v) < Math.abs(a[0] - v) ? o : a; })[0];
  }
  function tastePerDayHelp(n) {
    var w = ["", "one", "two", "three", "four", "five", "six", "seven"][n] || String(n);
    return "Every paper that clears the bar, and at least " + w + " on a quiet day.";
  }
  function tasteNotableHelp(v) {
    return v === 0 ? "Citations and places are not counted." : v === 0.5 ? "A much-cited author, or one of your places, counts a little." :
      "A much-cited author, or one of your places, can pick a paper on its own.";
  }
  function tasteSeg(key, label, opts, cur) {
    return '<div class="seg" role="radiogroup" aria-label="' + label + '"><span class="sel-ind" aria-hidden="true"></span>' + opts.map(function (o) {
      return '<button type="button" class="seg-btn" role="radio" data-value="' + o[0] + '" aria-checked="' + (o[0] === cur) + '"><span>' + esc(o[1]) + "</span></button>";
    }).join("") + "</div>";
  }
  function tasteChips(key) {
    var L = TASTE_LISTS[key];
    return (tasteTab.data[key] || []).map(function (x, i) {
      var t = tasteText(key, x);
      return '<span class="app-chip taste-chip" data-i="' + i + '">' + esc(t) + '<button type="button" class="taste-x" data-taste-remove aria-label="' +
        esc(L.rm + t) + '"></button></span>';
    }).join("") + '<button type="button" class="app-chip app-chip-add" data-taste-add aria-expanded="false">+ Add</button>';
  }
  function tasteLearned() {
    var forget = tasteTab.data.forget || [];
    var rows = (tasteTab.learned || []).filter(function (p) { return p && p.key && p.n && forget.indexOf(p.key) < 0; });
    if (!rows.length) return '<p class="app-help app-pad">Nothing yet. Adding a pick, or passing on one, teaches the picks about its authors.</p>';
    return '<div class="taste-learned">' + rows.map(function (p) {
      return '<div class="taste-chip taste-learn" data-key="' + esc(p.key) + '"><span class="taste-learn-name">' + esc(p.name || p.key) + "</span>" +
        '<span class="taste-learn-n">' + (p.n > 0 ? "+" + p.n : "−" + -p.n) + "</span>" +
        '<button type="button" class="taste-x" data-taste-remove aria-label="Forget ' + esc(p.name || p.key) + '"></button></div>';
    }).join("") + '</div><p class="app-help app-pad">Removing a name forgets what its swipes taught.</p>';
  }
  function tasteHTML() {
    if (tasteTab.none) return '<p class="app-help app-pad taste-note">Your taste settings appear after the first picks are made.</p>';
    if (!tasteTab.data) return '<p class="app-help app-pad taste-note">' + esc(tasteTab.err) + "</p>";     // (nothing while it is read)
    var t = tasteTab.data, fewest = tasteFewest(), nt = tasteNotable(), cross = t.crossLists !== false;
    function sec(key, head, body) { return '<div class="taste-sec" data-taste="' + key + '"><p class="menu-head">' + head + "</p>" + body + "</div>"; }
    function list(key) {
      var L = TASTE_LISTS[key];
      return sec(key, L.head, '<div class="app-chips taste-chips">' + tasteChips(key) + "</div>" +
        '<div class="taste-add" aria-hidden="true"><input class="app-field" data-taste-input type="text" enterkeyhint="done" tabindex="-1" placeholder="' +
        esc(L.ph) + '" aria-label="' + esc(L.ph.split(",")[0]) + '" autocomplete="off" autocapitalize="' + (key === "follow" || key === "mute" || key === "places" ? "words" : "off") +
        '" spellcheck="false"></div><p class="app-help app-pad">' + L.help + "</p>");
    }
    return '<p class="app-help app-pad taste-status" role="status"></p>' +
      sec("perDay", "Picks a day", tasteSeg("perDay", "Picks a day, at least", [1, 2, 3, 4, 5, 6, 7].map(function (n) { return [n, String(n)]; }), fewest) +
        '<p class="app-help app-pad taste-hint">' + tastePerDayHelp(fewest) + "</p>") +
      list("follow") + list("mute") + list("places") +
      sec("notable", "Well-known people and places", tasteSeg("notable", "Well-known people and places", TASTE_NOTABLE, nt) +
        '<p class="app-help app-pad taste-hint">' + tasteNotableHelp(nt) + "</p>") +
      list("topics") + list("less") +
      // (the app's two-way switch, as the feed's: one button, a switch, its halves only drawn)
      sec("crossLists", "Cross-lists", '<button type="button" class="seg taste-toggle" role="switch" data-taste-toggle aria-checked="' + cross +
        '" aria-label="Cross-lists in picks"><span class="sel-ind" aria-hidden="true"></span>' +
        '<span class="seg-btn" data-half="0" aria-hidden="true" aria-checked="' + !cross + '"><span>Primary only</span></span>' +
        '<span class="seg-btn" data-half="1" aria-hidden="true" aria-checked="' + cross + '"><span>With cross-lists</span></span></button>' +
        '<p class="app-help app-pad">Papers of other categories listed in hep-th can be picked too.</p>') +
      sec("learned", "Learned from your swipes", '<div class="taste-learned-box">' + tasteLearned() + "</div>");
  }
  function tastePane() { return shell && shell.querySelector(".taste-pane"); }
  function tasteDraw() {
    var pane = tastePane();
    if (!pane) return;
    pane.innerHTML = tasteHTML();
    Array.prototype.forEach.call(pane.querySelectorAll(".seg"), function (g) { slide(g, true); });
  }
  function tasteStatus(msg) {
    var st = tastePane() && tastePane().querySelector(".taste-status");
    if (!st) return;
    st.textContent = msg;
    st.classList.toggle("on", !!msg);
  }
  function tasteRead(pane, maxAge) {
    if (!src || !src.readWithSha || tasteTab.reading) return;
    if (tasteTab.pending.length || tasteTab.timer || tasteTab.busy) return;     // (what was changed here stands)
    if (maxAge && Date.now() - tasteTab.at < maxAge) return;
    var s = src;
    tasteTab.reading = Promise.all([
      s.readWithSha("taste.json").then(function (r) { return r.data; }, function (err) { if (/not found/.test(err.message)) return null; throw err; }),
      getJSON("picks.json").then(function (p) { return (p && p.learned) || []; }, function () { return []; })
    ]).then(function (r) {
      tasteTab.reading = null;
      if (src !== s || tasteTab.pending.length || tasteTab.timer || tasteTab.busy) return;
      var was = JSON.stringify([tasteTab.data, tasteTab.none, tasteTab.learned]);
      tasteTab.src = s; tasteTab.data = r[0] && typeof r[0] === "object" ? r[0] : null; tasteTab.none = !tasteTab.data; tasteTab.learned = r[1];
      tasteTab.at = Date.now(); tasteTab.err = "";
      var pane = tastePane();
      if (pane && (JSON.stringify([tasteTab.data, tasteTab.none, tasteTab.learned]) !== was || !pane.firstChild)) tasteDraw();
    }, function (err) {
      tasteTab.reading = null;
      if (tasteTab.data || tasteTab.none) return;              // (what was read before stays)
      tasteTab.err = "Could not read your taste settings: " + err.message + ".";
      tasteDraw();
    });
  }
  // a change: what it was, for the commit's message (one of perDay, notable, crossLists: its last value only)
  function tasteChanged(id, text) {
    if (id) tasteTab.pending = tasteTab.pending.filter(function (p) { return p.id !== id; });
    tasteTab.pending.push({id: id, text: text});
    clearTimeout(tasteTab.timer);
    tasteTab.timer = setTimeout(tasteSave, 800);
  }
  function tasteSave() {
    tasteTab.timer = null;
    var s = tasteTab.src;                          // (the library it was read from)
    if (!tasteTab.pending.length || !tasteTab.data || !s || !s.writeJSON) return;
    var what = tasteTab.pending, data = JSON.parse(JSON.stringify(tasteTab.data));
    tasteTab.pending = [];
    tasteTab.busy++;
    tasteTab.chain = (tasteTab.chain || Promise.resolve()).then(function () {
      return s.writeJSON("taste.json", data, "Taste: " + what.map(function (p) { return p.text; }).join(", "));
    }).then(function () {
      tasteTab.busy--; tasteTab.at = Date.now();
      if (!tasteTab.pending.length) tasteStatus("");
    }, function (err) {
      tasteTab.busy--;
      tasteTab.pending = what.filter(function (p) { return !p.id || !tasteTab.pending.some(function (q) { return q.id === p.id; }); }).concat(tasteTab.pending);
      tasteStatus("Could not save: " + err.message + ". The next change tries again.");
    });
  }
  function tasteField(sec, open) {
    var box = sec.querySelector(".taste-add"), f = box.querySelector("[data-taste-input]"), b = sec.querySelector("[data-taste-add]");
    box.classList.toggle("open", open);
    box.setAttribute("aria-hidden", open ? "false" : "true");
    f.tabIndex = open ? 0 : -1;
    b.setAttribute("aria-expanded", open ? "true" : "false");
    b.textContent = open ? "Done" : "+ Add";
    if (!open) { f.value = ""; if (document.activeElement === f) f.blur(); return; }
    f.focus({preventScroll: true});                // (in the tap itself: a phone's keyboard comes up)
    setTimeout(function () {                       // the field, once open, in sight in the panel
      var sc = sec.closest(".menu-inner");
      if (!sc || !box.classList.contains("open")) return;
      var r = box.getBoundingClientRect(), v = sc.getBoundingClientRect();
      if (r.bottom > v.bottom - 8) sc.scrollBy({top: r.bottom - v.bottom + 8, behavior: "smooth"});
    }, 330);
  }
  function tasteRedraw(sec, key) {             // a list's chips drawn again, its + Add as it was
    var open = sec.querySelector(".taste-add").classList.contains("open"), b;
    sec.querySelector(".taste-chips").innerHTML = tasteChips(key);
    b = sec.querySelector("[data-taste-add]");
    b.setAttribute("aria-expanded", open ? "true" : "false");
    b.textContent = open ? "Done" : "+ Add";
  }
  function tasteAdd(sec, key, typed) {          // T4: kept as typed (trimmed); one already there is not added again
    var t = tasteTab.data, text = typed.trim(), list = t[key] = Array.isArray(t[key]) ? t[key] : [];
    if (!text) return;
    for (var i = 0; i < list.length; i++) {
      if (tasteSame(tasteText(key, list[i]), text)) {
        var c = sec.querySelector('.taste-chip[data-i="' + i + '"]');
        if (c) { c.classList.remove("taste-flash"); void c.offsetWidth; c.classList.add("taste-flash"); }
        return;
      }
    }
    list.push(key === "follow" || key === "mute" ? {name: text} : key === "places" ? [text, text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")] : text);
    tasteRedraw(sec, key);
    var other = key === "follow" ? "mute" : key === "mute" ? "follow" : null;   // (followed or muted, not both)
    if (other && Array.isArray(t[other])) {
      var kept = t[other].filter(function (x) { return !tasteSame(tasteText(other, x), text); });
      if (kept.length !== t[other].length) {
        t[other] = kept;
        var os = sec.parentNode.querySelector('[data-taste="' + other + '"]');
        if (os) tasteRedraw(os, other);
      }
    }
    tasteChanged(null, TASTE_LISTS[key].on + text);
  }
  function bindTaste(pane) {
    if (tasteTab.src !== src) {                 // another library (or none read yet): nothing of the last one
      clearTimeout(tasteTab.timer);
      tasteTab = {src: null, data: null, none: false, learned: [], at: 0, err: "", pending: [], timer: null, busy: 0, chain: tasteTab.chain, reading: null};
    }
    if (tasteTab.data || tasteTab.none) tasteDraw();          // the last read at once; a fresh one follows
    tasteRead(pane, 0);
    if (tasteTab.pending.length && !tasteTab.timer) tasteTab.timer = setTimeout(tasteSave, 800);   // (one that failed)
    pane.addEventListener("click", function (e) {
      var sec = e.target.closest("[data-taste]"), t = tasteTab.data;
      if (!sec || !t) return;
      var key = sec.getAttribute("data-taste"), b;
      if ((b = e.target.closest("button[data-value]"))) {
        var v = +b.getAttribute("data-value"), group = b.closest(".seg");
        if (b.getAttribute("aria-checked") === "true") return;
        Array.prototype.forEach.call(group.querySelectorAll("[data-value]"), function (x) { x.setAttribute("aria-checked", x === b ? "true" : "false"); });
        slide(group);
        if (key === "perDay") {
          t.perDay = [v];                                               // (no most: every paper over the bar)
          sec.querySelector(".taste-hint").textContent = tastePerDayHelp(v);
          tasteChanged("perDay", "at least " + v + " picks a day");
        } else if (key === "notable") {
          t.notable = v;
          sec.querySelector(".taste-hint").textContent = tasteNotableHelp(v);
          tasteChanged("notable", "well-known people and places " + TASTE_NOTABLE.filter(function (o) { return o[0] === v; })[0][1].toLowerCase());
        }
        return;
      }
      if ((b = e.target.closest("[data-taste-toggle]"))) {
        var half = e.target.closest("[data-half]"), on = b.getAttribute("aria-checked") !== "true";
        if (half && (half.getAttribute("data-half") === "1") !== on) return;     // (the half already chosen)
        b.setAttribute("aria-checked", on ? "true" : "false");
        Array.prototype.forEach.call(b.querySelectorAll("[data-half]"), function (x) { x.setAttribute("aria-checked", (x.getAttribute("data-half") === "1") === on ? "true" : "false"); });
        slide(b);
        t.crossLists = on;
        tasteChanged("crossLists", on ? "cross-lists in picks" : "no cross-lists in picks");
        return;
      }
      if ((b = e.target.closest("[data-taste-remove]"))) {
        if (key === "learned") {
          var row = b.closest("[data-key]"), k = row.getAttribute("data-key"), nm = row.querySelector(".taste-learn-name").textContent;
          t.forget = Array.isArray(t.forget) ? t.forget : [];
          if (t.forget.indexOf(k) < 0) t.forget.push(k);
          sec.querySelector(".taste-learned-box").innerHTML = tasteLearned();
          tasteChanged(null, "forget " + nm);
          return;
        }
        var i = +b.closest(".taste-chip").getAttribute("data-i"), gone = (t[key] || [])[i];
        if (gone === undefined) return;
        t[key].splice(i, 1);
        tasteRedraw(sec, key);
        tasteChanged(null, TASTE_LISTS[key].off + tasteText(key, gone));
        return;
      }
      if ((b = e.target.closest("[data-taste-add]"))) {
        var f = sec.querySelector("[data-taste-input]"), open = !sec.querySelector(".taste-add").classList.contains("open");
        if (!open && f.value.trim()) tasteAdd(sec, key, f.value);      // ("Done" with a name typed: added)
        tasteField(sec, open);
      }
    });
    pane.addEventListener("keydown", function (e) {
      var f = e.target.closest && e.target.closest("[data-taste-input]");
      if (!f) return;
      var sec = f.closest("[data-taste]");
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        tasteAdd(sec, sec.getAttribute("data-taste"), f.value);
        f.value = "";
      } else if (e.key === "Escape") {
        e.preventDefault(); e.stopPropagation();     // (the field closes, not the panel)
        tasteField(sec, false);
        sec.querySelector("[data-taste-add]").focus({preventScroll: true});
      }
    });
  }
  window.addEventListener("pagehide", function () { if (tasteTab.timer) { clearTimeout(tasteTab.timer); tasteSave(); } });

  window.addEventListener("click", function (e) {
    // a tap outside the open panel closes it, and does nothing else (not the paper, link or button under it); a
    // control that was just redrawn is not "outside"
    if (appSheetOpen && e.target.isConnected && !appSheet.contains(e.target)) {
      e.preventDefault();
      e.stopPropagation();
      if (Date.now() - appSheetAt > 400) closeAppSheet();   // (not the click of the long press that opened it)
      return;
    }
    if (panelOpen && shell && e.target.isConnected && !shell.contains(e.target)) {
      e.preventDefault();
      e.stopPropagation();
      closePanel();
    }
  }, true);
  // Esc as the x of what is on top: a sheet, a panel; then (after a paper's own, which go first) the library's search,
  // then a message
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    if (appSheetOpen) { e.preventDefault(); closeAppSheet(); }
    else if (panelOpen) { e.preventDefault(); closePanel(); }
  });
  window.addEventListener("keydown", function (e) {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (shell && current === "app:library" && shell.querySelector("#app-bar").classList.contains("searching")) { e.preventDefault(); searching(false); return; }
    var t = document.getElementById("app-toast");
    if (t && t.classList.contains("open") && t.l2mAway) { e.preventDefault(); toastAway(); }
  });
  // Ctrl/Cmd+F in the Library: its own search (the field focused, its words selected if it is open already)
  document.addEventListener("keydown", function (e) {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || (e.key !== "f" && e.key !== "F")) return;
    if (current !== "app:library" || !shell || !src) return;       // (a paper has its own; Explore the browser's)
    e.preventDefault();
    if (appSheetOpen) closeAppSheet("jump");
    var f = shell.querySelector("#lib-q");
    if (shell.querySelector("#app-bar").classList.contains("searching")) { f.focus(); f.select(); }
    else searching(true);
  });

  var feedMathIn = null, libMathIn = null;
  function addMath(m) {                  // the glyphs and styles of formulas drawn into feed.json or library.json
    if (!m || !m.cache) return;
    var st = document.createElement("style");
    st.textContent = m.css || "";
    document.head.appendChild(st);
    var d = document.createElement("div");
    d.innerHTML = m.cache;
    if (d.firstChild) document.body.appendChild(d.firstChild);
  }
  function feedMath() {
    // (added again only when the formulas are new: a refresh with the same list adds no second copy of their styles)
    if (feed && feed.math && feed.math.cache && feedMathIn !== feed.math.cache) { feedMathIn = feed.math.cache; addMath(feed.math); }
    if (lib && lib.math && libMathIn !== lib.math.cache) { libMathIn = lib.math.cache; addMath(lib.math); }
  }
  // abstracts: out of sight until asked for; "Abstract" (its chevron turning) slides one open under it, and closes it
  var CHEVRON = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6.5 9.5 12 15l5.5-5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  // a list drawn afresh (a paper added, its conversion done, a refresh) keeps the abstracts that were open, open (at
  // once, no slide), and its place: nothing moves under the reader
  function openAbstracts(box) {
    var open = {};
    Array.prototype.forEach.call(box.querySelectorAll(".app-abs.open"), function (p) {
      var row = p.closest("[data-k]");
      if (row) open[row.getAttribute("data-k")] = 1;
    });
    return open;
  }
  function foldAbstracts(box, keepOpen) {
    var ps = Array.prototype.slice.call(box.querySelectorAll(".app-abs"));
    ps.forEach(function (p, i) {
      p.classList.add("shut");                                // (closed: not laid out at all, theme.css)
      var b = document.createElement("button");
      b.type = "button";
      b.className = "app-toggle";
      b.setAttribute("aria-expanded", "false");
      b.innerHTML = "<span>Abstract</span>" + CHEVRON;
      function toggle(want, instant) {
        var open = want === undefined ? !p.classList.contains("open") : want;
        if (open === p.classList.contains("open")) return;
        if (open) p.classList.remove("shut");                  // (laid out again before its height is asked)
        allAuthors(open, instant);
        if (instant) {                                         // (out of sight: no slide to watch)
          p.classList.toggle("open", open);
          p.classList.toggle("shut", !open);
          p.style.maxHeight = open ? "none" : "";
          b.setAttribute("aria-expanded", open ? "true" : "false");
          return;
        }
        p.style.maxHeight = p.scrollHeight + "px";            // from the height it has now...
        if (open) {
          p.classList.add("open");
          p.addEventListener("transitionend", function done(e) {
            if (e.propertyName !== "max-height") return;
            p.removeEventListener("transitionend", done);
            if (p.classList.contains("open")) p.style.maxHeight = "none";
          });
        } else {
          void p.offsetHeight;                                 // ...back to its first lines
          p.classList.remove("open");
          p.style.maxHeight = "";
          p.addEventListener("transitionend", function shut(e) {   // (closed and faded: no longer laid out)
            if (e.propertyName !== "visibility" && e.propertyName !== "max-height") return;
            p.removeEventListener("transitionend", shut);
            if (!p.classList.contains("open")) p.classList.add("shut");
          });
        }
        b.setAttribute("aria-expanded", open ? "true" : "false");
        foldState();
      }
      // every author while the abstract is open: the line's height slides as the abstract's does (same time, same curve)
      var au = p.closest("[data-k]"), auLine = au && au.querySelector(".lib-authors[data-all]");
      function allAuthors(open, instant) {
        if (!auLine) return;
        var h0 = auLine.offsetHeight;
        au.classList.toggle("au-open", open);
        if (instant) return;
        var h1 = auLine.offsetHeight;
        if (h0 === h1) return;
        auLine.style.height = h0 + "px";
        void auLine.offsetHeight;
        auLine.classList.toggle("au-leaving", !open);         // (closing: wrapped until it has shrunk, then "…")
        auLine.classList.add("au-sliding");
        auLine.style.height = h1 + "px";
        clearTimeout(auLine.l2mT);
        auLine.l2mT = setTimeout(function () { auLine.classList.remove("au-sliding", "au-leaving"); auLine.style.height = ""; }, 360);
      }
      b.addEventListener("click", function (e) { e.stopPropagation(); toggle(); });
      p.l2mToggle = toggle;
      p.addEventListener("click", function (e) {
        e.stopPropagation();                                   // not a tap on the paper's row
        if (window.getSelection && String(window.getSelection()).length) return;   // selecting text, not tapping
        toggle();
      });
      var foot = p.previousElementSibling;                     // (the button first: the abstract opens under it; in the
      if (foot && foot.classList.contains("lib-foot")) foot.insertBefore(b, foot.firstChild);   // library, on the buttons' line)
      else p.parentNode.insertBefore(b, p);
      var row = p.closest("[data-k]");
      if (keepOpen && row && keepOpen[row.getAttribute("data-k")]) toggle(true, true);
    });
    foldState();
  }
  // Explore's button for every abstract: open them all, or (all open) close them all. Those on screen slide; those
  // above it change at once, the list kept where it is (the row at the top of the screen stays in its place)
  function foldable() {
    var pe = main.querySelector('[data-pane="app:new"]');
    return pe ? Array.prototype.slice.call(pe.querySelectorAll(".app-abs:not(.short)")).filter(function (p) { return p.l2mToggle; }) : [];
  }
  function foldState() {
    var fb = shell && shell.querySelector("#app-fold");
    if (!fb) return;
    var ps = foldable(), all = ps.length > 0 && ps.every(function (p) { return p.classList.contains("open"); });
    var I = theme.icons || {};
    if (fb.l2mAll !== all) {
      fb.l2mAll = all;
      fb.innerHTML = all ? I.foldAll || "&minus;" : I.unfoldAll || "+";
      fb.setAttribute("aria-label", all ? "Collapse all abstracts" : "Expand all abstracts");
    }
    fb.disabled = !ps.length;
  }
  function foldAll() {
    var ps = foldable(), pe = main.querySelector('[data-pane="app:new"]');
    if (!ps.length || !pe) return;
    var open = !ps.every(function (p) { return p.classList.contains("open"); });
    var box = pe.getBoundingClientRect(), top = box.top + (parseFloat(getComputedStyle(root).getPropertyValue("--l2m-bar-h")) || 64);
    var rows = Array.prototype.slice.call(pe.querySelectorAll(".l2m-library > li")), anchor = null, at = 0;
    var places = ps.map(function (p) { return p.getBoundingClientRect(); });        // (all read, then all written)
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i].getBoundingClientRect();
      if (r.bottom > top) { anchor = rows[i]; at = r.top; break; }
    }
    ps.forEach(function (p, i) {
      var r = places[i], seen = r.bottom > top && r.top < box.bottom;
      p.l2mToggle(open, !seen || window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    });
    if (anchor) pe.scrollTop += anchor.getBoundingClientRect().top - at;
    foldState();
  }

  var ORDER = ["app:library", "app:new"];
  function track() {
    var t = main.querySelector(".app-track");
    if (!t || !t.querySelector("[data-pane]")) {        // (the page's own stand-in track has no panes to fill)
      main.innerHTML = '<div class="app-track">' + ORDER.map(function (k) {
        return '<section class="app-pane" data-pane="' + k + '"><div class="app-pane-in"></div></section>';
      }).join("") + "</div>";
      t = main.querySelector(".app-track");
      // the lists' own gestures (the swipe between them, the pull to refresh) may hold a touch's scrolling, so they are
      // heard here, on the lists alone: a paper's scrolling is never kept waiting for them
      t.addEventListener("touchmove", swipeMove, {passive: false});
      t.addEventListener("touchmove", pullMove, {passive: false});
    }
    return t;
  }
  function pane(k) { return track().querySelector('[data-pane="' + k + '"] .app-pane-in'); }
  function place(k, animate) {
    var t = track();
    t.style.transition = animate ? "transform 320ms cubic-bezier(0.2, 0.8, 0.2, 1)" : "none";
    t.style.transform = "translateX(" + (-50 * Math.max(0, ORDER.indexOf(k))) + "%)";
  }
  function showLists(k, animate) {
    var had = !!main.querySelector(".app-track [data-pane]");
    buildShell();
    root.classList.add("l2m-app-lists");
    setTab(k.slice(4));
    document.title = k === "app:new" ? "Explore" : (lib && lib.name) || "Epsilon";
    if (!had || !animate) {
      // (the list not shown drawn in the next idle moment, not before this one is on the screen; and at once, should it
      // be wanted first: its tab, a swipe)
      if (src) { renderLibrary(); if (k === "app:new") renderNew(); else renderNewSoon(); } else showConnect();
    }
    if (k === "app:new") ensureNew();
    place(k, animate && had);
    if (animate && had) follow(340);        // the pinned date comes and goes with the slide
    else pinned.apply();
  }
  // where each paper sat in the library list, so a new order can slide into place (not jump)
  var libTops = null;
  // where each row sat (by its key, relative to its list's top): a new order then slides into place, and rows new to
  // the list fade in where they belong (the same in Library and in New)
  function measureRows(box) {
    if (!box) return null;
    var top = box.getBoundingClientRect().top, m = {}, n = 0;
    Array.prototype.forEach.call(box.querySelectorAll("[data-k]"), function (el) { m[el.getAttribute("data-k")] = el.getBoundingClientRect().top - top; n++; });
    return n ? m : null;
  }
  function measureLibrary() { return measureRows(main.querySelector('[data-pane="app:library"] .app-pane-in')); }
  // rows leaving a list as it is drawn afresh (another folder chosen, a paper gone): a copy of each stays where it was
  // and fades out, as the new ones fade in (they would otherwise just vanish)
  function leavingRows(box) {
    if (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
    var top = box.getBoundingClientRect().top, rows = {};
    Array.prototype.forEach.call(box.querySelectorAll(".lib-rows > li[data-k], .lib-head[data-k]"), function (li) {
      var r = li.getBoundingClientRect();
      if (r.bottom < -200 || r.top > window.innerHeight + 200) return;      // (only those in sight, or nearly)
      rows[li.getAttribute("data-k")] = {el: li.cloneNode(true), top: r.top - top, left: r.left, width: r.width};
    });
    return {rows: rows, top: top};
  }
  function fadeLeaving(box, was) {
    if (!was) return;
    var now = box.getBoundingClientRect(), dy = was.top - now.top, ghosts = [], stat = null;
    Object.keys(was.rows).forEach(function (k) {
      var q = '[data-k="' + (window.CSS && CSS.escape ? CSS.escape(k) : k) + '"]';
      if (box.querySelector(".lib-rows > li" + q + ", .lib-head" + q)) return;
      var r = was.rows[k], ol = document.createElement(r.el.tagName === "LI" ? "ol" : "div");   // (a row in a list; a header alone)
      ol.className = r.el.tagName === "LI" ? "l2m-library lib-rows lib-ghost" : "lib-ghost";
      ol.setAttribute("aria-hidden", "true");
      ol.style.cssText = "position:absolute;margin:0;pointer-events:none;z-index:0;top:" + (r.top + dy) + "px;left:" + (r.left - now.left) +
        "px;width:" + r.width + "px;transition:opacity 200ms ease;";
      ol.appendChild(r.el);
      if (stat === null) { stat = getComputedStyle(box).position === "static"; if (stat) box.style.position = "relative"; }
      box.appendChild(ol);
      ghosts.push(ol);
    });
    if (!ghosts.length) return;
    void box.offsetWidth;                           // (all in at once, then all fading: one layout, not one a row)
    ghosts.forEach(function (ol) { ol.style.opacity = "0"; setTimeout(function () { ol.remove(); }, 240); });
  }
  function slideRows(box, before, scroller) {
    if (!before) return;
    var top = box.getBoundingClientRect().top, rows = [];
    Array.prototype.forEach.call(box.querySelectorAll("[data-k]"), function (el) {
      var pos = getComputedStyle(el).position;                            // (read all first, then written: no restyle a row)
      rows.push({el: el, was: before[el.getAttribute("data-k")], now: el.getBoundingClientRect().top - top,
                 stat: pos === "static", stuck: pos === "sticky"});
    });
    // scrolled down a list: what is on the screen stays there (rows arriving above come in out of sight); told by a row,
    // not by a day's header: stuck under the bar, it is where it was whatever moved
    var shift = 0;
    if (scroller && scroller.scrollTop > 40) {
      var y = scroller.scrollTop, anchor = null;
      rows.forEach(function (r) { if (!r.stuck && r.was !== undefined && r.was >= y - 1 && (!anchor || r.was < anchor.was)) anchor = r; });
      if (anchor) { shift = anchor.now - anchor.was; scroller.scrollTop = y + shift; }
      if (shift) {
        top = box.getBoundingClientRect().top;
        rows.forEach(function (r) { if (r.stuck) r.now = r.el.getBoundingClientRect().top - top; });
      }
    }
    if (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    var moved = [], fresh = [];
    rows.forEach(function (r) {
      if (r.was === undefined) {
        r.el.style.transition = "none"; r.el.style.opacity = "0"; r.el.style.transform = "translateY(-14px)";
        fresh.push(r.el);
        return;
      }
      var d = r.was - r.now + shift;
      if (Math.abs(d) < 1) return;
      r.el.style.transition = "none";
      r.el.style.transform = "translateY(" + d + "px)";
      if (r.stat) r.el.style.position = "relative";
      r.el.style.zIndex = d > 0 ? "1" : "";          // one rising passes over the others
      moved.push(r.el);
    });
    if (!moved.length && !fresh.length) return;
    void box.offsetWidth;
    // coming back from a paper: wait for the page to have slid in, then let the order move
    var wait = root.classList.contains("l2m-in-back") || root.classList.contains("l2m-vt-back") ? 380 : 30;
    setTimeout(function () {
      moved.forEach(function (el) {
        el.style.transition = "transform 520ms cubic-bezier(0.2, 0.8, 0.2, 1)";
        el.style.transform = "";
      });
      fresh.forEach(function (el, i) {             // the new ones come in one after another, as the others make room
        var delay = 140 + Math.min(i, 8) * 45;
        el.style.transition = "opacity 380ms ease " + delay + "ms, transform 520ms cubic-bezier(0.2, 0.8, 0.2, 1) " + delay + "ms";
        el.style.opacity = ""; el.style.transform = "";
      });
      setTimeout(function () {
        moved.concat(fresh).forEach(function (el) { el.style.transition = el.style.position = el.style.zIndex = ""; });
      }, 1100);
    }, wait);
  }
  var NEW_DAYS = 30;
  function isNewPaper(x, read) {
    var k = keyOf(x), t = Date.parse(x.added || "");
    return x.status === "ok" && !read[k] && !(reading[k] && reading[k].at) && t > Date.now() - NEW_DAYS * 864e5;
  }
  function confirmOpen(c, on) {
    c.classList.toggle("open", on);
    c.setAttribute("aria-hidden", on ? "false" : "true");
    Array.prototype.forEach.call(c.querySelectorAll("button"), function (x) { x.tabIndex = on ? 0 : -1; });
  }
  // 1. papers the converter could not read: said once, as soon as the app learns of it (whichever device added them)
  function tellFailures() {
    if (!lib || !lib.papers) return;
    var told = store("told") || {}, fresh = [], first = !store("toldInit");
    lib.papers.forEach(function (x) {
      var k = keyOf(x), mark = x.converted || x.added || "";
      if (x.status !== "failed" || told[k] === mark) return;
      told[k] = mark;
      if (!first) fresh.push(x);
    });
    store("told", told);
    store("toldInit", true);
    fresh.forEach(function (x, i) {
      setTimeout(function () {
        toast("Could not convert <em>" + esc(x.title || keyOf(x)) + "</em>: " + esc(x.error || "the converter failed") + ".", 9000);
      }, i * 9500);
    });
  }
  function renderLibrary() {
    var box = pane("app:library");
    var wasOpen = openAbstracts(box), wasAt = box.parentNode.scrollTop;
    var chipsWere = box.querySelector(".lib-folders"), chipsAt = chipsWere ? chipsWere.scrollLeft : 0;   // (the chips' scroll kept)
    var leaving = leavingRows(box);
    var before = measureLibrary() || libTops;
    libTops = null;
    feedMath();
    var rm = removing(), I = theme.icons || {};
    var read = store("opened") || {};
    var papers = ((lib && lib.papers) || []).filter(function (x) { return !rm[keyOf(x)]; }), p = pending(), off = offlineSet();
    // the papers read last first; a paper added and not opened yet (on any device), marked new, is placed as though
    // it was opened when it was added, so papers opened since go above it; then the others, newest added first (the
    // index's own order)
    var fresh = function (x) { return isNewPaper(x, read); };
    var when = function (x) { return read[keyOf(x)] || (fresh(x) ? Date.parse(x.added) || 0 : 0); };
    papers = papers.map(function (x, i) { return [x, i, when(x)]; }).sort(function (a, b) {
      return b[2] - a[2] || a[1] - b[1];
    }).map(function (a) { return a[0]; });
    var waiting = Object.keys(p).filter(function (k) {
      return !papers.some(function (x) { return keyOf(x) === k && x.converted && Date.parse(x.converted) >= p[k].since - 60000; });
    });
    // the folders (once there is one): chips over the list, All, each folder, Unfiled; the one chosen shows its papers
    var flist = folderList(), view = libView;
    var counts = {all: 0, none: 0, archive: 0};
    papers.forEach(function (x) {
      var k = keyOf(x), f = folderOf(k), a = isArchived(k);
      if (f) counts[f] = (counts[f] || 0) + 1;
      if (a) counts.archive++; else { counts.all++; if (!f) counts.none++; }
    });
    var chipsOn = flist.length || counts.archive;
    if (!chipsOn || (view !== "all" && view !== (flist.length ? "none" : "") && view !== "archive" && !(folders[view] && !folders[view].gone))) view = "all";
    // (an archived paper: in its folder, under Archive, not in All or Unfiled)
    if (lib && lib.papers && lib.papers.length) store("libView", view);       // (not before the papers are known)
    function inView(k) {
      var f = folderOf(k), a = isArchived(k);
      return view === "archive" ? a : view === "all" ? !a : view === "none" ? !f && !a : f === view;
    }
    // (drawn first as they were chosen, then the choice moved: the chips fade between the two)
    var shownView = chipsWere && libChipsView != null ? libChipsView : view;
    function chip(id, name, isFolder) {
      return '<button type="button" class="app-chip lib-folder" role="tab" aria-selected="' + (shownView === id) + '" data-view="' + esc(id) + '"' +
        (isFolder ? " data-folder-chip" : "") + ">" + esc(name) + " <span>" + (counts[id] || 0) + "</span></button>";
    }
    var chips = chipsOn ? '<div class="lib-folders" role="tablist" aria-label="Folders">' + chip("all", "All") +
      flist.map(function (f) { return chip(f.id, f.name, true); }).join("") + (flist.length ? chip("none", "Unfiled") : "") +
      '<button type="button" class="app-chip lib-folder lib-folder-add" data-folder-add aria-label="New folder">+</button>' +
      chip("archive", "Archive") + "</div>" : "";
    papers = papers.filter(function (x) { return inView(keyOf(x)); });
    waiting = waiting.filter(inView);
    function row(x) {
      var k = keyOf(x), meta = [];
      // (as in Explore: the category, then the arXiv number as a link to it, then INSPIRE)
      if (x.arxiv) meta.push((x.arxiv.primary ? esc(x.arxiv.primary) + " &middot; " : "") +
                             '<a class="app-ext" href="https://arxiv.org/abs/' + encodeURIComponent(x.arxiv.id).replace(/%2F/g, "/") + '" target="_blank" rel="noopener" aria-label="' +
                             esc(x.arxiv.id) + ' on arXiv">' + esc(x.arxiv.id) + "</a>" + inspireLink(x.arxiv.id, x.arxiv.categories || [x.arxiv.primary]));
      else if (x.kind === "draft") meta.push("your draft");
      else if (x.kind === "note") meta.push("note");
      if (x.status === "failed") meta.push('<span class="app-bad">could not be converted</span>');
      var mc = markCounts[k];
      if (mc && mc.n > 0) meta.push('<span class="lib-marks">' + mc.n + (mc.n === 1 ? " mark" : " marks") +
                                    (mc.w ? " &middot; " + mc.w + (mc.w === 1 ? " note" : " notes") : "") + "</span>");
      var fk = folderOf(k);
      var hay = (x.title + " " + (x.authors || []).join(" ") + " " + (x.arxiv ? x.arxiv.id : "") + " " + (fk ? folders[fk].name : "")).toLowerCase();
      // the title the row's whole width (a new paper's tag before it); the buttons on the last line, after "Abstract"
      var acts = '<span class="lib-acts">' +
        (x.status !== "failed" ? '<button type="button" class="bar-btn app-pin" data-pin="' + esc(k) + '" aria-pressed="' + isPinned(k) +
          '" aria-label="' + (isPinned(k) ? "Pinned; tap to unpin" : "Pin to the top") + '">' + (isPinned(k) ? I.pinned || I.pin || "&#9733;" : I.pin || "&#9734;") + "</button>" : "") +
        '<button type="button" class="bar-btn app-archive" data-archive="' + esc(k) + '" aria-pressed="' + isArchived(k) +
          '" aria-label="' + (isArchived(k) ? "Archived; tap to bring it back" : "Archive") + '">' + (isArchived(k) ? I.unarchive || "&uarr;" : I.archive || "&darr;") + "</button>" +
        (window.caches && x.status !== "failed" ? '<button type="button" class="bar-btn app-offline" data-offline="' + esc(k) + '" aria-pressed="' + !!off[k] +
          '" aria-label="' + (off[k] ? "Saved on this device; tap to remove the copy" : "Keep offline") + '">' + (off[k] ? I.offlineDone || "&#10003;" : I.offline || "&darr;") + "</button>" : "") +
        (src && (src.run || src.putJSON) ? '<button type="button" class="bar-btn app-more" data-more="' + esc(k) + '" aria-label="Folder' + (src.run ? ", or remove" : "") + '">' + (I.more || "&hellip;") + "</button>" : "") +
        "</span>";
      return '<li data-k="' + esc(k) + '" data-hay="' + esc(hay) + '"' + (isArchived(k) ? " data-archived" : "") + '><div class="app-lib-row lib-flow">' +
        '<div class="app-lib-text" data-p="' + esc(k) + '">' +
        '<a class="lib-title" href="?p=' + encodeURIComponent(k) + '" data-p="' + esc(k) + '">' + (fresh(x) ? '<span class="app-new-tag">New</span>' : "") +
        (x.titleHtml || esc(x.title || k)) + "</a>" +
        // the authors on one line (cut short with an ellipsis), the rest (arXiv number, category, INSPIRE, marks) under them
        ((x.authors || []).length ? authorsSpan(x.authors) : "") +
        (meta.length ? '<span class="lib-meta">' + meta.join(" &middot; ") + "</span>" : "") + "</div>" +
        '</div><div class="lib-foot">' + acts + "</div>" + (x.abstractHtml ? '<p class="app-abs">' + x.abstractHtml + "</p>" : "") +
        '<div class="app-confirm" aria-hidden="true"><div class="app-confirm-in"><span class="app-confirm-q">Remove it from the library?</span>' +
        '<span class="app-confirm-acts"><button type="button" class="app-pill" data-remove-no tabindex="-1">Keep</button>' +
        '<button type="button" class="app-pill app-danger" data-remove-yes="' + esc(k) + '" tabindex="-1">Remove</button></span></div></div></li>';
    }
    var pinnedRows = papers.filter(function (x) { return isPinned(keyOf(x)); }).map(row).join("");
    var items = papers.filter(function (x) { return !isPinned(keyOf(x)); }).map(row).join("");
    var known = {};
    ((feed && feed.items) || []).forEach(function (i) { known[arxivKey(i.id)] = i; });
    var converting = waiting.map(function (k) {
      var f = known[k], mins = Math.max(0, Math.round((Date.now() - p[k].since) / 60000));
      return '<li class="app-pending"><span class="lib-title">' + (f ? f.titleHtml || esc(f.title) : "arXiv:" + esc(p[k].id)) + "</span>" +
        (f ? '<span class="lib-authors">' + esc(authorsLine(f.authors)) + "</span>" : "") +
        '<span class="lib-meta">Converting on GitHub &middot; ' + (mins < 1 ? "just started" : mins + " min so far") + ", usually 2&ndash;4 minutes</span>" +
        '<div class="app-progress indet"><span></span></div></li>';
    }).join("");
    // pinned papers first, under their own header; the rest under theirs (headers only once something is pinned)
    var rest = converting + items;
    var lists = pinnedRows ?
      '<p class="app-day lib-head" data-k="h:pinned">Pinned</p><ol class="l2m-library lib-rows" id="lib-pinned">' + pinnedRows + "</ol>" +
      (rest ? '<p class="app-day lib-head" data-k="h:rest">Recent</p><ol class="l2m-library lib-rows" id="lib-list">' + rest + "</ol>" : "") :
      '<ol class="l2m-library lib-rows" id="lib-list">' + rest + "</ol>";
    box.innerHTML = chips + (papers.length || converting ? lists : view !== "all" ?
                       '<p class="app-note">' + (view === "none" ? "Every paper is in a folder." : view === "archive" ? "Nothing archived." : "Nothing here yet; move papers in with &hellip; beside them.") + "</p>" :
                       '<p class="app-note">No papers yet.' + (src && src.run ? ' Find some in <a href="?v=new" data-go="new">New</a>.' : "") + "</p>");
    Array.prototype.forEach.call(box.querySelectorAll("[data-view]"), function (b) {
      b.addEventListener("click", function () {
        showFolder(b.getAttribute("data-view"));
      });
      chipDrag(b, b.getAttribute("data-view"), !b.hasAttribute("data-folder-chip"));   // (All, Unfiled: about their place)
    });
    var fadd = box.querySelector("[data-folder-add]");
    if (fadd) fadd.addEventListener("click", newFolderSheet);
    var frow = box.querySelector(".lib-folders");
    if (frow && chipsAt) frow.scrollLeft = chipsAt;
    if (frow && shownView !== view) {
      void frow.offsetWidth;
      Array.prototype.forEach.call(frow.querySelectorAll("[data-view]"), function (c) { c.setAttribute("aria-selected", c.getAttribute("data-view") === view ? "true" : "false"); });
    }
    libChipsView = frow ? view : null;
    var fsel = box.querySelector('.lib-folder[aria-selected="true"]');         // the chosen chip in sight
    if (fsel && fsel.offsetLeft + fsel.offsetWidth > fsel.parentNode.clientWidth) fsel.parentNode.scrollLeft = fsel.offsetLeft - 18;
    foldAbstracts(box, wasOpen);               // (before the rows are measured: the "Abstract" buttons take room)
    if (box.parentNode.scrollTop !== wasAt) box.parentNode.scrollTop = wasAt;
    slideRows(box, before, box.parentNode);
    fadeLeaving(box, leaving);
    Array.prototype.forEach.call(box.querySelectorAll("[data-pin]"), function (b) {
      b.addEventListener("click", function () { togglePin(b.getAttribute("data-pin")); });
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-archive]"), function (b) {
      b.addEventListener("click", function () { toggleArchive(b.getAttribute("data-archive")); });
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-more]"), function (b) {
      b.addEventListener("click", function () { paperSheet(b.getAttribute("data-more")); });
    });
    ((lib && lib.papers) || []).forEach(function (x) {       // saved papers with a newer version: saved again
      var k = keyOf(x);
      if (updating[k]) paintOffline(k); else if (staleOffline(x, off)) refreshOffline(x, true);
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-offline]"), function (b) {
      b.addEventListener("click", function () {
        var k = b.getAttribute("data-offline"), on = b.getAttribute("aria-pressed") !== "true";
        var entry = ((lib && lib.papers) || []).filter(function (x) { return keyOf(x) === k; })[0];
        b.disabled = true;
        b.classList.add("app-busy-btn");
        b.innerHTML = SPIN;
        keepOffline(entry, on).then(function () {
          toast(on ? "Saved <em>" + esc(entry.title) + "</em> for reading offline." : "The offline copy is removed.");
        }, function (e) {
          toast("Couldn’t save <em>" + esc(entry.title) + "</em>: " + (e.full ? "out of storage space." :
                navigator.onLine === false || e instanceof TypeError ? "you’re offline." : esc(e.message) + "."), 7000);
        }).then(function () {
          if (isPage(current)) renderLibrary();
        });
      });
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-remove-no]"), function (b) {
      b.addEventListener("click", function () { confirmOpen(b.closest(".app-confirm"), false); });
    });
    Array.prototype.forEach.call(box.querySelectorAll("[data-remove-yes]"), function (b) {
      b.addEventListener("click", function () { removePaper(b.getAttribute("data-remove-yes"), b); });
    });
    filterLibrary();
    listenJoin("app:library");
  }

  var daysShown = 1, fetchingDay = null;      // New shows the latest day, and more on request
  // and every day announced since Explore was last looked at on this device (back after two days: both of them)
  var seenFrom = null, unseenIn = false;
  function feedSeen() {
    if (current !== "app:new" || !feed || !feed.items || !feed.items.length) return;
    if (seenFrom === null) seenFrom = store("feedSeen") || "";      // (what was seen before, kept for this visit)
    var newest = feed.items.reduce(function (m, i) { return i.announced > m ? i.announced : m; }, "");
    if (newest && store("feedSeen") !== newest) store("feedSeen", newest);
  }
  // a list's section header (a day in New; Pinned / Recent in Library) passing under the bar joins it: the bar
  // draws it, as one glass block with the shadow under it
  function listenJoin(k) {
    var paneEl = pane(k).parentNode;
    if (!paneEl.l2mJoin) { paneEl.l2mJoin = true; paneEl.addEventListener("scroll", function () { requestAnimationFrame(function () { joinBar(k); }); }, {passive: true}); }
    joinBar(k);
  }
  function joinBar(k) {
    if (!shell || !isPage(current)) return;
    var box = pane(k), paneEl = box.parentNode;
    // a header is pinned while its rows pass under the bar: judged from its list (the header's own position is
    // not exact on every phone: the bar's height there includes the notch, in fractions of pixels)
    var barH = parseFloat(getComputedStyle(root).getPropertyValue("--l2m-bar-h")) || shell.querySelector("#app-bar").getBoundingClientRect().height;
    var days = Array.prototype.slice.call(box.querySelectorAll(".app-day")).filter(function (d) { return !d.hidden; }), cur = -1, nat = [];
    days.forEach(function (d, i) {
      var list = d.nextElementSibling;
      nat[i] = list ? list.getBoundingClientRect().top - d.offsetHeight : Infinity;
      var passed = paneEl.scrollTop > 0 && nat[i] <= barH + 0.5;
      d.classList.toggle("stuck", passed);            // passed headers are drawn by the bar, not the list
      if (passed) cur = i;
    });
    // (a panel open, the bar takes no header in: the panel stands right under the bar, whatever the list behind does;
    // the bar shrinks as the panel rolls down behind it, and grows again as it rolls back up)
    var bar = shell.querySelector("#app-bar"), row = bar.querySelector(".app-bar-day"), on = cur >= 0 && current === k && !panelOpen;
    // where the header's words stand, as they would with this list in view (the list may be sliding sideways)
    var textX = 0;
    if (cur >= 0) {
      var rg0 = document.createRange(); rg0.selectNodeContents(days[cur]);
      textX = rg0.getBoundingClientRect().left - paneEl.getBoundingClientRect().left + main.getBoundingClientRect().left - row.getBoundingClientRect().left;
    }
    pinned.days[k] = cur >= 0 ? {h: days[cur].offsetHeight, text: days[cur].textContent, op: 1, x: textX} : null;
    if (current !== k || (sw && sw.dir === "x") || pinned.following) return;   // a move between the tabs draws it meanwhile
    bar.classList.toggle("joined", on);
    if (on) {
      var d = days[cur], h = d.offsetHeight;
      row.style.height = h + "px";              // the bar grows down to take the header in (animated)
      if (shell.style.getPropertyValue("--l2m-join-h") !== h + "px") shell.style.setProperty("--l2m-join-h", h + "px");   // a panel closes onto the bar with its header
      if (row.textContent !== d.textContent) row.innerHTML = "<span>" + esc(d.textContent) + "</span>";
      // the words exactly over where they stand in the list (whatever the phone's insets and widths)
      if (textX >= 0 && textX < 400) row.style.paddingLeft = textX.toFixed(2) + "px";
      // scroll-linked crossfade: the header fades out as the next one comes up under it, and a new one fades in
      var span = h, out = 1, inn = 1;
      if (cur + 1 < days.length) out = Math.max(0, Math.min(1, (nat[cur + 1] - barH) / span));   // the next header coming up
      if (cur > 0) inn = Math.max(0, Math.min(1, (barH - nat[cur]) / span));                      // this header just arrived
      var op = Math.min(out, inn);
      pinned.days[k].op = op;
      row.style.opacity = String(op);
      // it drifts up as it leaves and rises into place as it arrives, as if the next one pushes it out
      row.style.transform = "translateY(" + (out < 1 ? -(1 - out) * 6 : (1 - inn) * 6) + "px)";
      if (!bar.classList.contains("settled")) { clearTimeout(joinBar.t); joinBar.t = setTimeout(function () { if (bar.classList.contains("joined")) bar.classList.add("settled"); }, 230); }
    } else {
      clearTimeout(joinBar.t);
      bar.classList.remove("settled");
      row.style.height = "";                   // back to the bar alone; the header fades as it goes
      if (shell.style.getPropertyValue("--l2m-join-h") !== "0px") shell.style.setProperty("--l2m-join-h", "0px");
      row.style.paddingLeft = "";
      row.style.opacity = "";
      row.style.transform = "";
    }
  }
  // ---------------------------------------------------------------- Explore's status: how far the day's papers and picks
  // are (docs/picks-design.md, S1-S6): a line above the deck while something is still to come, and the sheet it opens
  var fitStat = {wrap: null, t: null};
  function weekday(day) { return new Date(day + "T12:00:00Z").toLocaleDateString("en-US", {weekday: "long", timeZone: "UTC"}); }   // (in an English sentence)
  function clock(ms) { return new Date(ms).toLocaleTimeString(undefined, {hour: "numeric", minute: "2-digit"}); }
  function expectedDay() {                            // the day arXiv's last announcement lists: {at (with its half hour), day}
    var at = lastAnnouncement(new Date());
    return at ? {at: at, day: new Date(at).toISOString().slice(0, 10)} : null;    // (20:30 Eastern: past midnight in UTC)
  }
  function feedDay() { return ((feed && feed.items) || []).reduce(function (m, i) { return i.announced > m ? i.announced : m; }, ""); }
  function picksDayOf(day) { return ((picks && picks.days) || []).filter(function (d) { return d.day === day; })[0] || null; }
  function picksOpen() {                              // the newest day's picks are missing or unfinished
    var day = feedDay(), P = picksDayOf(day);
    return !!(picks && day && (!P || P.complete === false));
  }
  function fitState() {                               // S1: {s: 1-5, text, bar: 0 to 1, null (no amount) or undefined (none)}, or null
    if (feedCheck) return feedCheck.part === "picks" ? {s: 2, text: "Choosing your picks…", bar: feedCheck.p} : {s: 1, text: "Checking arXiv…", bar: feedCheck.p};
    if (!feed) return null;
    var day = feedDay(), ex = expectedDay(), P = picksDayOf(day);
    if (ex && day < ex.day) return {s: 3, text: weekday(ex.day) + "’s papers are not in yet"};
    if (!picksOpen()) return null;
    if (!P) return {s: 4, text: weekday(day) + "’s picks are not ready yet"};
    if (!P.inspire) return {s: 5, text: "Waiting for INSPIRE"};
    return {s: 5, text: "Waiting for INSPIRE · " + P.inspire[0] + " of " + P.inspire[1] + " papers", bar: P.inspire[0] / P.inspire[1]};
  }
  // a bar set to F (0 to 1; null: running without an amount; undefined: none)
  function fitBar(el, f, label) {
    var b = el.querySelector(".app-progress");
    if (f === undefined) { if (b) b.remove(); return; }
    if (!b) {
      b = document.createElement("span");
      b.className = "app-progress fs-bar"; b.setAttribute("role", "progressbar");
      b.innerHTML = "<span></span>";
      b.firstChild.style.transform = "translateX(-100%)";
      el.appendChild(b);
      void b.offsetWidth;
    }
    b.setAttribute("aria-label", label);
    b.classList.toggle("indet", f === null);
    if (f === null) { b.removeAttribute("aria-valuenow"); b.firstChild.style.transform = ""; return; }
    var v = Math.round(100 * Math.max(0, Math.min(1, f)));
    b.setAttribute("aria-valuemin", 0); b.setAttribute("aria-valuemax", 100); b.setAttribute("aria-valuenow", v);
    b.firstChild.style.transform = "translateX(" + (v - 100) + "%)";
  }
  function fitStatMount(box) {
    var w = fitStat.wrap, first = !w;
    if (first) {
      w = fitStat.wrap = document.createElement("div");
      w.className = "fs-wrap";
      w.innerHTML = '<div class="fs-in"></div>';
      w.addEventListener("click", function (e) { if (e.target.closest("#fit-status")) openFitStat(); });
    }
    if (box.firstChild !== w) box.insertBefore(w, box.firstChild);
    fitStatDraw(first);
  }
  function fitStatDraw(still) {                       // S2: the line as it is now (still: there at once, as Explore is first drawn)
    fitStatSteps();
    var w = fitStat.wrap;
    if (!w || !w.isConnected) return;
    var st = fitState(), inn = w.firstChild, b = inn.firstChild, open = w.classList.contains("open");
    if (st) {
      clearTimeout(fitStat.t);
      if (!b) {
        inn.innerHTML = '<button type="button" id="fit-status" class="fs-line"><span class="fs-row"><span class="fs-text"></span>' +
          '<span class="fs-more">Details</span></span></button>';
        b = inn.firstChild;
      }
      b.inert = false;
      if (b.getAttribute("data-state") !== String(st.s)) b.setAttribute("data-state", st.s);
      var tx = b.querySelector(".fs-text");
      if (tx.textContent !== st.text) tx.textContent = st.text;
      fitBar(b, st.bar, st.text);
    }
    if (!!st === open) return;
    // read further down, the line comes or goes above the screen: at once, and what is read stays where it is
    var pe = w.closest(".app-pane"), away = pe && pe.scrollTop > w.offsetTop + 60, next = w.nextElementSibling;
    var y0 = away && next ? next.getBoundingClientRect().top : 0;
    if (still || away) w.classList.add("no-anim");
    w.classList.toggle("open", !!st);
    if (away && next) pe.scrollTop += next.getBoundingClientRect().top - y0;      // (renderNew's rows: by slideRows)
    if (still || away) { void w.offsetHeight; w.classList.remove("no-anim"); }
    if (!st && b) {
      b.inert = true;
      fitStat.t = setTimeout(function () { inn.innerHTML = ""; }, still || away || pickReduced() ? 0 : PICK_MOVE + 40);
    }
  }
  // S5: the sheet: arXiv's list, INSPIRE's records, the picks, each with how far it is; it changes as they do
  function fitSteps() {
    var day = feedDay(), ex = expectedDay(), late = !!(ex && day < ex.day), P = late ? null : picksDayOf(day), c = feedCheck, out = [];
    var n = ((feed && feed.items) || []).filter(function (i) { return i.announced === day; }).length, k = P ? (P.picks || []).length : 0;
    var at = ex ? ex.at : Date.parse(day + "T01:30:00Z");
    if (c && c.part === "arxiv") out.push({k: "arxiv", m: "now", run: true, t: "Being read now.", bar: c.p === null ? null : c.p / 0.6});
    else if (late) out.push({k: "arxiv", m: "wait", t: "Not posted yet. arXiv posts around " + clock(at - 1800000) + "; on some holidays it does not."});
    else out.push({k: "arxiv", m: "done", t: n + (n === 1 ? " new paper" : " new papers") + (feed && feed.checked ? ", in since " + clock(Date.parse(feed.checked)) : "") + "."});
    var usual = " Your picks are chosen by each paper’s references and authors, which come from INSPIRE. Most days it has nearly all by " +
      clock(Date.parse((ex ? ex.day : day) + "T08:30:00Z")) + "; some days it takes longer.";
    if (!P) out.push({k: "inspire", m: "wait", t: "Looked up once arXiv’s list is in."});
    else if (P.complete === false) out.push({k: "inspire", m: "now", bar: P.inspire ? P.inspire[0] / P.inspire[1] : undefined,
      t: (P.inspire ? P.inspire[0] + " of " + P.inspire[1] + " papers, cross-lists included." : "Not all of the papers yet.") + usual});
    else out.push({k: "inspire", m: "done", t: P.inspire ? P.inspire[0] + " of " + P.inspire[1] + " papers." : "The papers are in."});
    if (c && c.part === "picks") out.push({k: "picks", m: "now", run: true, t: "Being chosen now.", bar: c.p === null ? null : (c.p - 0.6) / 0.4});
    else if (!P) out.push({k: "picks", m: "wait", t: "Chosen a minute or two after arXiv’s list is in."});
    else if (P.complete === false) out.push({k: "picks", m: "now", t: (k ? k + " so far." : "Nothing strong so far.") + " More are added as INSPIRE gets papers, until it has " +
      (P.inspire ? Math.ceil(0.8 * P.inspire[1] - 1e-9) + " of them" : "most of them") + ", or " + clock(at + 16 * 3600000) + " at the latest."});
    else out.push({k: "picks", m: "done", t: k + (k === 1 ? " pick." : " picks.")});
    return {day: late ? ex.day : day, steps: out};
  }
  var FIT_NAMES = {arxiv: "arXiv’s list", inspire: "INSPIRE’s records", picks: "Your picks"};
  function fitStatSheet() {                           // the sheet's steps, if it is the sheet that is open
    return (appSheetOpen && appSheet && appSheet.querySelector(".fs-steps")) || null;
  }
  function fitTitle(day) { return new Date(day + "T12:00:00Z").toLocaleDateString(undefined, {weekday: "long", day: "numeric", month: "long", timeZone: "UTC"}); }
  function openFitStat() {
    var f = fitSteps();
    if (!f.day) return;
    openAppSheet(esc(fitTitle(f.day)), '<div class="fs-steps">' + f.steps.map(function (x) {
      return '<div class="fs-step" data-step="' + x.k + '"><span class="fs-mark" aria-hidden="true"></span><div class="fs-what"><span class="fs-name">' +
        FIT_NAMES[x.k] + '</span><span class="fs-said"></span></div></div>';
    }).join("") + "</div>" + (src && src.run ? '<p class="app-sheet-acts"><button type="button" class="app-pill" data-fs-check>Check again</button></p>' : ""),
    function (body) {
      var b = body.querySelector("[data-fs-check]");
      if (b) b.addEventListener("click", function () { checkFeed(); });
    });
    fitStatSteps(true);
  }
  function fitStatSteps(first) {
    var box = fitStatSheet();
    if (!box) return;
    var f = fitSteps(), I = theme.icons || {}, h0 = box.offsetHeight;
    var ti = appSheet.querySelector(".sheet-title"), name = fitTitle(f.day);
    if (ti.textContent !== name) { ti.textContent = name; appSheet.setAttribute("aria-label", name); }
    f.steps.forEach(function (x) {
      var el = box.querySelector('[data-step="' + x.k + '"]'), m = el.querySelector(".fs-mark"), said = el.querySelector(".fs-said");
      var look = x.m + (x.run ? "-run" : "");
      if (el.l2mLook !== look) {
        el.l2mLook = look;
        el.setAttribute("data-mark", x.m);
        m.innerHTML = x.m === "done" ? I.check || "&#10003;" : x.run ? SPIN : x.m === "now" ? PICK_LATER : '<span class="fs-ring"></span>';
      }
      if (said.textContent !== x.t) said.textContent = x.t;
      fitBar(el.querySelector(".fs-what"), x.bar, FIT_NAMES[x.k]);
    });
    var b = appSheet.querySelector("[data-fs-check]");
    if (b) { b.disabled = !!feedCheck; b.textContent = feedCheck ? "Checking…" : "Check again"; }
    if (first || pickReduced()) return;
    clearTimeout(box.l2mT);                           // (its sentences longer or shorter: its height follows, sliding)
    box.style.height = "";
    var h1 = box.offsetHeight;
    if (Math.abs(h1 - h0) < 1) return;
    box.style.height = h0 + "px"; void box.offsetHeight; box.style.height = h1 + "px";
    box.l2mT = setTimeout(function () { box.style.height = ""; }, PICK_MOVE + 30);
  }

  // ---------------------------------------------------------------- daily picks: the deck at the top of Explore and
  // the fit marks in its rows (docs/picks-design.md, D1–D12, E1–E4)
  // picks.json is the job's: read with the lists (kept on the device as they are), never written here. swipes.json is
  // the app's: a decision is kept on this device at once and written to the library a moment later, merged paper by
  // paper with what another device wrote meanwhile (the later change wins); without write access it stays here (D11)
  var picks = null, pickTaste = null, pickIndex = null, pickFollow = null, pickMathIn = null;
  var PICK_MOVE = 340, PICK_EDGE = 8;                 // (the abstracts' time and curve; the edges of the cards behind)
  var swipes = store("pickSwipes") || {}, swipeOps = store("pickOps") || {}, swipesBusy = false, swipesTimer = null, swipesPulled = 0;
  var deck = {wrap: null, mode: null, done: {}, front: null, back: null, drag: null, leftH: 0, foldT: null};
  function picksIn(pt, tt) {                          // (useLists: picks.json and taste.json as text, or null)
    try { picks = pt ? JSON.parse(pt) : null; } catch (e) { picks = null; }
    try { pickTaste = tt ? JSON.parse(tt) : null; } catch (e) { pickTaste = null; }
    pickIndex = null; pickFollow = null;
  }
  function pickReduced() { return !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches); }
  function pickMath() {
    if (picks && picks.math && picks.math.cache && pickMathIn !== picks.math.cache) { pickMathIn = picks.math.cache; addMath(picks.math); }
  }
  // every paper picks.json speaks of, by its key: its entry (score, level, why), its day, and whether it is a pick
  function pickInfo() {
    if (pickIndex) return pickIndex;
    pickIndex = {};
    ((picks && picks.days) || []).slice().sort(function (a, b) { return a.day < b.day ? 1 : a.day > b.day ? -1 : 0; }).forEach(function (d) {
      var isPick = {};
      (d.picks || []).forEach(function (id) { isPick[id] = 1; });
      Object.keys(d.papers || {}).forEach(function (id) {
        var k = arxivKey(id);
        if (!pickIndex[k]) pickIndex[k] = {p: d.papers[id] || {}, day: d.day, pick: !!isPick[id]};
      });
    });
    return pickIndex;
  }
  // the days whose picks make the deck: picks.json's ten newest days (D2, D10), newest first
  function pickDays() {
    return ((picks && picks.days) || []).slice()
      .sort(function (a, b) { return a.day < b.day ? 1 : a.day > b.day ? -1 : 0; })
      .slice(0, 10).filter(function (d) { return (d.picks || []).length; });
  }
  function pickCards() {                              // each of their picks once, with its card: by day, then pick order
    var seen = {}, out = [];
    pickDays().forEach(function (d) {
      (d.picks || []).forEach(function (id) {
        if (seen[id]) return;
        seen[id] = 1;
        var item = (d.items || {})[id] || ((feed && feed.items) || []).filter(function (i) { return i.id === id; })[0];
        if (item) out.push({id: id, day: d.day, item: item, p: (d.papers || {})[id] || {}});
      });
    });
    return out;
  }
  function pickQueue() {                              // D2: undecided ones first (in that order), then those for later
    var all = pickCards(), und = [], later = [];
    all.forEach(function (c) { var s = swipes[c.id]; if (!s) und.push(c); else if (s.v === "later") later.push(c); });
    later.sort(function (a, b) { return (Date.parse(swipes[a.id].at) || 0) - (Date.parse(swipes[b.id].at) || 0); });
    return {all: all, und: und, later: later};
  }
  // the cards the deck shows, top first: the queue while an undecided card is left (D7: folded then); after "Show", the
  // cards put back for later, or the newest day's picks with their decisions, each until decided again
  function deckList() {
    var q = pickQueue(), list;
    if (deck.mode === "later") list = q.later;
    else if (deck.mode === "review") { var nd = pickDays()[0]; list = q.all.filter(function (c) { return nd && c.day === nd.day; }); }
    else list = q.und.length ? q.und.concat(q.later) : [];
    if (deck.mode) list = list.filter(function (c) { return !deck.done[c.id]; });
    if (deck.mode && !list.length) { deck.mode = null; deck.done = {}; return deckList(); }
    if (deck.front) {                                 // (a card brought back by Undo: on top)
      var at = list.map(function (c) { return c.id; }).indexOf(deck.front);
      if (at > 0) list.unshift(list.splice(at, 1)[0]);
    }
    return list;
  }
  function pickCanAdd() { return !!(src && src.putJSON && src.run); }
  // a followed author (taste.json's follow, by name): "Shai M. Chester" is also "Shai Chester" and "S. Chester"
  function nameParts(n) {
    var w = String(n || "").toLowerCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim().split(" ");
    return {full: w.join(" "), first: w[0] || "", last: w[w.length - 1] || ""};
  }
  function isFollowed(name) {
    if (!pickFollow) pickFollow = ((pickTaste && pickTaste.follow) || []).map(function (f) { return nameParts(f && f.name); }).filter(function (f) { return f.full; });
    if (!pickFollow.length) return false;
    var a = nameParts(name);
    return pickFollow.some(function (f) {
      return f.full === a.full || (f.last === a.last && f.first && a.first && f.first[0] === a.first[0] &&
        (f.first.indexOf(a.first) === 0 || a.first.indexOf(f.first) === 0));
    });
  }
  function pickAuthorNames(a) {                       // E3: every name, those followed in ink
    return (a || []).map(function (n) { return isFollowed(n) ? '<span class="au-follow">' + esc(n) + "</span>" : esc(n); }).join(", ");
  }
  function fitAuthors(a) { return '<span class="lib-authors" data-all>' + pickAuthorNames(a) + "</span>"; }   // (as authorsSpan)
  function fitTag(id) {                               // E2
    var x = pickInfo()[arxivKey(id)];
    return x && x.pick ? '<span class="for-you-tag">For you</span>' : "";
  }
  function fitMark(id) {                              // E1: a dot (strong) or a ring (some), then the first reason
    var x = pickInfo()[arxivKey(id)], lv = x && x.p && +x.p.level;
    if (!lv) return "";
    var w = (x.p.why || [])[0];
    return '<span class="fit-mark" data-level="' + (lv >= 2 ? 2 : 1) + '">' + (w ? esc(w[1]) : "") + "</span>";
  }
  function fitSorted(items) {                         // E4: each day's papers by score, highest first (else arXiv's order)
    if (store("fitSort") !== "fit" || !picks) return items;
    var info = pickInfo();
    function score(i) { var x = info[arxivKey(i.id)]; return x && x.p && typeof x.p.score === "number" ? x.p.score : -1; }
    return items.map(function (i, n) { return {i: i, n: n, s: score(i)}; })
      .sort(function (a, b) { return b.s - a.s || a.n - b.n; }).map(function (x) { return x.i; });
  }
  function fitSortHTML() {
    var info = pickInfo();                            // (only with marks to order by)
    if (!((feed && feed.items) || []).some(function (i) { return info[arxivKey(i.id)]; })) return "";
    var fit = store("fitSort") === "fit";
    return '<div class="seg app-seg fit-sort" role="radiogroup" aria-label="Order">' +
      '<button type="button" class="seg-btn" role="radio" data-fit-sort="arxiv" aria-checked="' + !fit + '"><span>arXiv order</span></button>' +
      '<button type="button" class="seg-btn" role="radio" data-fit-sort="fit" aria-checked="' + fit + '"><span>For you first</span></button></div>';
  }
  function fitSortWire(box) {
    Array.prototype.forEach.call(box.querySelectorAll("[data-fit-sort]"), function (b) {
      b.addEventListener("click", function () {
        var v = b.getAttribute("data-fit-sort");
        if (store("fitSort") === v || (v === "arxiv" && !store("fitSort"))) return;
        store("fitSort", v);
        renderNew();                                  // (the rows slide to their new places)
      });
    });
  }
  // Explore drawn afresh around the deck, which stays as it is (a card in flight flies on)
  function picksKeep(box, html) {
    var w = deck.wrap, st = fitStat.wrap;
    if (!w || w.parentNode !== box) w = null;
    if (!st || st.parentNode !== box) st = null;
    if (!w && !st) { box.innerHTML = html; return; }
    Array.prototype.slice.call(box.childNodes).forEach(function (c) { if (c !== w && c !== st) box.removeChild(c); });
    (w || st).insertAdjacentHTML("afterend", html);
  }
  // the deck: its cards, the three buttons, the keys (wide screens), and the line it folds to
  var PICK_LATER = '<svg viewBox="0 0 24 24" width="21" height="21" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.5 2"/></g></svg>';
  function picksMount(box) {
    pickMath();
    if (!pickCards().length) {                        // D10: nothing at all
      if (deck.wrap) { deck.wrap.remove(); deck.wrap = null; }
      picksBadge();
      return;
    }
    if (!deck.wrap) deck.wrap = deckMake();
    var first = fitStat.wrap && fitStat.wrap.parentNode === box ? fitStat.wrap.nextSibling : box.firstChild;   // (S1: the status above it)
    if (first !== deck.wrap) box.insertBefore(deck.wrap, first);
    deckDraw(false);
    picksBadge();
  }
  function deckMake() {
    var I = theme.icons || {}, w = document.createElement("div");
    w.className = "picks";
    w.innerHTML = '<div id="picks-deck" class="picks-deck" tabindex="0" role="group" aria-roledescription="deck" aria-label="Your picks">' +
      '<div class="pick-stack"></div><div class="pick-acts">' +
      '<button type="button" class="bar-btn pick-btn" data-pick-act="no" aria-label="Not for me">' + (I.close || "&times;") + "</button>" +
      '<button type="button" class="bar-btn pick-btn" data-pick-act="later" aria-label="Later">' + PICK_LATER + "</button>" +
      '<button type="button" class="bar-btn pick-btn" data-pick-act="add" aria-label="Add to the library">' + (I.add || "+") + "</button></div>" +
      '<p class="pick-keys"></p></div><div id="picks-done" class="pick-done" hidden></div>';
    var d = w.querySelector("#picks-deck");
    d.addEventListener("click", function (e) {
      var b = e.target.closest("[data-pick-act]");
      if (b) { pickDecide(b.getAttribute("data-pick-act")); return; }
      if (!e.target.closest("a, button")) d.focus({preventScroll: true});      // D9: clicked, it takes the keys
      if (e.target.closest("a, button, .pick-chip")) return;
      var card = e.target.closest(".pick-card[data-top]");
      if (card && !(window.getSelection && String(window.getSelection()).length)) pickAbstract(card);   // D3
    });
    d.addEventListener("keydown", function (e) {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      var v = {ArrowLeft: "no", ArrowRight: "add", ArrowDown: "later"}[e.key];
      if (v) { e.preventDefault(); pickDecide(v); return; }
      if ((e.key === " " || e.key === "Spacebar") && !e.target.closest("a, button")) {
        e.preventDefault();
        var top = w.querySelector(".pick-card[data-top]");
        if (top) pickAbstract(top);
      }
    });
    w.querySelector(".pick-stack").addEventListener("pointerdown", pickDragStart);
    w.querySelector("#picks-done").addEventListener("click", function (e) {
      if (!e.target.closest("[data-pick-show]")) return;
      deck.mode = pickQueue().later.length ? "later" : "review";      // D7
      deck.done = {};
      deckDraw(true);
      var dk = w.querySelector("#picks-deck");
      if (dk) dk.focus({preventScroll: true});
    });
    return w;
  }
  function pickDay(day) {
    return new Date(day + "T12:00:00Z").toLocaleDateString(undefined, {weekday: "long", day: "numeric", month: "long"});
  }
  var PICK_WAS = {add: "Added", no: "Not for me", later: "Later"};
  function pickCardHTML(c) {
    var it = c.item, k = arxivKey(c.id), s = swipes[c.id];
    var got = ((lib && lib.papers) || []).some(function (x) { return keyOf(x) === k && x.status === "ok"; });
    var href = got ? '?p=' + encodeURIComponent(k) + '" data-p="' + esc(k) :
      "https://arxiv.org/abs/" + encodeURIComponent(c.id).replace(/%2F/g, "/") + '" target="_blank" rel="noopener';
    var why = (c.p.why || []).slice(0, 4).map(function (x) {
      return '<span class="pick-chip" data-kind="' + esc(x[0]) + '">' + esc(x[1]) + "</span>";
    }).join("");
    return '<span class="pick-stamp" data-stamp="add" aria-hidden="true">Add</span>' +
      '<span class="pick-stamp" data-stamp="no" aria-hidden="true">Not for me</span>' +
      '<a class="pick-title" draggable="false" href="' + href + '">' + (it.titleHtml || esc(it.title)) + "</a>" +
      '<span class="pick-authors">' + pickAuthorNames(it.authors) + "</span>" +
      '<span class="pick-meta">' + (deck.mode === "review" && s ? '<span class="pick-was" data-v="' + esc(s.v) + '">' + (PICK_WAS[s.v] || "") + "</span>" : "") +
        (it.type === "cross" ? "cross-list from " + esc(it.category) : esc(it.category || "hep-th")) + " &middot; " +
        '<a class="app-ext" draggable="false" href="https://arxiv.org/abs/' + encodeURIComponent(c.id).replace(/%2F/g, "/") + '" target="_blank" rel="noopener">' +
        esc(c.id) + "</a> &middot; " + esc(pickDay(c.day)) + "</span>" +
      (why ? '<span class="pick-why">' + why + "</span>" : "") +
      '<div class="pick-abs">' + (it.abstractHtml || esc(it.abstract)) + "</div>";
  }
  function pickDepth(el, i) {
    if (i === 0) { el.setAttribute("data-top", ""); el.removeAttribute("data-depth"); el.removeAttribute("aria-hidden"); el.inert = false; }
    else { el.removeAttribute("data-top"); el.setAttribute("data-depth", String(i)); el.setAttribute("aria-hidden", "true"); el.inert = true; }
  }
  // draws the deck as the state now has it: the cards kept by paper (those that change place slide there; a new one
  // comes in behind; one brought back by Undo returns from the side it left by), the deck folded or unfolded
  function deckDraw(animate) {
    var w = deck.wrap;
    if (!w) return;
    var anim = !!animate && !pickReduced() && w.isConnected;
    var dk = w.querySelector("#picks-deck"), stack = w.querySelector(".pick-stack"), done = w.querySelector("#picks-done");
    var list = deckList(), show = list.slice(0, 3), canAdd = pickCanAdd();
    var addB = dk.querySelector('[data-pick-act="add"]');
    if (addB.hidden === canAdd) addB.hidden = !canAdd;                          // D11
    var keys = "<kbd>←</kbd> not for me &middot; <kbd>↓</kbd> later" + (canAdd ? " &middot; <kbd>→</kbd> add" : "") + " &middot; <kbd>Space</kbd> abstract";
    var kp = dk.querySelector(".pick-keys");
    if (kp.innerHTML !== keys) kp.innerHTML = keys;
    dk.setAttribute("aria-label", "Your picks: left arrow, not for me; down arrow, later" + (canAdd ? "; right arrow, add" : "") + "; space, the abstract");
    var old = {}, top0 = stack.querySelector(".pick-card[data-top]");
    var h0 = deck.leftH || (top0 ? top0.offsetHeight : 0);
    deck.leftH = 0;
    Array.prototype.forEach.call(stack.querySelectorAll(".pick-card:not(.pick-leaving)"), function (el) { old[el.getAttribute("data-id")] = el; });
    show.forEach(function (c, i) {
      var el = old[c.id], sig = (deck.mode || "") + "|" + ((swipes[c.id] || {}).v || "") + "|" + (lib && lib.papers ? lib.papers.length : 0);
      if (el) {
        delete old[c.id];
        if (el.l2mSig !== sig) { el.innerHTML = pickCardHTML(c); el.l2mSig = sig; }
        pickDepth(el, i);
        return;
      }
      el = document.createElement("div");
      el.className = "pick-card glass glass-card";
      el.setAttribute("data-id", c.id);
      el.innerHTML = pickCardHTML(c);
      el.l2mSig = sig;
      var back = deck.back && deck.back.id === c.id ? deck.back : null;
      pickDepth(el, anim && !back ? Math.max(i, 1) : i);
      if (anim) {                                     // in from where it shows next: behind, faded; or from the side
        el.style.transition = "none";
        if (back) el.style.transform = back.tf; else el.style.opacity = "0";
      }
      stack.appendChild(el);
      if (anim) {
        void el.offsetWidth;
        el.style.transition = el.style.opacity = el.style.transform = "";
        pickDepth(el, i);
      }
    });
    deck.back = null;
    Object.keys(old).forEach(function (id) {          // (no longer shown: gone, fading if it can be seen)
      var el = old[id];
      if (!anim) { el.remove(); return; }
      el.inert = true; el.style.opacity = "0";
      setTimeout(function () { el.remove(); }, PICK_MOVE);
    });
    // the card now on top at its own height, from the height the deck had (the space below follows it); none left, the
    // deck keeps its height until it folds (nothing below moves before)
    var top = stack.querySelector(".pick-card[data-top]");
    stack.style.height = !top && h0 && anim ? h0 + "px" : "";
    var h1 = top ? top.offsetHeight : 0;
    Array.prototype.forEach.call(stack.querySelectorAll(".pick-later"), function (el) { if (h1) el.style.height = h1 + "px"; });
    if (anim && top && h0 && top !== top0) {
      if (Math.abs(h1 - h0) > 1) {
        top.style.height = h0 + "px"; void top.offsetHeight; top.style.height = h1 + "px";
        clearTimeout(top.l2mH); top.l2mH = setTimeout(function () { top.style.height = ""; }, PICK_MOVE + 30);
      }
    }
    // folded (D7): once the last card has flown off; unfolded at once
    var fold = !list.length;
    if (fold) {
      var html = pickDoneHTML();
      if (done.innerHTML !== html) done.innerHTML = html;
    }
    clearTimeout(deck.foldT);
    if (fold === dk.hidden) return;
    if (fold && stack.querySelector(".pick-leaving") && anim) { deck.foldT = setTimeout(function () { deckDraw(true); }, PICK_MOVE + 60); return; }
    pickFold(fold, anim);
  }
  function pickDoneHTML() {
    var nd = pickDays()[0], added = 0, no = 0, later = pickQueue().later.length;
    ((nd && nd.picks) || []).forEach(function (id) { var s = swipes[id]; if (s && s.v === "add") added++; else if (s && s.v === "no") no++; });
    return '<span class="pick-done-text"><b>Today\'s picks are done</b> &middot; ' + added + " added &middot; " + no + " not for me" +
      (later ? " &middot; " + later + " for later" : "") + '</span><button type="button" class="app-pill" data-pick-show>Show</button>';
  }
  // the deck folding to its line, or opening from it: the height on the abstracts' curve, the one fading out as the
  // other fades in over it
  function pickFold(fold, anim) {
    var w = deck.wrap, dk = w.querySelector("#picks-deck"), done = w.querySelector("#picks-done");
    var going = fold ? dk : done, coming = fold ? done : dk;
    clearTimeout(w.l2mFold);
    w.classList.remove("pick-folding"); w.style.height = "";
    [dk, done].forEach(function (el) { el.classList.remove("pick-going"); el.style.opacity = ""; el.style.transition = ""; });
    if (!anim) { going.hidden = true; coming.hidden = false; w.querySelector(".pick-stack").style.height = ""; return; }
    var h0 = w.offsetHeight;
    coming.hidden = false;
    going.classList.add("pick-going");                // (out of the flow, fading where it was)
    coming.style.transition = "none"; coming.style.opacity = "0";
    var h1 = w.offsetHeight;
    w.style.height = h0 + "px";
    void w.offsetHeight;
    w.classList.add("pick-folding");
    w.style.height = h1 + "px";
    coming.style.transition = ""; coming.style.opacity = "";
    going.style.opacity = "0";
    w.l2mFold = setTimeout(function () {
      going.hidden = true; going.classList.remove("pick-going"); going.style.opacity = "";
      w.classList.remove("pick-folding"); w.style.height = "";
      if (fold) w.querySelector(".pick-stack").style.height = "";
    }, PICK_MOVE + 20);
  }
  // D3: the whole abstract opened in place (and closed), the card's height sliding as Explore's abstracts do
  function pickAbstract(card) {
    var h0 = card.offsetHeight, open = !card.classList.contains("pick-open");
    card.classList.toggle("pick-open", open);
    if (pickReduced()) return;
    var h1 = card.offsetHeight;
    if (Math.abs(h1 - h0) < 1) return;
    card.style.height = h0 + "px"; void card.offsetHeight; card.style.height = h1 + "px";
    clearTimeout(card.l2mH); card.l2mH = setTimeout(function () { card.style.height = ""; }, PICK_MOVE + 30);
  }
  // D4: a decision on the top card. Right: added to the library as Explore's + adds it; left: not for me; later: to the
  // back of the queue. The card flies off that way (or drops back), and the message offers Undo (D6)
  function pickDecide(v) {
    var w = deck.wrap, el = w && w.querySelector(".pick-card[data-top]");
    if (!el || (v === "add" && !pickCanAdd())) return;
    var id = el.getAttribute("data-id"), c = deckList().filter(function (x) { return x.id === id; })[0];
    if (!c) return;
    var prev = swipes[id] ? Object.assign({}, swipes[id]) : null, snap = {mode: deck.mode, done: Object.assign({}, deck.done)};
    setSwipe(id, {v: v, at: new Date().toISOString(), day: c.day});
    if (deck.mode) deck.done[id] = 1;
    deck.front = null;
    if (v === "add") {
      var k = arxivKey(id), inLib = ((lib && lib.papers) || []).some(function (x) { return keyOf(x) === k && x.status !== "failed"; });
      if (!inLib && !pending()[k]) convert([id], {quiet: true});
    }
    var tf = pickFly(el, v);
    deckDraw(true);
    var text = v === "add" ? "Added &middot; it stays in your library" : v === "no" ? "Not for me" : "Later";
    toastAct(text, "Undo", function () { pickUndo(id, prev, snap, tf); }, 5000);
    var ub = document.querySelector("#app-toast [data-act-go]");
    if (ub) ub.setAttribute("data-pick-undo", "");
  }
  function pickFly(el, v) {
    var stack = el.parentNode, r = stack.getBoundingClientRect(), pane = el.closest(".app-pane");
    var pr = pane ? pane.getBoundingClientRect() : {left: 0, right: window.innerWidth}, h = el.offsetHeight, tf;
    deck.leftH = h;
    if (v === "later") { tf = "translateY(" + 2 * PICK_EDGE + "px) scale(0.92)"; el.classList.add("pick-later"); }   // (sinks to the back)
    else {
      var x = v === "add" ? pr.right - r.left + 0.3 * h + 16 : pr.left - r.right - 0.3 * h - 16;
      tf = "translateX(" + Math.round(x) + "px) rotate(" + (v === "add" ? 14 : -14) + "deg)";
      var st = el.querySelector('[data-stamp="' + v + '"]');
      if (st) st.style.opacity = "1";
    }
    el.style.height = h + "px";
    el.classList.remove("pick-dragging");
    el.classList.add("pick-leaving");
    el.removeAttribute("data-top"); el.inert = true;
    void el.offsetWidth;
    el.style.transform = tf;
    if (v === "later") el.style.opacity = "0";
    setTimeout(function () { el.remove(); }, pickReduced() ? 0 : PICK_MOVE + 40);
    return tf;
  }
  function pickUndo(id, prev, snap, tf) {
    setSwipe(id, prev, true);
    deck.mode = snap.mode; deck.done = snap.done;
    deck.front = id;
    deck.back = {id: id, tf: tf};
    if (deck.wrap) {
      var gone = deck.wrap.querySelector('.pick-card.pick-leaving[data-id="' + id + '"]');
      if (gone) gone.remove();
      deckDraw(true);
    }
  }
  // D5: the top card follows a sideways drag (a slight tilt; "Add" or "Not for me" coming up with the distance); let go
  // past 30% of its width, or flung, it flies off that way, else it springs back. Up and down the page scrolls; the
  // tabs' swipe never starts on it (main's touchstart)
  function pickDragStart(e) {
    var top = deck.wrap && deck.wrap.querySelector(".pick-card[data-top]");
    if (!top || !top.contains(e.target) || deck.drag || (e.pointerType === "mouse" && e.button !== 0)) return;
    deck.drag = {el: top, id: e.pointerId, x: e.clientX, y: e.clientY, on: false, dx: 0, vx: 0, lx: e.clientX, lt: performance.now()};
  }
  window.addEventListener("pointermove", function (e) {
    var d = deck.drag;
    if (!d || e.pointerId !== d.id) return;
    var dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.on) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dx) <= 1.2 * Math.abs(dy)) { deck.drag = null; return; }   // up or down: the page's
      d.on = true;
      sw = null; pull = null; mousePull = null;       // (not the tabs' swipe, nor a pull to refresh)
      d.x += dx > 0 ? 8 : -8; dx = e.clientX - d.x;   // (from where it was: no jump as it starts)
      d.el.classList.add("pick-dragging");
      d.w = d.el.offsetWidth;
      try { d.el.setPointerCapture(e.pointerId); } catch (er) {}
    }
    var now = performance.now();
    if (now > d.lt) { d.vx = 0.6 * d.vx + 0.4 * (e.clientX - d.lx) / (now - d.lt); d.lx = e.clientX; d.lt = now; }
    d.dx = dx;
    var x = dx > 0 && !pickCanAdd() ? dx * 0.25 : dx;  // D11: nothing to add, it only gives a little
    d.el.style.transform = "translateX(" + x + "px) rotate(" + Math.max(-12, Math.min(12, x * 0.04)) + "deg)";
    var f = 0.3 * d.w, sa = d.el.querySelector('[data-stamp="add"]'), sn = d.el.querySelector('[data-stamp="no"]');
    if (sa) sa.style.opacity = pickCanAdd() ? String(Math.max(0, Math.min(1, x / f))) : "0";
    if (sn) sn.style.opacity = String(Math.max(0, Math.min(1, -x / f)));
  });
  function pickDragEnd(e) {
    var d = deck.drag;
    if (!d || e.pointerId !== d.id) return;
    deck.drag = null;
    if (!d.on) return;
    eatClick();                                        // (the click it ends in: not a tap on the card)
    var dir = 0;
    if (e.type === "pointerup" && (Math.abs(d.dx) > 0.3 * d.w || (Math.abs(d.vx) > 0.5 && Math.abs(d.dx) > 30 && d.vx * d.dx > 0))) dir = d.dx > 0 ? 1 : -1;
    if (dir > 0 && !pickCanAdd()) dir = 0;
    if (dir) { pickDecide(dir > 0 ? "add" : "no"); return; }
    d.el.classList.remove("pick-dragging");             // back where it was, the stamps fading
    d.el.style.transform = "";
    Array.prototype.forEach.call(d.el.querySelectorAll(".pick-stamp"), function (s) { s.style.opacity = ""; });
  }
  window.addEventListener("pointerup", pickDragEnd);
  window.addEventListener("pointercancel", pickDragEnd);
  // D8: the Explore tab's count of undecided cards (none at zero)
  function picksBadge() {
    var tab = shell && shell.querySelector('.app-tabs [data-go="new"]');
    if (!tab) return;
    var n = pickCards().length ? pickQueue().und.length : 0, b = tab.querySelector(".picks-badge");
    if (!n) { if (b) b.remove(); return; }
    if (!b) { b = document.createElement("span"); b.className = "picks-badge"; tab.appendChild(b); }
    if (b.textContent !== String(n)) b.textContent = String(n);
    b.setAttribute("aria-label", n + (n === 1 ? " pick" : " picks") + " to look at");
  }
  // the decisions: kept here at once, written to the library a moment later (all those made meanwhile in one write)
  function setSwipe(id, e, now) {                   // (now: an Undo, a change made now though e is older)
    if (e) swipes[id] = e; else delete swipes[id];
    swipeOps[id] = {e: e || null, t: e && !now ? Date.parse(e.at) : Date.now()};
    store("pickSwipes", swipes);
    store("pickOps", swipeOps);
    picksBadge();
    clearTimeout(swipesTimer);
    swipesTimer = setTimeout(pushSwipes, 1500);
  }
  function applyOps(data, ops) {                     // ours over theirs, paper by paper; a later change of theirs stands
    Object.keys(ops).forEach(function (id) {
      var o = ops[id], r = data[id];
      if (r && (Date.parse(r.at) || 0) > o.t) return;
      if (o.e) data[id] = o.e; else delete data[id];
    });
    return data;
  }
  function readSwipes() {
    return src.readWithSha("swipes.json").then(function (r) { return {data: r.data || {}, sha: r.sha}; },
      function (e) { if (/not found/.test(e.message)) return {data: {}, sha: null}; throw e; });
  }
  function pushSwipes(keepalive, again) {
    if (!src || !src.putJSON || !src.readWithSha || swipesBusy) return;
    var ids = Object.keys(swipeOps);
    if (!ids.length) return;
    swipesBusy = true;
    var ops = Object.assign({}, swipeOps);
    readSwipes().then(function (r) {
      var data = applyOps(r.data, ops), n = {};
      ids.forEach(function (id) { var v = ops[id].e ? ops[id].e.v : "undo"; n[v] = (n[v] || 0) + 1; });
      var what = Object.keys(n).map(function (v) { return n[v] + " " + v; }).join(", ");
      return src.putJSON("swipes.json", data, r.sha, "Picks: " + what, keepalive).then(function () {
        ids.forEach(function (id) { if (swipeOps[id] === ops[id]) delete swipeOps[id]; });   // (unless changed again meanwhile)
        store("pickOps", swipeOps);
        swipesBusy = false;
        pickTakeIn(data);
        if (Object.keys(swipeOps).length) { clearTimeout(swipesTimer); swipesTimer = setTimeout(pushSwipes, 1500); }
      });
    }).catch(function () {
      // someone else wrote it meanwhile (or offline): read again and write once more; then only after a while
      swipesBusy = false;
      clearTimeout(swipesTimer);
      swipesTimer = setTimeout(function () { pushSwipes(false, true); }, again ? 20000 : 800);
    });
  }
  function pickTakeIn(remote) {                      // the file as read, with what is still to be written on top
    var next = applyOps(Object.assign({}, remote), swipeOps);
    if (JSON.stringify(next) === JSON.stringify(swipes)) return;
    swipes = next;
    store("pickSwipes", swipes);
    picksBadge();
    if (deck.wrap && deck.wrap.isConnected && !deck.drag) deckDraw(true);
  }
  function pullSwipes() {                            // the other devices' decisions (with the lists, at most once a minute)
    if (!src || !src.readWithSha || !src.putJSON || swipesBusy || Date.now() - swipesPulled < 60000) return;
    swipesPulled = Date.now();
    readSwipes().then(function (r) { if (!swipesBusy) pickTakeIn(r.data); if (Object.keys(swipeOps).length) pushSwipes(); }, function () {});
  }
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "hidden") pushSwipes(true); });
  var newStale = false, newIdle = 0;
  function renderNewSoon() {
    picksBadge();
    newStale = true;
    if (newIdle) return;
    var run = function () { newIdle = 0; if (newStale && isPage(current) && shell) renderNew(); };
    newIdle = window.requestIdleCallback ? requestIdleCallback(run, {timeout: 1000}) : setTimeout(run, 200);
  }
  function ensureNew() { if (newStale && shell) renderNew(); }
  // the bar's refresh turning while arXiv is checked; when done it finishes the turn it is on (no snap back)
  function refreshTurning(rb, on) {
    var ico = rb.firstChild;
    if (on) { rb.l2mStop = false; rb.classList.add("spinning"); return; }
    if (!rb.classList.contains("spinning") || rb.l2mStop) return;
    rb.l2mStop = true;
    function stop() {
      ico.removeEventListener("animationiteration", stop);
      clearTimeout(t);
      if (rb.l2mStop) { rb.l2mStop = false; rb.classList.remove("spinning"); }
    }
    ico.addEventListener("animationiteration", stop);
    var t = setTimeout(stop, 2500);                            // (a hidden tab, reduced motion: no turn to end)
  }
  function renderNew() {
    newStale = false;
    var box = pane("app:new");
    var wasOpen = openAbstracts(box), wasAt = box.parentNode.scrollTop;
    var before = measureRows(box);
    feedMath();
    var have = {}, p = pending(), rm = removing();
    ((lib && lib.papers) || []).forEach(function (x) { if (x.arxiv && !rm[keyOf(x)]) have[arxivKey(x.arxiv.id)] = x; });
    var cats = (feed && feed.categories) || (config && config.categories) || ["hep-th"];
    var byDay = {};
    ((feed && feed.items) || []).forEach(function (i) { (byDay[i.announced] = byDay[i.announced] || []).push(i); });
    var order = Object.keys(byDay).sort().reverse();
    if (seenFrom === null && order.length) seenFrom = store("feedSeen") || "";   // (as the app opens: the days not seen here yet)
    if (seenFrom && !unseenIn) { unseenIn = true; daysShown = Math.max(daysShown, order.filter(function (d) { return d > seenFrom; }).length); }
    var shown = Math.max(1, Math.min(daysShown, order.length));
    feedSeen();
    var days = order.slice(0, shown).map(function (d) {
      var label = new Date(d + "T12:00:00Z").toLocaleDateString(undefined, {weekday: "long", day: "numeric", month: "long"});
      return '<p class="app-day" data-k="d:' + esc(d) + '">' + esc(label) + '</p><ol class="l2m-library app-feed">' + fitSorted(byDay[d]).map(function (i) {
        var k = arxivKey(i.id), got = have[k] && have[k].status === "ok", act;
        var Ic = theme.icons || {};
        if (got) act = '<a class="bar-btn app-act" href="?p=' + encodeURIComponent(k) + '" data-p="' + esc(k) + '" aria-label="Open">' + (Ic.open || "&rsaquo;") + "</a>";
        else if (p[k]) act = '<span class="bar-btn app-act app-busy-btn" role="img" aria-label="Converting">' + SPIN + "</span>";
        else if (src && src.run) act = '<button type="button" class="bar-btn app-act app-add-btn" data-convert="' + esc(i.id) + '" aria-label="Add to the library">' + (Ic.add || "+") + "</button>";
        else act = '<a class="bar-btn app-act" href="https://arxiv.org/abs/' + esc(i.id) + '" target="_blank" rel="noopener" aria-label="On arXiv">' + (Ic.external || "&nearr;") + "</a>";
        var t = i.titleHtml || esc(i.title);
        return '<li class="app-paper" data-k="p:' + esc(k) + '"><div class="app-paper-head"><div class="app-paper-text">' +
          '<span class="lib-title app-abs-title">' + fitTag(i.id) + t + "</span>" +
          fitAuthors(i.authors) + fitMark(i.id) + '<span class="lib-meta">' +
          (i.type === "cross" ? "cross-list from " : "") + esc(i.category) + " &middot; " +          // the category, then the links
          '<a class="app-ext" href="https://arxiv.org/abs/' + encodeURIComponent(i.id).replace(/%2F/g, "/") + '" target="_blank" rel="noopener" aria-label="' + esc(i.id) + ' on arXiv">' + esc(i.id) + "</a>" +
          inspireLink(i.id, [i.category]) + ((have[k] || p[k]) && folderOf(k) ? ' &middot; in <span class="app-in">' + esc(folders[folderOf(k)].name) + "</span>" : "") + "</span></div>" +
          '<div class="app-paper-act">' + act + "</div></div>" +
          '<p class="app-abs">' + (i.abstractHtml || esc(i.abstract)) + "</p></li>";
      }).join("") + "</ol>";
    }).join("");
    // each category its day's listing on arXiv
    var meta = cats.map(function (c) {
      return '<a class="app-ext" href="https://arxiv.org/list/' + encodeURIComponent(c) + '/new" target="_blank" rel="noopener" aria-label="' +
        esc(c) + ' new on arXiv">' + esc(c) + "</a>";
    }).join(", ") + (feed && feed.crossLists ? ", with cross-lists" : "") +
      (feed && feed.updated ? " &middot; updated " + esc(new Date(feed.updated).toLocaleString(undefined, {weekday: "short", hour: "2-digit", minute: "2-digit"})) : "");
    var older = "";
    if (order.length > shown) {
      older = '<p class="app-row app-older"><button type="button" class="app-pill" id="feed-older">' +
        esc(new Date(order[shown] + "T12:00:00Z").toLocaleDateString(undefined, {weekday: "long", day: "numeric", month: "long"})) + "</button></p>";
    } else if (order.length && src && src.run) {
      older = '<p class="app-row app-older">' + (fetchingDay ? '<span class="app-pill app-busy">' + SPIN + "Fetching the day before</span>" :
        '<button type="button" class="app-pill" id="feed-older">The day before</button>') + "</p>";
    }
    var rb = shell && shell.querySelector("#app-refresh");          // (the bar's refresh: turning while arXiv is checked)
    if (rb) { refreshTurning(rb, !!feedCheck);
              rb.setAttribute("aria-label", feedCheck ? "Checking arXiv" : "Check arXiv for new papers"); }
    picksKeep(box, '<div class="app-feedbar"><p class="app-note app-small">' + meta + "</p></div>" +
      (days ? fitSortHTML() + days : '<p class="app-note">' + (feed ? "No new papers in the last few days." : "The new papers have not been fetched yet.") + "</p>") + older);
    fitStatMount(box);                     // how far the day's papers and picks are (S1), and
    picksMount(box);                       // the deck under it (D1), both kept as they were across redraws
    fitSortWire(box);
    var ob = box.querySelector("#feed-older");
    if (ob) ob.addEventListener("click", function () {
      if (order.length > shown) { daysShown = shown + 1; renderNew(); return; }
      var oldest = order[order.length - 1];
      src.run("feed.yml", {before: oldest}).then(function () {
        fetchingDay = oldest;
        renderNew();
        var tries = 0, t = setInterval(function () {
          getJSON("feed.json", true).then(function (f) {
            var got = (f.items || []).some(function (i) { return i.announced < oldest; });
            if (got || ++tries > 20) {
              clearInterval(t);
              fetchingDay = null;
              if (got) { feed = f; feedMath(); daysShown = shown + 1; }
              else toast("The day before could not be fetched; try again later.");
              if (isPage(current)) renderNew();
            }
          }).catch(function () {});
        }, 15000);
      }, function (e) { toast("Could not fetch it: " + esc(e.message)); });
    });
    foldAbstracts(box, wasOpen);
    if (box.parentNode.scrollTop !== wasAt) box.parentNode.scrollTop = wasAt;
    slideRows(box, before, box.parentNode);
    // a long press on "+": the folder first, then added
    Array.prototype.forEach.call(box.querySelectorAll("[data-convert]"), function (b) { onLong(b, function () { addSheet(b); }); });
    // in New a paper's title opens and closes its abstract (the round button opens the paper)
    Array.prototype.forEach.call(box.querySelectorAll(".app-abs-title"), function (t) {
      var abs = t.closest(".app-paper").querySelector(".app-abs");
      if (abs && abs.l2mToggle) { t.classList.add("app-tappable"); t.addEventListener("click", function () { abs.l2mToggle(); }); }
    });
    // a date pinned under the bar joins it: one glass block, the shadow under the date
    listenJoin("app:new");
    showAsked();
  }
  // ---------------------------------------------------------------- a paper asked for: ?v=new&a=<arXiv id>
  // The Android app's notifications open Explore at their paper: its row brought under the bar (and its day, if
  // Explore showed fewer), then its abstract slid open as a tap on its title opens it. A paper not in the lists yet
  // waits for the fresh ones (the morning's day may come only with them); still missing then, Explore stays as it is.
  function askedId(a) { return a && /^[\w.\/-]{4,40}$/.test(a) ? a : null; }
  var asked = (function () { try { return askedId(new URLSearchParams(location.search).get("a")); } catch (e) { return null; } })();
  var askedFresh = false;                    // the fresh lists are in: a paper still missing is not coming
  var askedGo = null;                        // the paper on its way into view (a redraw meanwhile: put back at once)
  function askedRow(k) {
    var q = "p:" + k;
    return pane("app:new").querySelector('li.app-paper[data-k="' + (window.CSS && CSS.escape ? CSS.escape(q) : q) + '"]');
  }
  function showAsked() {
    if (askedGo) { var r0 = askedRow(askedGo); if (r0) r0.scrollIntoView({block: "start"}); return; }
    if (!asked || current !== "app:new" || !feed) return;
    var k = arxivKey(asked);
    if (!askedRow(k)) {
      var item = (feed.items || []).filter(function (i) { return arxivKey(i.id) === k; })[0];
      if (item) {
        var days = {};
        (feed.items || []).forEach(function (i) { days[i.announced] = 1; });
        var need = Object.keys(days).sort().reverse().indexOf(item.announced) + 1;
        if (need > daysShown) { daysShown = need; renderNew(); return; }     // (drawn again, it asks again)
      }
      if (askedFresh) asked = null;
      return;
    }
    asked = null;
    askedGo = k;
    var pe = pane("app:new").parentNode;
    var reduced = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
    setTimeout(function () {                 // (the page settled first: the deck in, the fonts)
      var row = askedRow(k), from = pe.scrollTop, opened = false;
      if (!row || current !== "app:new") { askedGo = null; return; }
      function open() {
        if (opened) return;
        opened = true;
        askedGo = null;
        pe.removeEventListener("scrollend", ended);
        var r = askedRow(k), abs = r && r.querySelector(".app-abs");    // (the row drawn again meanwhile: the new one)
        if (abs && abs.l2mToggle) abs.l2mToggle(true);
        // near the list's end the row could not reach the top before its abstract made room: there once it has
        if (r && !reduced) setTimeout(function () {
          if (r.isConnected && r.getBoundingClientRect().bottom > pe.getBoundingClientRect().bottom) r.scrollIntoView({block: "start", behavior: "smooth"});
        }, 380);
      }
      // where the row sits under the bar and its date (its scroll-margin), as far as the list can scroll
      var at = row.getBoundingClientRect().top - pe.getBoundingClientRect().top - (parseFloat(getComputedStyle(row).scrollMarginTop) || 0);
      var to = Math.max(0, Math.min(from + at, pe.scrollHeight - pe.clientHeight)), d = to - from;
      if (Math.abs(d) < 2) { open(); return; }                              // (in place already: the abstract at once)
      if (reduced) { pe.scrollTop = to; open(); return; }
      if (Math.abs(d) > 2 * pe.clientHeight) pe.scrollTop = to - (d > 0 ? 1 : -1) * pe.clientHeight;   // (far: the last screen's way smoothly)
      pe.addEventListener("scrollend", ended);
      setTimeout(open, 1000);
      pe.scrollTo({top: to, behavior: "smooth"});
      function ended() { if (Math.abs(pe.scrollTop - to) < 2) open(); }   // (not the jump's own end)
    }, 250);
  }
  // for the Android app, its page already open: true when the paper is taken on
  window.L2M_showNew = function (id) {
    asked = askedId(id);
    askedFresh = false;
    if (!asked) return false;
    if (current !== "app:new") go("new"); else showAsked();
    if (asked && src) refreshNow();          // (not found yet: the lists afresh, which ask again)
    return true;
  };
  function home() {
    closePanel("jump");
    searching(false);
    if (current !== "app:library") go("library");
    var pe = pane("app:library").parentNode;
    if (pe.scrollTop > 0) pe.scrollTo({top: 0, behavior: "smooth"});
    return refreshLists();
  }
  // ---------------------------------------------------------------- the app itself kept up to date
  // An installed app can stay open for days. With every refresh of the lists, the app's page is looked at too (a
  // "not modified" when nothing changed); a newer release is fetched in the background (so it starts at once, even
  // offline), and the reader is asked, in the lists (never while reading a paper; if one is open, when the lists come
  // back), whether to take it on now. "Not now": not asked again for that release (the next start brings it anyway).
  var appNext = null, appChecked = 0, appFetching = false, appAsked = null;
  var APP_FILES = ["fonts/fonts.css", "theme.css", "theme.json", "prefs.js", "marks.js", "search-rules.js", "nav.js", "viewer.js", "app.js"];
  function checkApp() {
    if (!REL || appNext || appFetching || Date.now() - appChecked < 60000 || navigator.onLine === false) return;
    appChecked = Date.now();
    appFetching = true;
    fetch("index.html", {cache: "no-cache"}).then(function (r) { return r.ok ? r.text() : ""; }).then(function (h) {
      var m = /app\.js\?v=([\w.-]+)/.exec(h || "");
      if (!m || m[1] === REL || m[1] === "__RELEASE__") return;
      var next = m[1];
      return Promise.all(APP_FILES.map(function (f) {
        return fetch(f + "?v=" + next).then(function (r) { if (!r.ok) throw new Error(f); return r.blob(); });
      })).then(function () { appNext = next; offerApp(); });
    }).catch(function () {}).then(function () { appFetching = false; });
  }
  function offerApp() {
    if (!appNext || appAsked === appNext || !isPage(current) || panelOpen) return;
    if (document.querySelector(".app-toast.open, .app-bar.searching")) { setTimeout(offerApp, 5000); return; }   // (after what shows)
    appAsked = appNext;
    ask("A new version of Epsilon is ready.", "Update", function () { savePlace(current, true); location.reload(); });
  }
  function refreshLists() {                  // the lists and reading places fetched afresh (redrawn if they changed)
    if (!src) return Promise.resolve();
    var pe = main.querySelector('[data-pane="app:library"]'), bar = pe && pe.querySelector(".lib-refresh");
    if (pe && !bar) {
      bar = document.createElement("div");
      bar.className = "app-progress indet lib-refresh"; bar.setAttribute("role", "progressbar"); bar.setAttribute("aria-label", "Refreshing");
      bar.innerHTML = "<span></span>";
      pe.insertBefore(bar, pe.firstChild);
    }
    if (bar) { void bar.offsetWidth; bar.classList.add("on"); }
    var t0 = Date.now();
    function off() {                          // (faded, then gone: its endless animation would run on unseen)
      if (!bar) return;
      bar.classList.remove("on");
      setTimeout(function () { if (!bar.classList.contains("on")) bar.remove(); }, 260);
    }
    return refreshNow().then(function () { setTimeout(off, Math.max(0, 700 - (Date.now() - t0))); }, off);
  }
  function refreshNow() {
    var before = listText.join("\u0000"), order = listState();
    return freshLists().then(function (t) {
      var changed = t.join("\u0000") !== before;
      if (changed) { var oldFeed = feed; useLists(t); if (feed && oldFeed) { var f = feed; feed = oldFeed; adoptFeed(f); } }
      freshIn = true;
      if (changed) newVersions();
      checkApp();
      feedDue();
      picksDue();
      askedFresh = true;
      showAsked();
      return pullReading().then(function () { if ((changed || listState() !== order) && isPage(current)) refresh(); });
    }, function () { checkApp(); });
  }
  function newVersions() {
    var off = offlineSet();
    ((lib && lib.papers) || []).forEach(function (x) { if (staleOffline(x, off)) refreshOffline(x, true); });   // saved copies
    if (!current || isPage(current) || !openVer) return;
    var x = ((lib && lib.papers) || []).filter(function (e) { return keyOf(e) === current; })[0];
    if (!x || !x.converted || x.converted === openVer || x.status === "failed" || offeredVer[current] === x.converted) return;
    offeredVer[current] = x.converted;
    var key = current;
    ask("A new version of this paper is ready.", "Reload", function () {
      if (current !== key) return;
      savePlace(key, true);
      showNow(key, true, false);                  // (the reader's place kept)
    });
  }
  setInterval(function () { if (document.visibilityState === "visible" && src && navigator.onLine !== false) refreshNow(); }, 300000);
  // arXiv's last announcement (20:00 US Eastern, Sunday to Thursday), with half an hour for its pages to follow
  function lastAnnouncement(now) {
    try {
      var p = {};
      new Intl.DateTimeFormat("en-US", {timeZone: "America/New_York", year: "numeric", month: "numeric", day: "numeric",
        hour: "numeric", minute: "numeric", hourCycle: "h23"}).formatToParts(now).forEach(function (x) { p[x.type] = +x.value; });
      var off = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(now.getTime() / 60000) * 60000;   // Eastern time's lead on UTC
      for (var k = 0; k < 7; k++) {
        var wall = Date.UTC(p.year, p.month - 1, p.day - k, 20, 30), wd = new Date(wall).getUTCDay();
        if (wd <= 4 && wall - off <= now.getTime()) return wall - off;
      }
    } catch (e) {}
    return 0;
  }
  // the list without arXiv's last announcement (GitHub's overnight runs late, or not yet come): looked for now, as by
  // pulling down (checked: when that day was found in); again after half an hour if it did not come, three times at
  // most (a holiday has none)
  function feedDue() {
    if (!feed || feedCheck || !src || !src.run || navigator.onLine === false) return;
    var seen = Date.parse(feed.checked || feed.updated || "") || 0, due = lastAnnouncement(new Date());
    if (!due || seen >= due) return;
    var a = store("feedAuto");
    a = a && a.d === due ? a : {d: due, n: 0, t: 0};
    if (a.n >= 3 || Date.now() - a.t < 30 * 60000) return;
    store("feedAuto", {d: due, n: a.n + 1, t: Date.now()});
    checkFeed(true);
  }
  // refresh (S3): GitHub reads the day's list from arXiv (feed.yml, half a minute), then, its picks not done, chooses
  // them (picks.yml, which follows by itself). The app watches both runs, their finished steps the status line's bar
  // (arXiv's part to 60%), and brings in what each wrote. Should GitHub not tell of its runs: feed.json is watched for
  // instead, as long as five minutes
  var feedCheck = null;                                // {auto, part: "arxiv" | "picks", p: 0 to 1, or null: not told}
  function checkFeed(auto) {
    if (feedCheck || !src || !src.run) return Promise.resolve();
    var c = feedCheck = {auto: !!auto, part: "arxiv", p: 0}, was = feed && feed.updated, last = 0, n = 0;
    function part(from, to) {                         // (f: 0 to 1; null: GitHub does not tell, nor is it asked to again)
      return function (f) { c.p = f === null || c.p === null ? null : Math.max(c.p, from + (to - from) * f); fitStatDraw(); };
    }
    function say(html, ms) { if (!fitStatSheet()) toast(html, ms); }          // (the sheet, open, says it itself)
    function end() {
      if (feedCheck === c) feedCheck = null;
      if (isPage(current)) renderNew(); else fitStatDraw();
    }
    function cameIn() {                               // arXiv's part is over: the list, and what to say of it
      return getJSON("feed.json", true).then(function (f) { if (f && f.updated && f.updated !== was) n = adoptFeed(f); }, function () {})
        .then(refreshNow).then(function () {          // (picks.json too)
          if (isPage(current)) renderNew();
          var ex = expectedDay();
          if (n) say(n + (n === 1 ? " new paper." : " new papers."));
          else if (!auto) say(ex && feedDay() < ex.day ? "arXiv has not posted " + weekday(ex.day) + "’s papers yet." : "No new papers since the last check.");
        });
    }
    if (isPage(current)) renderNew();
    return (src.newestRun ? src.newestRun("feed.yml") : Promise.reject()).then(function (r) { last = r ? r.id : 0; }, function () { c.p = null; })
      .then(function () { return src.run("feed.yml", {}); })
      .then(function () {
        fitStatDraw();
        return c.p === null ? "lost" : watchRun("feed.yml", last, 90000, part(0, 0.6), function (id) { last = id; });
      }, function (e) { end(); if (!auto) toast("Could not start it: " + esc(e.message)); return "no"; })
      .then(function (how) {
        if (how === "no") return;
        if (how === "failed") {
          end();
          if (!auto) say("GitHub could not read arXiv’s list. Try again in a few minutes.", 7000);
          return;
        }
        if (how !== "ok") {                           // (not told, or never seen to start: the file itself watched)
          c.p = null; fitStatDraw();
          return watchFeed(was).then(function (came) {
            if (came) return cameIn().then(end);
            end();
            if (!auto) say("It is still running on GitHub; the list comes in the next time you open the app.", 7000);
          });
        }
        return cameIn().then(function () {
          var ex = expectedDay();
          if (!picksOpen() || (ex && feedDay() < ex.day)) { end(); return; }       // (the job makes the expected day's only)
          c.part = "picks"; part(0.6, 1)(0);
          store("picksRun", Date.now());              // (D12 does not start another)
          return watchRun("picks.yml", last, 60000, part(0.6, 1)).then(refreshNow).then(function () {
            end();
            var P = picksDayOf(feedDay());
            if (auto || !P || P.complete !== false || fitStatSheet()) return;
            toastAct((P.inspire ? "INSPIRE has " + P.inspire[0] + " of " + P.inspire[1] + " papers so far" : "INSPIRE does not have all the papers yet") +
              ", so more picks may come.", "Details", openFitStat, 8000);
          });
        });
      }).catch(function () { end(); });
  }
  // a workflow's run after the run AFTER, followed every 3 seconds to its end: "ok", "failed", "none" (it did not start
  // within LEAD ms), "lost" (GitHub does not tell) or "slow" (ten minutes); onDone(0 to 1) as its steps finish
  function watchRun(workflow, after, lead, onDone, onId) {
    var t0 = Date.now(), bad = 0, mute = 0;
    return new Promise(function (end) {
      function again() { setTimeout(look, 3000); }
      function look() {
        src.newestRun(workflow).then(function (r) {
          if (!r || !(r.id > after)) { if (Date.now() - t0 > lead) end("none"); else again(); return; }
          if (onId) onId(r.id);
          if (r.status === "completed") { onDone(1); end(r.conclusion === "success" ? "ok" : "failed"); return; }
          if (Date.now() - t0 > 600000) { end("slow"); return; }
          bad = 0;
          return src.runDone(r.id).then(function (f) { mute = 0; onDone(f); }, function () { if (++mute > 1) onDone(null); }).then(again);
        }).catch(function () { if (++bad > 2) end("lost"); else again(); });
      }
      setTimeout(look, 1500);
    });
  }
  function watchFeed(was) {                           // feed.json written anew: true; not in five minutes: false
    var tries = 0;
    return new Promise(function (end) {
      var t = setInterval(function () {
        getJSON("feed.json", true).then(function (f) {
          if (f && f.updated && f.updated !== was) { clearInterval(t); end(true); }
          else if (++tries > 30) { clearInterval(t); end(false); }
        }).catch(function () { if (++tries > 30) { clearInterval(t); end(false); } });
      }, 10000);
    });
  }
  // a newer list: the days it adds on top are shown along with the ones already there (they arrive above them)
  function adoptFeed(f) {
    var old = {}, days = {};
    ((feed && feed.items) || []).forEach(function (i) { old[i.id] = 1; days[i.announced] = 1; });
    var newest = Object.keys(days).sort().pop(), added = {};
    var n = ((f && f.items) || []).filter(function (i) {
      if (newest && i.announced > newest) added[i.announced] = 1;
      return !old[i.id];
    }).length;
    if (newest) daysShown += Object.keys(added).length;
    feed = f; feedMath();
    return n;
  }
  // D12: feed.json's newest day has no picks in picks.json, or unfinished ones: GitHub asked for them (at most once in 45
  // minutes, a stamp kept on the device); picks.json watched for until it comes, then the lists read afresh (as after a
  // feed check). (With the lists' every refresh: the other devices' decisions, swipes.json)
  var picksWatching = null;
  function picksDue() {
    pullSwipes();
    if (feedCheck || !src || !src.run || navigator.onLine === false) return;          // (a check sees to it itself)
    if (!picksOpen() || Date.now() - (+store("picksRun") || 0) < 45 * 60000) return;
    store("picksRun", Date.now());
    var was = picks.updated;
    src.run("picks.yml", {}).then(function () {
      var tries = 0;
      clearInterval(picksWatching);
      picksWatching = setInterval(function () {
        getJSON("picks.json", false).then(function (p) {
          var got = p && p.updated !== was;
          if (got || ++tries > 30) { clearInterval(picksWatching); picksWatching = null; }
          if (got) refreshNow();
        }, function () { if (++tries > 30) { clearInterval(picksWatching); picksWatching = null; } });
      }, 30000);
    }, function () {});
  }

  function showConnect() {
    pane("app:new").innerHTML = '<p class="app-note">New papers appear in Explore once the library is connected.</p>';
    pane("app:library").innerHTML = '<p class="app-note">Your papers are kept in a private GitHub repo. To read them here, open the settings ' +
      '(the button at the top right) and paste an access token under <em>Library</em>.</p>' +
      '<p class="app-row"><button type="button" class="app-pill" id="open-settings">Open settings</button></p>';
    document.getElementById("open-settings").addEventListener("click", function (e) { e.stopPropagation(); openPanel("settings"); });
  }

  // The faces a paper is set in, loaded before it is laid out (at most two seconds): each that came after would have the
  // whole paper restyled and laid out again (its letters are sized by the font's x-height, its formulas in ex), a
  // second at a time on a phone for a long paper. Those its own letters need: the reading font, upright and italic
  function paperFonts(doc) {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    var fam = getComputedStyle(root).getPropertyValue("--serif").trim() || "serif", body = String(doc.body || ""), seen = new Uint8Array(65536), codes = [], chars = "";
    for (var i = 0; i < body.length; i++) { var c = body.charCodeAt(i); if (c > 32 && !seen[c]) { seen[c] = 1; codes.push(c); } }
    for (var j = 0; j < codes.length; j += 4096) chars += String.fromCharCode.apply(null, codes.slice(j, j + 4096));
    var load = Promise.all(["16px ", "italic 16px "].map(function (s) {
      return document.fonts.load(s + fam, chars).catch(function () {});
    }));
    return Promise.race([load, new Promise(function (r) { setTimeout(r, 2000); })]);
  }
  var openVer = null, offeredVer = {};
  function showPaper(key) {
    dropShell();
    var read = store("opened") || {};           // reading order, kept on this device
    read[key] = Date.now();
    store("opened", read);
    var entry = ((lib && lib.papers) || []).filter(function (x) { return keyOf(x) === key; })[0] || {key: key, path: "papers/" + key};
    openVer = entry.converted || null;
    if (entry.status === "failed") {
      buildShell(); setTab("library");
      main.innerHTML = '<p class="app-note"><strong>' + esc(entry.title || key) + "</strong> could not be converted.</p>" +
        '<pre class="app-log">' + esc(entry.error || "") + "</pre>" +
        (entry.arxiv ? '<p class="app-row"><a class="app-pill" href="https://arxiv.org/abs/' + esc(entry.arxiv.id) + '" target="_blank" rel="noopener">Open on arXiv</a></p>' : "");
      return;
    }
    dropBoot();
    root.classList.add("l2m-bar-always");
    var st0 = history.state || {}, fresh = !(st0.l2mPaper === key && typeof st0.l2mY === "number");
    // The stand-in bar's line fills as the paper is made ready, all of it: its two files coming (by their bytes, from
    // the network or a saved copy) to 70%, read in to 80%, its fonts to 85%, and its page built to the end. Building
    // holds the page still, so the line is sent on to the end just before, over about as long as building takes:
    // the browser moves it by itself meanwhile
    var size = entry.bytes || 0, got = 0, drawn = 0, lit = 0;
    function lineTo(f, ms) {
      lit = Math.max(lit, Math.min(1, f));
      var b = document.querySelector("#l2m-skel-bar .bar-progress b");
      if (!b) return;
      b.style.transitionDuration = (ms || 200) + "ms";
      b.style.transform = "translateX(" + (lit * 100 - 100).toFixed(2) + "%)";
    }
    function came(n) {
      got += n;
      if (drawn) return;
      drawn = requestAnimationFrame(function () { drawn = 0; lineTo(0.7 * Math.min(1, got / size)); });
    }
    function frames() { return new Promise(function (r) { requestAnimationFrame(function () { requestAnimationFrame(r); }); }); }
    skelBar(true);
    main.innerHTML = skelPaper();
    root.classList.add("l2m-skel-page");      // (the stand-ins fill the screen exactly; a class, not :has(), which
                                              //  would have the whole page restyled at every change in it)
    placeSkelLine();
    var docT = paperFile(key, entry, "paper.json", size && came).then(function (b) { return b.text(); });
    var mathT = paperFile(key, entry, "math.json", size && came).then(function (b) { return b.text(); }).catch(function () { return null; });
    var docP = Promise.all([docT, mathT]).then(function (t) {        // both in: read in, a frame between the two
      lineTo(0.7);
      var doc = JSON.parse(t[0]);
      lineTo(0.75);
      return frames().then(function () {
        var cache = null;
        try { cache = t[1] ? JSON.parse(t[1]) : null; } catch (e) {}
        lineTo(0.8);
        return {doc: doc, cache: cache};
      });
    });
    docP.then(function (dc) {
      var doc = dc.doc;
      return paperFonts(doc).then(function () {
        lineTo(0.85);
        // then on to the end over about as long as the page takes to build (a long paper's a second or so on a phone),
        // the move under way before building starts
        lineTo(1, Math.min(2500, 300 + String(doc.body || "").length / 700));
        return frames();
      }).then(function () { return dc.cache; }).then(function (cache) {
        if (current !== key) return;
        doc.kicker = null;                  // no label above the title in the app
        var actions = [];
        if (entry.arxiv) {
          actions.push({label: "arXiv", href: "https://arxiv.org/abs/" + entry.arxiv.id});
          actions.push({label: "PDF", href: "https://arxiv.org/pdf/" + entry.arxiv.id});
          var ins = inspire(entry.arxiv.id, entry.arxiv.categories || [entry.arxiv.primary]);
          if (ins) actions.push({label: "INSPIRE", href: ins});
        }
        dropSkelBar();                        // the real bar takes its place in the same frame
        root.classList.remove("l2m-skel-page");
        view = L2M_open({doc: doc, theme: Object.assign({}, theme, {titleblock: []}), cache: cache, key: key, kicker: null,
          base: src.kind === "site" ? (entry.path || "papers/" + key) + "/" : "",
          image: src.kind === "site" && !isOffline(key) ? null : function (name) {
            return paperFile(key, entry, "images/" + name).then(function (b) {
              // the picture's type by its name: the files come typeless (from GitHub, or a saved copy), and a browser
              // draws no SVG without it (PNG and JPEG it guesses)
              var kind = IMAGE_TYPES[(/\.(\w+)$/.exec(name) || [])[1]];
              if (kind && b.type !== kind) b = new Blob([b], {type: kind});
              var u = URL.createObjectURL(b); urls.push(u); return u;
            });
          },
          mathjax: (lib && lib.mathjax) || theme.mathjaxApp, onLibrary: backToLists, libraryHref: "./", actions: actions,
          leaving: function () { return leavingPaper === key; }, marks: marksFor(key, entry),
          lands: fresh && !!reading[key] && !location.hash});     // (its place restored here: the bar's title waits for it)
        var v = view;
        main.classList.remove("l2m-arrive"); void main.offsetWidth; main.classList.add("l2m-arrive");
        // opened afresh (not by back or forward): the place it was left, on this device or another
        if (fresh && reading[key] && !location.hash) v.ready.then(function () {
          setTimeout(function () { if (view === v) restorePlace(reading[key]); }, 60);
        });
      });
    }).catch(function (e) {
      root.classList.remove("l2m-skel-page");
      buildShell(); setTab("library");
      if (navigator.onLine === false || e instanceof TypeError || /not saved on this device/.test(e.message)) {
        // offline, and the paper not on this device: said so, with the way back; it opens once the network is back
        main.innerHTML = '<div class="app-unsaved"><h2>You’re offline</h2><p>This paper isn’t saved on this device.</p>' +
                         '<button type="button" class="app-pill">Back to Library</button></div>';
        var away = main.querySelector(".app-unsaved");
        away.querySelector("button").addEventListener("click", function () { backToLists(); });
        window.addEventListener("online", function () { if (main.contains(away)) location.reload(); }, {once: true});
        return;
      }
      main.innerHTML = '<p class="app-note">Cannot open this paper: ' + esc(e.message) + "</p>";
    });
  }

  // ---------------------------------------------------------------- moving around
  // A history entry names what it shows: a paper's key, or "app:library" / "app:new".
  function isPage(k) { return !k || String(k).indexOf("app:") === 0; }
  function wanted() {
    var q = new URLSearchParams(location.search);
    var p = q.get("p") || (q.get("doc") || "").replace(/^papers\//, "").replace(/\/(paper\.json)?$/, "");
    if (p) return p;
    if (q.get("v") === "new") return "app:new";
    return (history.state || {}).l2mPaper || "app:library";     // an artifact's address cannot carry ?p
  }
  function close(save) {
    dropSkelBar();
    if (view && current && !isPage(current)) savePlace(current, true);
    if (view) { view.close(save); view = null; }
    urls.forEach(function (u) { URL.revokeObjectURL(u); });
    urls = [];
  }
  // into a paper the page moves in from the right; back out to the lists it comes from the left
  function enter(dir) {
    root.classList.remove("l2m-in-fwd", "l2m-in-back");
    void root.offsetWidth;
    root.classList.add(dir > 0 ? "l2m-in-fwd" : "l2m-in-back");
    clearTimeout(enter.t);
    enter.t = setTimeout(function () { root.classList.remove("l2m-in-fwd", "l2m-in-back"); }, 420);
  }
  // into a paper and back out: the old page slides away as the new one slides in, and the bar changes in place
  // (the browser's page transitions; where it has none, the new page alone slides in)
  function show(k, save) {
    var cross = current !== null && current !== undefined && isPage(current) !== isPage(k);
    var reduced = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (cross && document.startViewTransition && !reduced) {
      // leaving a paper: its second view, closed, goes first (the transition's pictures need not style a copy of the paper)
      var pk = isPage(k) && document.getElementById("l2m-peek");
      if (pk && !pk.classList.contains("open")) pk.remove();
      root.classList.add("l2m-vt");
      root.classList.toggle("l2m-vt-back", isPage(k));
      try {
        var vt = document.startViewTransition(function () { showNow(k, save, false); });
        vt.finished.then(done, done);
      } catch (e) { done(); showNow(k, save, true); }
      return;
    }
    showNow(k, save, cross);
    function done() { root.classList.remove("l2m-vt", "l2m-vt-back"); }
  }
  function showNow(k, save, slideIn) {
    var was = current;
    if (isPage(k) && appNext) setTimeout(offerApp, 700);   // (a new release that came while reading: offered now)
    root.classList.remove("l2m-skel-page");
    // leaving the library for a paper: where its rows sit, taken before anything changes the page's layout (the
    // lists' own width goes with l2m-app-lists), for the slide on the way back
    if (was === "app:library" && !isPage(k)) libTops = measureLibrary() || libTops;
    close(save);
    current = k;
    if (slideIn) enter(isPage(k) ? -1 : 1);
    if (!isPage(k)) root.classList.remove("l2m-app-lists");
    if (isPage(k)) {
      showLists(k === "app:new" ? k : "app:library", listMove);
      listMove = false;
      return;
    }
    window.scrollTo(0, 0);                  // the viewer puts a paper back where it was left
    if (!/^[\w.~-]+$/.test(k)) { buildShell(); setTab("library"); main.innerHTML = '<p class="app-note">That is not a paper in this library.</p>'; return; }
    if (!src) { current = "app:library"; showLists(current, false); return; }
    showPaper(k);
  }
  var listMove = false;                      // the next show() moves between the two lists
  function refresh() { if (isPage(current)) showLists(current === "app:new" ? current : "app:library", false); }
  var fromList = false;                     // the open paper was opened from Library or New
  var newAboveLibrary = false;
  var toLibrary = false;                    // the bar's back button is on its way down to Library
  var leavingPaper = null;                  // ... stepping back past this paper's entries              // the history has Library right below the New entry
  function backToLists(steps) {             // steps: the jumps made inside the paper, stepped over too
    // the list's own history entry, where it was left; opened from New, on down to Library (one step below it)
    if (fromList) {
      // on down past every entry the paper made (a jump from its contents leaves one more than it counts)
      leavingPaper = current;
      toLibrary = current !== null && newAboveLibrary;
      history.go(-1 - (steps || 0));
      return;
    }
    close();                                // opened from a link: the library takes the paper's place
    try { history.replaceState({l2mPaper: "app:library"}, "", location.pathname); } catch (e) {}
    libView = "all";
    show("app:library");
  }
  function go(pageName, key) {
    fromList = !!key && isPage(current);
    closePanel("jump");
    close();                                // saves the reading place in the entry being left
    var k = key || "app:" + pageName;
    if (k === current) return;
    listMove = isPage(current) && isPage(k);
    if (k === "app:library" && current === "app:new" && newAboveLibrary) {
      newAboveLibrary = false;
      history.back();                       // New was one step above Library: step back down to it
      return;
    }
    if (listMove) newAboveLibrary = k === "app:new";
    var url = key ? "?p=" + encodeURIComponent(key) : pageName === "new" ? "?v=new" : location.pathname;
    try { history.pushState({l2mPaper: k}, "", url); } catch (e) {}
    if (k === "app:library") libView = "all";     // (its plain address: All)
    show(k);
  }
  document.addEventListener("click", function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (e.target.closest && e.target.closest("a.app-ext")) return;      // INSPIRE and the like open as links
    var a = e.target.closest && e.target.closest("[data-p], [data-go], [data-convert]");
    if (!a) return;
    e.preventDefault();
    if (a.hasAttribute("data-convert")) { a.disabled = true; a.classList.add("app-busy-btn"); a.innerHTML = SPIN; convert([a.getAttribute("data-convert")], {choose: true}); return; }
    if (a.hasAttribute("data-p")) go(null, a.getAttribute("data-p"));
    else go(a.getAttribute("data-go"));
  });
  window.addEventListener("popstate", function (e) {
    if (skipPop) { skipPop = false; return; }
    if (appSheetOpen) { closeAppSheet("pop"); return; }  // back closes the open sheet, nothing else
    if (panelOpen) { closePanel("pop"); return; }       // back closes the open panel, nothing else
    if (shell && shell.querySelector("#app-bar").classList.contains("searching")) { searching(false, "pop"); return; }
    var k = (e.state && e.state.l2mPaper) || wanted();
    if (k === "app:library") {                      // (the folder its address names)
      var f = urlFolder();
      if (f !== libView) { libView = f; if (current === "app:library") { renderLibrary(); return; } }
    }
    if (leavingPaper) {
      if (k === leavingPaper) { history.back(); return; }   // still one of the paper's own entries
      leavingPaper = null;
    }
    if (toLibrary) {
      toLibrary = false;
      if (k === "app:new") { newAboveLibrary = false; history.back(); return; }   // passing New on the way
    }
    if (k === current) return;              // a step inside the open paper: nav.js handles it
    listMove = isPage(current) && isPage(k);
    if (k === "app:library") newAboveLibrary = false;
    else if (k === "app:new") newAboveLibrary = true;
    show(k, false);                         // the entry has already changed: nothing to save into it
  });
  // swiping sideways on Library / New: the strip with both lists follows the finger
  var sw = null;
  // New's pinned date, while a swipe moves between the tabs: the bar grows and shrinks with the finger
  // each list's pinned header, known while the other list shows, so a swipe can bring it in bit by bit
  var pinned = {days: {}, apply: function () { if (isPage(current)) joinBar(current); }};
  function pinnedMix(pageAt) {                // pageAt: where the track is, 0 = Library, 1 = New (in between while swiping)
    var dl = pinned.days["app:library"], dn = pinned.days["app:new"];
    if (!shell || !(dl || dn)) return;
    var wn = Math.max(0, Math.min(1, pageAt)), wl = 1 - wn;
    var bar = shell.querySelector("#app-bar"), row = bar.querySelector(".app-bar-day");
    var h = wl * (dl ? dl.h : 0) + wn * (dn ? dn.h : 0), pad = 19 * (wl * (dl ? 1 : 0) + wn * (dn ? 1 : 0));
    // the words: the nearer list's header; where both lists have one, it fades out and the other's in at the middle
    var near = wn >= wl ? dn : dl, far = wn >= wl ? dl : dn, w = Math.max(wn, wl), d = near || far;
    var op = near ? (near.op === undefined ? 1 : near.op) * (far ? 2 * w - 1 : w) : (far.op === undefined ? 1 : far.op) * (1 - w);
    if (row.textContent !== d.text) row.innerHTML = "<span>" + esc(d.text) + "</span>";
    if (d.x >= 0 && d.x < 400) row.style.paddingLeft = d.x.toFixed(2) + "px";     // in place all through the slide
    bar.classList.add("joined");
    bar.classList.remove("settled");
    row.style.transition = "none";
    row.style.height = h + "px";
    row.style.paddingTop = pad + "px";
    row.style.opacity = String(op);
    row.style.transform = "";
  }
  function follow(ms) {                     // the track is sliding by itself: the bar follows it frame by frame
    var t = main.querySelector(".app-track"), end = Date.now() + ms;
    if (!t || !(pinned.days["app:library"] || pinned.days["app:new"])) { pinnedSettle(); return; }
    pinned.following = true;
    (function frame() {
      var m = new DOMMatrix(getComputedStyle(t).transform), w = main.clientWidth || 1;
      pinnedMix(Math.max(0, Math.min(ORDER.length - 1, -m.m41 / w)));
      if (Date.now() < end) requestAnimationFrame(frame);
      else { pinned.following = false; pinnedSettle(); }
    })();
  }
  function pinnedSettle() {                   // the swipe is over: the bar eases to where the tab it lands on has it
    if (!shell) return;
    var row = shell.querySelector(".app-bar-day");
    row.style.transition = row.style.paddingTop = "";
    pinned.apply();
  }
  main.addEventListener("touchstart", function (e) {
    var t = main.querySelector(".app-track");
    if (!t || !isPage(current) || panelOpen || e.touches.length !== 1) { sw = null; return; }
    var chipsRow = e.target.closest && e.target.closest(".lib-folders");
    if (chipsRow && chipsRow.scrollWidth > chipsRow.clientWidth + 2) { sw = null; return; }   // (the chips scroll)
    if (e.target.closest && e.target.closest(".pick-card[data-top]")) { sw = null; return; }   // (a pick's card: dragged itself, D5)
    sw = {x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now(), dir: null, track: t,
          i: Math.max(0, ORDER.indexOf(current)), w: main.clientWidth};
  }, {passive: true});
  function swipeMove(e) {
    if (!sw) return;
    var dx = e.touches[0].clientX - sw.x, dy = e.touches[0].clientY - sw.y;
    if (!sw.dir && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
      sw.dir = Math.abs(dx) > 1.2 * Math.abs(dy) ? "x" : "y";
      if (sw.dir === "x") ensureNew();                        // (Explore about to come in sight: drawn now if not yet)
    }
    if (sw.dir !== "x") return;
    e.preventDefault();
    var next = sw.i - Math.sign(dx);
    if (next < 0 || next >= ORDER.length) dx *= 0.25;   // nothing that way: it only gives a little
    sw.track.style.transition = "none";
    sw.track.style.transform = "translateX(" + (-sw.i * sw.w + dx) + "px)";
    pinnedMix(Math.max(0, Math.min(ORDER.length - 1, sw.i - dx / sw.w)));
  }
  function endSwipe(e) {
    if (!sw || sw.dir !== "x") { sw = null; return; }
    var dx = (e && e.changedTouches ? e.changedTouches[0].clientX : sw.x) - sw.x, fast = Date.now() - sw.t < 300;
    var to = sw.i - Math.sign(dx), s0 = sw;
    sw = null;
    if (to >= 0 && to < ORDER.length && (Math.abs(dx) > s0.w * 0.25 || (fast && Math.abs(dx) > 30))) {
      s0.track.style.transition = "transform 280ms cubic-bezier(0.2, 0.8, 0.2, 1)";
      s0.track.style.transform = "translateX(" + (-to * s0.w) + "px)";
      go(ORDER[to].slice(4));
    } else {
      place(current, true);
    }
    follow(320);
  }
  main.addEventListener("touchend", endSwipe);
  main.addEventListener("touchcancel", endSwipe);

  // pull to refresh: at the top of a list, pulling down brings a round refresh chip down from under the bar; its arrow
  // turns with the pull; let go past the mark and it spins while the list is refreshed (Library: the lists fetched
  // afresh; Explore: GitHub asked to check arXiv), else it goes back
  var PULL_AT = 72, pull = null;
  function pullChip() {
    var c = document.getElementById("app-pull");
    if (!c && shell) {
      c = document.createElement("div");
      c.id = "app-pull"; c.className = "app-pull glass glass-round"; c.setAttribute("aria-hidden", "true");
      c.innerHTML = "<span>" + ((theme.icons || {}).refresh || "&#8635;") + "</span>";
      shell.appendChild(c);
    }
    return c;
  }
  function pullList(d, instant) {           // the list itself is drawn down with the pull
    var inner = pull && pull.pane ? pull.pane.querySelector(".app-pane-in") : pullList.el;
    if (!inner) return;
    pullList.el = inner;
    inner.style.transition = instant ? "none" : "transform 320ms cubic-bezier(0.2, 0.8, 0.2, 1)";
    inner.style.transform = d ? "translateY(" + d + "px)" : "";
  }
  function pullShow(d, instant) {
    var c = pullChip(); if (!c) return;
    var f = Math.min(1, d / PULL_AT);
    pullList(d, instant);
    c.classList.toggle("no-anim", !!instant);
    c.style.transform = "translate(-50%, " + (d / 2 - 20) + "px) scale(" + (0.6 + 0.4 * Math.min(1, f * 1.2)) + ")";
    c.style.opacity = String(Math.min(1, f * 1.4));
    c.firstChild.style.transform = "rotate(" + (d * 3.2) + "deg)";
    c.classList.toggle("armed", d >= PULL_AT);
  }
  function pullHide() {
    var c = pullChip(); if (!c) return;
    c.classList.remove("no-anim", "armed", "spinning");
    c.classList.add("leaving");
    c.style.transform = "translate(-50%, -20px) scale(0.2)";
    c.style.opacity = "0";
    pullList(0, false);
    setTimeout(function () { c.classList.remove("leaving"); c.style.transform = "translate(-50%, -44px) scale(0.6)"; }, 260);
  }
  main.addEventListener("touchstart", function (e) {
    var pe = e.target.closest && e.target.closest(".app-pane");
    pull = null;
    if (!pe || !isPage(current) || panelOpen || e.touches.length !== 1 || pe.scrollTop > 0 || !src) return;
    if (shell && shell.querySelector("#app-bar").classList.contains("searching")) return;
    if (pullChip().classList.contains("spinning")) return;
    if (e.target.closest(".lib-folder")) return;                     // (a chip: dragged, not a pull)
    pull = {y: e.touches[0].clientY, x: e.touches[0].clientX, pane: pe, d: 0, on: false};
  }, {passive: true});
  function pullMove(e) {
    if (!pull) return;
    var dy = e.touches[0].clientY - pull.y, dx = e.touches[0].clientX - pull.x;
    if (!pull.on) {
      if (Math.abs(dx) > Math.abs(dy) || dy < 6 || pull.pane.scrollTop > 0) { if (Math.abs(dx) > 8 || dy < -6) pull = null; return; }
      pull.on = true;
    }
    e.preventDefault();
    pull.d = Math.max(0, dy * 0.55);           // it gives, then resists
    pullShow(pull.d, true);
  }
  function pullEnd() {
    if (!pull || !pull.on) { pull = null; return; }
    var p0 = pull; pull = null;
    if (p0.d < PULL_AT) { pullShow(0, false); return; }
    // let go past the mark: the chip gives way to the list's loading bar (the list springs back at once)
    pullList.el = p0.pane.querySelector(".app-pane-in");
    pullHide();
    if (current === "app:new") checkFeed(); else refreshLists();
  }
  main.addEventListener("touchend", pullEnd);
  main.addEventListener("touchcancel", pullEnd);

  // desktop: the same pull by dragging the list down with the mouse, from its top (scrolling never pulls); the drag
  // begins only once the pointer has moved down, so a click on a link, or selecting text, stays as it was
  var mousePull = null;
  main.addEventListener("pointerdown", function (e) {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    var pe = e.target.closest && e.target.closest(".app-pane");
    if (!pe || !isPage(current) || panelOpen || !src || pe.scrollTop > 0 || pull) return;
    if (pullChip() && pullChip().classList.contains("spinning")) return;
    if (e.target.closest(".lib-folder")) return;                     // (a chip: dragged, not a pull)
    mousePull = {pane: pe, x: e.clientX, y: e.clientY, id: e.pointerId, on: false};
  });
  window.addEventListener("pointermove", function (e) {
    if (!mousePull || e.pointerId !== mousePull.id) return;
    var dy = e.clientY - mousePull.y, dx = e.clientX - mousePull.x;
    if (!mousePull.on) {
      if (Math.abs(dx) > 10 || dy < -6) { mousePull = null; return; }      // sideways or up: not a pull
      if (dy < 8) return;
      mousePull.on = true;
      mousePull.pane.style.cursor = "grabbing";        // (no text selection meanwhile: the listener below; a class on the
                                                        // page's root would restyle every element as the pull starts and ends)
      var sel = window.getSelection && window.getSelection(); if (sel) sel.removeAllRanges();
    }
    e.preventDefault();
    mousePull.d = Math.max(0, (dy - 8) * 0.55);
    pull = {pane: mousePull.pane, on: true, d: mousePull.d};
    pullShow(mousePull.d, true);
    pull = null;
  });
  document.addEventListener("selectstart", function (e) { if (mousePull && mousePull.on) e.preventDefault(); });
  function mousePullEnd(e) {
    if (!mousePull || (e && e.pointerId !== mousePull.id)) return;
    var m = mousePull; mousePull = null;
    if (!m.on) return;
    m.pane.style.cursor = "";
    // the click this release makes is the pull's, not a link's
    var stop = function (ev) { ev.preventDefault(); ev.stopPropagation(); window.removeEventListener("click", stop, true); };
    window.addEventListener("click", stop, true);
    setTimeout(function () { window.removeEventListener("click", stop, true); }, 300);   // (no click came: none eaten later)
    pull = {pane: m.pane, on: true, d: m.d || 0};
    pullEnd();
  }
  window.addEventListener("pointerup", mousePullEnd);
  window.addEventListener("pointercancel", mousePullEnd);

  // wide screens: the wheel over the margins beside the lists scrolls the list shown
  document.addEventListener("wheel", function (e) {
    if (!isPage(current) || panelOpen || !shell || main.contains(e.target) || shell.contains(e.target)) return;
    var pe = main.querySelector('[data-pane="' + current + '"]');
    if (pe) pe.scrollTop += e.deltaY;
  }, {passive: true});
  window.addEventListener("resize", function () {
    if (shell) { setBarH(); slide(shell.querySelector(".app-tabs")); }
  });

  // ---------------------------------------------------------------- start
  // The lists come at once from the copies kept on this device; the fresh ones follow from the network, and
  // the lists are drawn again only if they changed. With nothing kept yet, stand-ins show while they come.
  // (picks.json and taste.json: the daily picks, D1–D12; either may not exist)
  var LISTS = ["library.json", "feed.json", "config.json", "picks.json", "taste.json", "swipes.json"], listText = [null, null, null, null, null, null];
  function useLists(t) {
    lib = t[0] ? JSON.parse(t[0]) : {papers: []};
    setTimeout(tellFailures, 800);
    feed = t[1] ? JSON.parse(t[1]) : null;
    config = t[2] ? JSON.parse(t[2]) : null;
    var top = freshIn && current === "app:new" && t[3] !== listText[3] && deck.wrap && deck.wrap.querySelector(".pick-card[data-top]");
    if (top) deck.front = top.getAttribute("data-id");      // S6: new picks join the deck under the card being read
    picksIn(t[3], t[4]);
    if (t[5] && t[5] !== listText[5]) {                // (the other devices' decisions, with ours still to be written on top)
      try { swipes = applyOps(JSON.parse(t[5]), swipeOps); store("pickSwipes", swipes); } catch (e) {}
    }
    listText = t;
  }
  function savedLists() {
    return Promise.all(LISTS.map(function (p) {
      return fromCache(p).then(function (r) { return r.text(); }, function () { return null; });
    }));
  }
  var freshIn = false;                       // (the lists are as the library has them, not yet only the copies kept here)
  function freshLists() {
    return Promise.all(LISTS.map(function (p, i) {
      return src.blob(p).then(function (b) {
        return b.text().then(function (t) { if (t !== listText[i]) remember(p, b); return t; });   // (kept anew only if changed)
      }, function () { return listText[i]; });
    }));
  }
  function load() {                          // (also used when the settings change the library)
    if (!src) return Promise.resolve();
    // (the reading places asked for along with the lists, not after them; taken in after them, as before)
    var asked = src.readWithSha ? src.readWithSha("reading.json") : null;
    if (asked) asked.catch(function () {});
    return freshLists().then(function (t) { useLists(t); freshIn = true; return pullReading(asked); });
  }
  function standIns(k) {
    buildShell();
    root.classList.add("l2m-app-lists");
    setTab(k.slice(4));
    pane("app:library").innerHTML = skelRows(5, 3);
    pane("app:new").innerHTML = skelRows(5, 11);
    place(k, false);
  }
  // The app's fonts are loaded before anything is shown (the loading screen stays the moment they take, at most two
  // seconds): a face that came later would have the whole page restyled and laid out again (a paper's letters are
  // sized by the font's x-height, its formulas in ex), for a long paper a second or more on a phone. The app's own face
  // (the lists'), for Latin, its accents and Greek, and the font list's previews (a kilobyte or two each); the reading
  // font comes with a paper, upright and italic with all its letters, before it is laid out (paperFonts: waiting for
  // it here held the lists back by up to 2 s, and some 460 KB, on a first visit)
  var fontsIn = Promise.resolve();
  function appFonts() {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    var ui = getComputedStyle(root).getPropertyValue("--ui").trim() || "sans-serif";
    var text = "AaQqZz019 \u00c0\u00e0\u00c9\u00e9\u00d6\u00f6\u00c7\u00e7 \u0100\u0101\u0118\u0119\u0141\u0142\u0160\u0161\u017d\u017e \u0391\u03b1\u0392\u03b2\u0393\u03b3\u03a9\u03c9";
    var asks = [document.fonts.load("16px " + ui, text).catch(function () {})];
    document.fonts.forEach(function (f) { if (/^["']?l2m-pv-/.test(f.family)) asks.push(f.load().catch(function () {})); });
    return Promise.race([Promise.all(asks), new Promise(function (r) { setTimeout(r, 2000); })]);
  }
  // this release's files are asked for by name and release, so the app's offline copy can answer at once
  var REL = (function () {
    try { var v = new URL(document.currentScript.src).searchParams.get("v"); return v && v !== "__RELEASE__" ? v : ""; } catch (e) { return ""; }
  })();
  var themeP = theme ? Promise.resolve(theme) : fetch("theme.json" + (REL ? "?v=" + REL : "")).then(function (r) { return r.json(); });
  // a site with its own library.json next to the page; not asked when a GitHub library is set up here
  var ghSet = store("site") !== location.pathname && store("repo") && store("token");
  var siteP = ghSet ? Promise.resolve(false) : fetch("library.json", {cache: "no-cache"}).then(function (r) { return r.ok; }, function () { return false; });
  Promise.all([themeP, siteP]).then(function (r) {
    theme = r[0];
    if (window.L2M_initPrefs) L2M_initPrefs(theme);
    fontsIn = appFonts();                     // (the reading font now known)
    if ("scrollRestoration" in history) history.scrollRestoration = "manual";
    if (r[1]) store("site", location.pathname);
    // offline, a site is still a site: its lists and saved papers come from this device
    if (r[1] || store("site") === location.pathname) src = staticSource();
    else if (store("repo") && store("token")) src = githubSource(store("repo"), store("token"));
    if (!src) return;
    return savedLists().then(function (t) {
      if (t[0]) { useLists(t); return; }
      var k0 = wanted();
      if (isPage(k0)) standIns(k0);
      return freshLists().then(useLists);
    });
  }).then(function () { return fontsIn; }).then(function () {
    var k = wanted();
    try {
      if (k === "app:library" && libView !== "all" && !(history.state || {}).l2mFolderStep) {
        // opened on a folder's address: All goes underneath, so back leads to it first
        history.replaceState({l2mPaper: "app:library"}, "", location.pathname);
        history.pushState({l2mPaper: "app:library", l2mFolderStep: true}, "", "?f=" + encodeURIComponent(libView));
      } else if (k !== "app:library" && !(history.state || {}).l2mPaper) {
        // opened straight on New or on a paper: the library goes underneath, so back leads to it (a paper's #… kept:
        // the place it names)
        var hash = location.hash;
        history.replaceState({l2mPaper: "app:library"}, "", location.pathname);
        history.pushState({l2mPaper: k}, "", k === "app:new" ? "?v=new" : "?p=" + encodeURIComponent(k) + hash);
        if (k === "app:new") newAboveLibrary = true; else fromList = true;
      } else {
        history.replaceState(Object.assign({}, history.state || {}, {l2mPaper: k}), "", k === "app:new" && asked ? "?v=new" : undefined);
      }
    } catch (e) {}
    show(k);
    watch();
    if (!src) return;
    setTimeout(sendPendingMarks, 4000);
    // then, quietly: the fresh lists and the reading places from the other devices
    var before = listText.join("\u0000"), order = listState();
    freshLists().then(function (t) {
      var changed = t.join("\u0000") !== before;
      if (changed) {
        var oldFeed = feed;
        useLists(t);
        if (feed && oldFeed) { var f = feed; feed = oldFeed; adoptFeed(f); }
      }
      freshIn = true;
      feedDue();
      picksDue();
      askedFresh = true;
      showAsked();
      return pullReading().then(function () {
        if ((changed || listState() !== order) && isPage(current)) refresh();
      });
    });
  }).catch(function (e) {
    main.innerHTML = '<p class="app-note">Cannot start: ' + esc(e.message || e) + "</p>";
  });
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("sw.js").catch(function () {});
  }
  // installed on the home screen: the app's storage (papers kept offline, the app itself) asked to be kept, not
  // cleared when the device runs short or the app goes unused for a while (granted to installed apps without asking)
  if ((window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone) {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
  }
})();
