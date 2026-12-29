#!/usr/bin/env python3
"""epsilon_library: a library of Epsilon papers kept in a folder (the private repo erezu1/epsilon-library).

    python3 epsilon_library.py convert 2609.28331 2609.28280     # arXiv papers: fetch, convert, add
    python3 epsilon_library.py convert outdated                  # reconvert papers made by an older converter
    python3 epsilon_library.py add-draft path/to/paper.tex        # copy a LaTeX project in, convert it
    python3 epsilon_library.py drafts                            # convert drafts whose sources changed
    python3 epsilon_library.py feed                              # refresh feed.json (new papers in your categories)
    python3 epsilon_library.py remove 2609.28331 bf_any_N         # take papers out (their files and sources)
    python3 epsilon_library.py list
    python3 epsilon_library.py notes [KEY]                       # the reader's marks and notes (epsilon_notes.py)
    python3 epsilon_library.py text KEY [--section 2.3]          # a paper's text as the app reads it
    python3 epsilon_library.py mark KEY "words" --note "..."     # a mark from here (by Claude), written at once
    python3 epsilon_library.py unmark KEY ID

Options: --library DIR (default: the current folder), --push (commit and push the changes with git).

The folder:
    config.json      {"categories": ["hep-th"], "crossLists": false}   what the feed follows
    library.json     the papers, for the app's list (titles and abstracts with their math drawn, each paper's size)
    feed.json        new arXiv papers in the categories, the last few announcements
    papers/<key>/    each paper's document (paper.json, images/, math.json)
    notes/<key>.json the reader's marks and notes on it (the app writes them; kept when the paper is removed)
    sources/arxiv/<key>/src.bin, sources/drafts/<name>/   what they were made from, to reconvert later
"""

import argparse
import datetime
import gzip
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from epsilon_convert import __version__ as CONVERTER, tex_accents  # noqa: E402

UA = "epsilon-library/1.0 (+https://github.com/erezu1/epsilon)"
ARXIV_ID = re.compile(r"^(\d{4}\.\d{4,5}|[a-z-]+(\.[A-Z]{2})?/\d{7})(v\d+)?$")
DEFAULT_CONFIG = {"categories": ["hep-th"], "crossLists": False}
FEED_DAYS = 30                 # how long announcements stay in feed.json


def now():
    return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()


def say(msg):
    print(msg, file=sys.stderr, flush=True)


# ---------------------------------------------------------------- the library folder
class Library:
    def __init__(self, root):
        self.root = Path(root).resolve()

    def read(self, name, default):
        f = self.root / name
        return json.loads(f.read_text()) if f.exists() else default

    def write(self, name, data):
        (self.root / name).write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n")

    def config(self):
        c = dict(DEFAULT_CONFIG)
        c.update(self.read("config.json", {}))
        return c

    def index(self):
        return self.read("library.json", {"name": "Epsilon", "papers": []})

    def put(self, entry):
        lib = self.index()
        lib["papers"] = [p for p in lib["papers"] if p["key"] != entry["key"]] + [entry]
        lib["papers"].sort(key=lambda p: p.get("added", ""), reverse=True)
        self.write("library.json", draw_list(lib, self.root, only=entry["key"]))     # (the others as they were drawn)

    def entry(self, key):
        return next((p for p in self.index()["papers"] if p["key"] == key), None)


# ---------------------------------------------------------------- arXiv
def http_get(url, tries=3):
    for k in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/atom+xml, application/xml;q=0.9, */*;q=0.8"})
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read()
        except (urllib.error.URLError, TimeoutError) as e:
            # a refusal (4xx, but "too many requests") will not change on asking again
            if k == tries - 1 or (isinstance(e, urllib.error.HTTPError) and 400 <= e.code < 500 and e.code != 429):
                raise
            say("  retrying %s (%s)" % (url, e))
            time.sleep(5 * (k + 1))


def arxiv_key(aid):
    return re.sub(r"v\d+$", "", aid).replace("/", "_")


def page_text(h):
    import html as H
    return re.sub(r"\s+", " ", H.unescape(re.sub(r"<[^>]+>", "", h or ""))).strip()


def abs_meta(aid):
    """The same, read from the paper's page on arxiv.org (when the API refuses, as it does for GitHub's machines)."""
    import html as H
    base = re.sub(r"v\d+$", "", aid)
    page = http_get("https://arxiv.org/abs/" + base).decode("utf-8", "replace")
    meta = lambda name: [H.unescape(m) for m in re.findall(r'<meta name="%s" content="([^"]*)"' % name, page)]
    if not meta("citation_title"):
        raise ValueError("arXiv has no paper %s" % aid)

    def name(a):                       # "Last, First" -> "First Last"
        return " ".join(reversed([x.strip() for x in a.split(",", 1)])) if "," in a else a
    ab = re.search(r'<blockquote class="abstract[^"]*">(.*?)</blockquote>', page, re.S)
    subj = re.search(r'<td class="tablecell subjects">(.*?)</td>', page, re.S)
    cats = re.findall(r"\(([a-z-]+(?:\.[A-Za-z-]+)?)\)", page_text(subj.group(1)) if subj else "")
    prim = re.search(r'<span class="primary-subject">[^<]*\(([^)]+)\)</span>', page)
    ver = re.search(r"\[v(\d+)\]", page)
    date = (meta("citation_date") or meta("citation_online_date") or [""])[0].replace("/", "-")
    return {"id": base, "version": ver.group(1) if ver else None,
            "title": re.sub(r"\s+", " ", meta("citation_title")[0]).strip(),
            "authors": [name(a) for a in meta("citation_author")],
            "abstract": re.sub(r"^Abstract:\s*", "", page_text(ab.group(1)) if ab else ""),
            "primary": prim.group(1) if prim else (cats[0] if cats else None), "categories": cats, "published": date[:10]}


API_REFUSED = False          # the arXiv API turns some machines away (GitHub's): then only the paper's page


def arxiv_meta(aid):
    """Title, authors, abstract, categories and dates from the arXiv API (or the paper's page)."""
    global API_REFUSED
    if not API_REFUSED:
        try:
            return api_meta(aid)
        except (urllib.error.URLError, ET.ParseError) as e:
            say("  the arXiv API refused (%s); reading the paper's page" % e)
            API_REFUSED = True
    return abs_meta(aid)


def api_meta(aid):
    xml = http_get("https://export.arxiv.org/api/query?id_list=" + re.sub(r"v\d+$", "", aid))
    ns = {"a": "http://www.w3.org/2005/Atom", "x": "http://arxiv.org/schemas/atom"}
    e = ET.fromstring(xml).find("a:entry", ns)
    if e is None or e.find("a:title", ns) is None:
        raise ValueError("arXiv has no paper %s" % aid)
    clean = lambda t: re.sub(r"\s+", " ", t or "").strip()
    full = e.find("a:id", ns).text.rsplit("/abs/", 1)[-1]
    prim = e.find("x:primary_category", ns)
    return {"id": re.sub(r"v\d+$", "", full), "version": (re.search(r"v(\d+)$", full) or [None, None])[1],
            "title": clean(e.find("a:title", ns).text),
            "authors": [tex_accents(clean(a.find("a:name", ns).text)) for a in e.findall("a:author", ns)],
            "abstract": clean(e.find("a:summary", ns).text),
            "primary": prim.get("term") if prim is not None else None,
            "categories": [c.get("term") for c in e.findall("a:category", ns)],
            "published": clean(e.find("a:published", ns).text)[:10]}


def unpack(raw, dest):
    """An arXiv source download: a tar archive, a gzipped single .tex file, or a PDF."""
    dest.mkdir(parents=True, exist_ok=True)
    try:
        with tarfile.open(fileobj=io.BytesIO(raw)) as t:
            try:
                t.extractall(dest, filter="data")
            except TypeError:                      # Python without extraction filters
                t.extractall(dest, members=[m for m in t.getmembers()
                                            if not (m.name.startswith("/") or ".." in Path(m.name).parts)])
    except tarfile.ReadError:
        data = gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw
        (dest / ("paper.pdf" if data[:4] == b"%PDF" else "main.tex")).write_bytes(data)


def main_tex(folder):
    """The main file: the longest .tex with \\documentclass and \\begin{document}."""
    cands = []
    for f in Path(folder).rglob("*.tex"):
        t = f.read_text(errors="replace")
        if (re.search(r"^[^%\n]*\\document(?:class|style)", t, re.M) and "\\begin{document}" in t) or \
                re.search(r"^[ \t]*\\input\s+(harvmac|lanlmac)\b", t, re.M):          # (a harvmac paper is read too)
            cands.append((len(t), str(f)))
    if not cands:                      # (\\documentclass in a file it takes in: \\input{preamble}, then the paper)
        for f in Path(folder).rglob("*.tex"):
            t = f.read_text(errors="replace")
            for m in re.finditer(r"^[^%\n]*\\(?:input|include)\s*\{?\s*([^\s{}%]+)", t.split("\\begin{document}")[0], re.M):
                g = f.parent / (m.group(1) if m.group(1).endswith(".tex") else m.group(1) + ".tex")
                if "\\begin{document}" in t and g.is_file() and re.search(r"^[^%\n]*\\documentclass", g.read_text(errors="replace"), re.M):
                    cands.append((len(t), str(f)))
    return Path(max(cands)[1]) if cands else None


def run_converter(tex, out, kicker, title=None, meta=None):
    cmd = [sys.executable, str(HERE / "epsilon_convert.py"), str(tex), "-o", str(out), "-q"]
    if kicker:
        cmd += ["--kicker", kicker]
    if title:
        cmd += ["--title", title]
    if meta:                                      # (arXiv's, for a title page drawn by hand)
        cmd += ["--fallback-title", meta.get("title") or "", "--fallback-authors", "; ".join(meta.get("authors") or [])]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=1800)
    ok = r.returncode == 0 and (Path(out) / "paper.json").exists()
    return ok, (r.stdout + r.stderr).strip()


def convert_arxiv(lib, aid, refetch=True):
    key = arxiv_key(aid)
    src_dir = lib.root / "sources" / "arxiv" / key
    say("%s: %s" % (key, "fetching" if refetch else "reconverting"))
    meta = arxiv_meta(aid)
    time.sleep(1)                                  # arXiv asks for a pause between requests
    if refetch or not (src_dir / "src.bin").exists():
        raw = http_get("https://arxiv.org/e-print/" + aid)
        src_dir.mkdir(parents=True, exist_ok=True)
        (src_dir / "src.bin").write_bytes(raw)
    entry = {"key": key, "path": "papers/" + key, "kind": "arxiv", "title": meta["title"],
             "titleHtml": math_html([meta["title"]])[0][0] if "$" in meta["title"] else None,
             "authors": meta["authors"], "arxiv": meta, "added": (lib.entry(key) or {}).get("added") or now()}
    with tempfile.TemporaryDirectory(prefix="l2m-src-") as tmp:
        unpack((src_dir / "src.bin").read_bytes(), Path(tmp))
        tex = main_tex(tmp)
        if tex is None:
            plain = any(re.search(r"^\s*\\input\s+(harvmac|lanlmac|phyzzx|amstex|jnl)\b|\\bye(?![A-Za-z])", f.read_text(errors="replace"), re.M)
                        for f in Path(tmp).rglob("*.tex"))
            entry.update(status="failed", error="written in plain TeX, not LaTeX (the converter reads LaTeX only)" if plain else
                         "no LaTeX source (PDF only, or an unusual layout)")
        else:
            out = lib.root / "papers" / key
            if out.exists():
                shutil.rmtree(out)
            ok, log = run_converter(tex, out, None, meta=meta)
            entry.update(status="ok" if ok else "failed", source=tex.name)
            if not ok:
                entry["error"] = log[-800:]
    entry.update(converted=now(), converter=CONVERTER)
    lib.put(entry)
    say("  %s" % entry["status"])
    return entry


# ---------------------------------------------------------------- drafts (LaTeX projects pushed in)
def tree_hash(folder):
    h = hashlib.sha1()
    for f in sorted(p for p in Path(folder).rglob("*") if p.is_file()):
        h.update(str(f.relative_to(folder)).encode() + b"\0" + f.read_bytes())
    return h.hexdigest()[:16]


def project_files(tex):
    """The files a LaTeX project needs: the main file, what it \\inputs, its figures and bibliography,
    and the .sty/.cls/.bst/.bib/.bbl files next to it. Nothing else from the folder is taken."""
    root = tex.parent
    need, todo, seen = set(), [tex], set()
    gpath = [root]
    while todo:
        f = todo.pop()
        if f in seen or not f.exists():
            continue
        seen.add(f)
        need.add(f)
        t = re.sub(r"(?<!\\)%.*", "", f.read_text(errors="replace"))
        for m in re.finditer(r"\\graphicspath\s*\{((?:\{[^}]*\})+)\}", t):
            gpath += [(root / g).resolve() for g in re.findall(r"\{([^}]*)\}", m.group(1))]
        for m in re.finditer(r"\\(?:input|include|subfile)\s*\{([^}]+)\}", t):
            n = m.group(1).strip()
            todo.append(root / (n if n.endswith(".tex") else n + ".tex"))
        for m in re.finditer(r"\\includegraphics\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}", t):
            n = m.group(1).strip()
            for d in gpath:
                for ext in ("", ".pdf", ".png", ".jpg", ".jpeg", ".eps", ".svg"):
                    if (d / (n + ext)).is_file():
                        need.add(d / (n + ext))
        for m in re.finditer(r"\\(?:bibliography|addbibresource)\s*\{([^}]+)\}", t):
            for n in m.group(1).split(","):
                n = n.strip()
                need.add(root / (n if n.endswith(".bib") else n + ".bib"))
    for pat in ("*.sty", "*.cls", "*.bst", "*.bbx", "*.cbx"):
        need.update(root.glob(pat))
    need.add(tex.with_suffix(".bbl"))
    return sorted(p for p in need if p.is_file() and (p.parent == root or root in p.resolve().parents))


def add_draft(lib, tex, name=None):
    tex = Path(tex).resolve()
    name = name or tex.stem
    if not re.fullmatch(r"[\w.~-]+", name):
        sys.exit("epsilon_library: a draft name may only use letters, digits and . _ ~ -")
    dest = lib.root / "sources" / "drafts" / name
    if dest.exists():
        shutil.rmtree(dest)
    for f in project_files(tex):
        target = dest / f.resolve().relative_to(tex.parent)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(f, target)
    say("%s: copied %d files" % (name, sum(1 for p in dest.rglob("*") if p.is_file())))
    return convert_draft(lib, name)


def convert_draft(lib, name):
    folder = lib.root / "sources" / "drafts" / name
    tex = main_tex(folder)
    old = lib.entry(name) or {}
    kind = "note" if (folder / ".l2m-note").exists() else "draft"     # pushed by epsilon.py, or a draft of yours
    entry = {"key": name, "path": "papers/" + name, "kind": kind, "added": old.get("added") or now(),
             "sourceHash": tree_hash(folder)}
    if tex is None:
        entry.update(status="failed", error="no main .tex file", title=name, authors=[])
    else:
        out = lib.root / "papers" / name
        if out.exists():
            shutil.rmtree(out)
        with tempfile.TemporaryDirectory(prefix="l2m-draft-") as tmp:
            work = Path(tmp) / "src"
            shutil.copytree(folder, work)           # LaTeX writes nothing into the library
            ok, log = run_converter(work / tex.relative_to(folder), out, None)
        entry.update(status="ok" if ok else "failed", source=tex.name)
        if ok:
            doc = json.loads((out / "paper.json").read_text())
            entry.update(title=doc.get("title") or name, authors=doc.get("authors", []), abstract=tex_abstract(tex))
        else:
            entry.update(error=log[-800:], title=old.get("title", name), authors=old.get("authors", []))
    entry.update(converted=now(), converter=CONVERTER)
    lib.put(entry)
    say("%s: %s" % (name, entry["status"]))
    return entry


def changed_drafts(lib):
    root = lib.root / "sources" / "drafts"
    out = []
    for d in sorted(p for p in root.iterdir() if p.is_dir()) if root.exists() else []:
        e = lib.entry(d.name)
        if not e or e.get("sourceHash") != tree_hash(d):
            out.append(d.name)
    return out


def outdated(lib):
    def ver(v):
        return tuple(int(x) for x in re.findall(r"\d+", v or "0"))
    return [p for p in lib.index()["papers"] if ver(p.get("converter")) < ver(CONVERTER)]


# ---------------------------------------------------------------- math in titles and abstracts
MATH_PACKAGES = ["base", "ams", "newcommand", "noundefined", "configmacros", "boldsymbol", "upgreek", "textmacros",
                 "physics", "braket"]
MATH_SPLIT = re.compile(r"(\$\$.+?\$\$|\$[^$]+\$|\\\(.+?\\\)|\\\[.+?\\\])", re.S)


def tex_abstract(tex):
    r"""The abstract of a LaTeX file: \begin{abstract}...\end{abstract} or JHEP's \abstract{...}, lightly cleaned."""
    try:
        t = Path(tex).read_text(errors="replace")
    except OSError:
        return ""
    t = re.sub(r"(?<!\\)%.*", "", t)
    m = re.search(r"\\begin\{abstract\}(.*?)\\end\{abstract\}", t, re.S)
    body = m.group(1) if m else ""
    if not body:
        k = t.find("\\abstract{")
        if k >= 0:
            depth, j = 0, k + len("\\abstract")
            for j in range(k + len("\\abstract"), len(t)):
                depth += {"{": 1, "}": -1}.get(t[j], 0)
                if depth == 0:
                    break
            body = t[k + len("\\abstract{"):j]
    body = re.sub(r"\\(?:cite[pt]?|ref|eqref|label|footnote)\s*(?:\[[^\]]*\])?\{[^{}]*\}", "", body)
    body = re.sub(r"\\(?:emph|textit|textbf|textrm|textsc)\{([^{}]*)\}", r"\1", body)
    body = re.sub(r"\\(?:noindent|medskip|smallskip|bigskip|par)\b", " ", body)
    return re.sub(r"\s+", " ", body).strip()


def draw_list(idx, root=None, only=None):
    """Titles and abstracts of the library, with their math drawn (each paper with its own macros), and each
    paper's size, for the app's list. The glyphs the drawings share are kept once, in idx["math"]. With ONLY (a
    paper's key), that paper alone is drawn: the others keep their drawings, and the glyphs kept stay, its own added."""
    defs, css = {}, ""
    if only:
        css = (idx.get("math") or {}).get("css") or ""
        for m in re.finditer(r'<path id="([^"]+)"[^>]*></path>', (idx.get("math") or {}).get("cache") or ""):
            defs.setdefault(m.group(1), m.group(0))
    for p in idx.get("papers", []):
        if only and p["key"] != only:
            continue
        macros = {}
        if root:
            # the paper's size as the app downloads it (its document and its formulas), for the line that fills as it does
            d = Path(root) / p.get("path", "papers/" + p["key"])
            size = sum(f.stat().st_size for f in (d / "paper.json", d / "math.json") if f.exists())
            if size:
                p["bytes"] = size
            try:
                macros = json.loads((Path(root) / p.get("path", "papers/" + p["key"]) / "paper.json").read_text())["math"]["macros"]
            except (OSError, ValueError, KeyError):
                pass
        abstract = (p.get("arxiv") or {}).get("abstract") or p.get("abstract") or ""
        htmls, cache, c = math_html([tex_text(p.get("title", "")), tex_text(abstract)], macros)
        p["titleHtml"], p["abstractHtml"] = htmls[0], (htmls[1] if abstract else None)
        css = css or c
        for m in re.finditer(r'<path id="([^"]+)"[^>]*></path>', cache):
            defs.setdefault(m.group(1), m.group(0))
    idx["math"] = {"cache": '<svg style="display: none;" id="MJX-SVG-global-cache"><defs>' + "".join(defs.values()) + "</defs></svg>" if defs else "",
                   "css": css}
    return idx


def tex_text(t):
    """The LaTeX in arXiv titles and abstracts that is not math: \\texorpdfstring, dashes, quotes."""
    t = t or ""
    for _ in range(3):
        t = re.sub(r"\\texorpdfstring\s*\{((?:[^{}]|\{[^{}]*\})*)\}\s*\{(?:[^{}]|\{[^{}]*\})*\}", r"\1", t)
    parts = MATH_SPLIT.split(t)
    for k in range(0, len(parts), 2):           # outside the math only
        parts[k] = (parts[k].replace("---", "\u2014").replace("--", "\u2013").replace("``", "\u201c")
                    .replace("''", "\u201d").replace("~", "\u00a0"))
    return "".join(parts)


def math_html(texts, macros=None):
    """Plain text with $...$ math (arXiv titles and abstracts) as HTML, the math drawn to SVG once with
    MathJax in node. Returns (htmls, glyph cache, stylesheet); without node, the text is returned escaped."""
    import html as H
    items, parts = [], []
    for t in texts:
        segs = []
        for k, seg in enumerate(MATH_SPLIT.split(t or "")):
            if k % 2 == 0:
                segs.append(H.escape(seg))
            else:
                tex = seg[2:-2] if seg[:2] in ("$$", "\\(", "\\[") else seg[1:-1]
                segs.append(len(items))
                items.append({"tex": tex.strip(), "display": False, "src": seg})
        parts.append(segs)
    svgs, cache, css = [], "", ""
    if items:
        tmp = Path(tempfile.mkdtemp(prefix="l2m-feedmath-"))
        try:
            (tmp / "job.json").write_text(json.dumps({"items": items, "macros": macros or {}, "packages": MATH_PACKAGES}))
            r = subprocess.run(["node", str(HERE / "render_math.js"), str(tmp / "job.json"), str(tmp / "out.json")],
                               capture_output=True, text=True, timeout=600)
            if r.returncode == 0:
                out = json.loads((tmp / "out.json").read_text())
                bad = set(e["index"] for e in out["errors"]) | set(out["undefined"])
                svgs = [None if k in bad else v for k, v in enumerate(out["out"])]
                cache, css = out["cache"], out["css"]
        except (OSError, subprocess.SubprocessError, ValueError):
            pass
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    def piece(x):
        if isinstance(x, str):
            return x
        if x < len(svgs) and svgs[x]:            # the drawing keeps its TeX (copied as LaTeX, searched)
            return svgs[x].replace("<mjx-container", '<mjx-container data-tex="%s"' % H.escape(items[x]["tex"], quote=True), 1)
        return H.escape(items[x]["src"])
    return ["".join(piece(x) for x in segs) for segs in parts], cache, css


# ---------------------------------------------------------------- the feed
def announcement_window(day):
    """The submissions announced on DAY (a weekday): arXiv's day runs 14:00 to 14:00 US Eastern, and
    Monday's announcement covers Thursday 14:00 to Friday 14:00. Returns (start, end) in UTC."""
    from zoneinfo import ZoneInfo
    et = ZoneInfo("America/New_York")
    def weekday_before(d):
        d -= datetime.timedelta(days=1)
        while d.weekday() >= 5:
            d -= datetime.timedelta(days=1)
        return d
    end_day = weekday_before(day)
    start_day = weekday_before(end_day)
    at = lambda d: datetime.datetime(d.year, d.month, d.day, 14, 0, tzinfo=et).astimezone(datetime.timezone.utc)
    return at(start_day), at(end_day)


def fetch_day(cat, day, cross):
    """One announcement day of a category: from the arXiv API, or from arXiv's past-week listing."""
    try:
        return api_day(cat, day, cross)
    except (urllib.error.URLError, ET.ParseError) as e:
        say("  the arXiv API refused (%s); reading the past-week listing" % e)
        return listing_day(cat, day, cross)


def listing_day(cat, day, cross):
    """A day from https://arxiv.org/list/<cat>/pastweek (the last five announcements), with each abstract
    read from the paper's page."""
    page = http_get("https://arxiv.org/list/%s/pastweek?show=2000" % cat).decode("utf-8", "replace")
    heads = [(m.start(), m.group(1)) for m in re.finditer(r"<h3>([^<(]+)", page)]
    want = day.strftime("%a, %d %b %Y")
    spans = [(a, heads[k + 1][0] if k + 1 < len(heads) else len(page)) for k, (a, t) in enumerate(heads) if t.strip() == want]
    if not spans:
        raise ValueError("%s is further back than arXiv's past-week listing" % day)
    part = page[spans[0][0]:spans[0][1]]
    out = []
    for dt, dd in re.findall(r"<dt>(.*?)</dt>\s*<dd>(.*?)</dd>", part, re.S):
        idm = re.search(r'id="(\d{4}\.\d{4,5}|[a-z-]+/\d{7})"', dt)
        prim = re.search(r'<span class="primary-subject">[^<]*\(([^)]+)\)</span>', dd)
        if not idm:
            continue
        kind = "new" if prim and prim.group(1) == cat else "cross"
        if kind == "cross" and not cross:
            continue
        title = re.search(r"<div class='list-title[^']*'>(.*?)</div>", dd, re.S)
        authors = re.search(r"<div class='list-authors'>(.*?)</div>", dd, re.S)
        m = None
        try:
            m = abs_meta(idm.group(1))
            time.sleep(1)
        except (urllib.error.URLError, ValueError):
            pass
        out.append({"id": idm.group(1), "title": re.sub(r"^Title:\s*", "", page_text(title.group(1))) if title else "",
                    "authors": [page_text(a) for a in re.findall(r"<a [^>]*>(.*?)</a>", authors.group(1))] if authors else [],
                    "abstract": m["abstract"] if m else "", "category": cat, "type": kind, "announced": day.isoformat()})
    return out


def listing_new(cat, cross, want=None):
    """The newest announcement of a category, from https://arxiv.org/list/<cat>/new: up from the announcement
    (20:00 US Eastern), when the RSS feed comes only at midnight. Returns (day, items).

    arXiv's cache (Fastly) can hand out the page for hours after the next announcement (15 Dec 2026: Monday's list
    to GitHub's machines until about 09:00 UTC, while INSPIRE had Tuesday's papers at 07:00). So when the page is of
    a day before WANT (the day the last announcement lists), it is asked for once more past the cache (an address
    the cache has not seen), which arXiv answers itself."""
    url = "https://arxiv.org/list/%s/new?skip=0&show=2000" % cat
    page = http_get(url).decode("utf-8", "replace")
    day = listing_day_of(page, cat)
    if want and day < want:
        page = http_get(url + "&fresh=%d" % time.time()).decode("utf-8", "replace")
        fresh = listing_day_of(page, cat)
        say("  %s: arXiv's cached /new page was of %s; asked past the cache: %s" % (cat, day, fresh))
        day = fresh
    heads = [(h.start(), h.group(1).strip()) for h in re.finditer(r"<h3>([^<(]+)", page)]
    out = []
    for k, (a, head) in enumerate(heads):
        kind = "new" if head.startswith("New submissions") else "cross" if head.startswith("Cross") else None
        if kind is None or (kind == "cross" and not cross):
            continue                                # (replacements: not new)
        part = page[a:heads[k + 1][0] if k + 1 < len(heads) else len(page)]
        for dt, dd in re.findall(r"<dt>(.*?)</dt>\s*<dd>(.*?)</dd>", part, re.S):
            idm = re.search(r'id="(\d{4}\.\d{4,5}|[a-z-]+/\d{7})"', dt)
            title = re.search(r"<div class='list-title[^']*'>(.*?)</div>", dd, re.S)
            authors = re.search(r"<div class='list-authors'>(.*?)</div>", dd, re.S)
            ab = re.search(r"<p class='mathjax'>(.*?)</p>", dd, re.S)
            if not (idm and title):
                continue
            out.append({"id": idm.group(1), "title": re.sub(r"^Title:\s*", "", page_text(title.group(1))),
                        "authors": [tex_accents(page_text(x)) for x in re.findall(r"<a [^>]*>(.*?)</a>", authors.group(1))] if authors else [],
                        "abstract": page_text(ab.group(1)) if ab else "", "category": cat, "type": kind, "announced": day})
    if not any(i["type"] == "new" for i in out) and "New submissions" in page:
        raise ValueError("arXiv's /new page of %s could not be read" % cat)
    return day, out


def listing_day_of(page, cat):
    """The day an arXiv /new page lists (ISO)."""
    m = re.search(r"Showing new listings for \w+, (\d{1,2} \w+ \d{4})", page)
    if not m:
        raise ValueError("no day on arXiv's /new page of %s" % cat)
    return datetime.datetime.strptime(m.group(1), "%d %B %Y").date().isoformat()


def rss_new(cat, kinds):
    """The same from the category's RSS feed (made at midnight US Eastern)."""
    ns = {"arxiv": "http://arxiv.org/schemas/atom", "dc": "http://purl.org/dc/elements/1.1/"}
    xml = http_get("https://rss.arxiv.org/rss/" + cat)
    chan = ET.fromstring(xml).find("channel")
    day = chan.findtext("pubDate") or ""
    try:
        announced = datetime.datetime.strptime(day[:16], "%a, %d %b %Y").date().isoformat()
    except ValueError:
        announced = now()[:10]
    out = []
    for it in chan.findall("item"):
        kind = (it.findtext("arxiv:announce_type", namespaces=ns) or "").strip()
        if kind not in kinds:
            continue
        aid = it.findtext("link", "").rsplit("/abs/", 1)[-1].strip()
        desc = it.findtext("description", "")
        abstract = re.sub(r"\s+", " ", desc.split("Abstract:", 1)[-1]).strip()
        authors = [tex_accents(a.strip()) for a in re.split(r",\s*|\s+and\s+", it.findtext("dc:creator", "", ns)) if a.strip()]
        out.append({"id": aid, "title": re.sub(r"\s+", " ", it.findtext("title", "")).strip(),
                    "authors": authors, "abstract": abstract, "category": cat, "type": kind, "announced": announced})
    return announced, out


def api_day(cat, day, cross):
    """One announcement day of a category, from the arXiv API (for days before the RSS feed's)."""
    start, end = announcement_window(day)
    q = "cat:%s AND submittedDate:[%s TO %s]" % (cat, start.strftime("%Y%m%d%H%M"), end.strftime("%Y%m%d%H%M"))
    url = "https://export.arxiv.org/api/query?" + urllib.parse.urlencode(
        {"search_query": q, "start": 0, "max_results": 1000, "sortBy": "submittedDate", "sortOrder": "ascending"})
    xml = http_get(url)
    ns = {"a": "http://www.w3.org/2005/Atom", "x": "http://arxiv.org/schemas/atom"}
    clean = lambda t: re.sub(r"\s+", " ", t or "").strip()
    out = []
    for e in ET.fromstring(xml).findall("a:entry", ns):
        aid = re.sub(r"v\d+$", "", e.find("a:id", ns).text.rsplit("/abs/", 1)[-1])
        prim = e.find("x:primary_category", ns)
        kind = "new" if prim is not None and prim.get("term") == cat else "cross"
        if kind == "cross" and not cross:
            continue
        out.append({"id": aid, "title": clean(e.find("a:title", ns).text),
                    "authors": [tex_accents(clean(a.find("a:name", ns).text)) for a in e.findall("a:author", ns)],
                    "abstract": clean(e.find("a:summary", ns).text), "category": cat, "type": kind,
                    "announced": day.isoformat()})
    return out


def last_announcement(t=None):
    """arXiv's last announcement before T (20:00 US Eastern, Sunday to Thursday, half an hour allowed for its pages
    to follow) and the day it lists, the next: (when, day)."""
    from zoneinfo import ZoneInfo
    et = ZoneInfo("America/New_York")
    t = t or datetime.datetime.now(datetime.timezone.utc)
    d = t.astimezone(et).date()
    for k in range(8):
        day = d - datetime.timedelta(days=k)
        at = datetime.datetime(day.year, day.month, day.day, 20, 30, tzinfo=et)
        if day.weekday() in (6, 0, 1, 2, 3) and at <= t:
            return at, day + datetime.timedelta(days=1)


def previous_weekday(iso):
    d = datetime.date.fromisoformat(iso) - datetime.timedelta(days=1)
    while d.weekday() >= 5:
        d -= datetime.timedelta(days=1)
    return d


def fetch_feed(lib, before=None):
    """New papers in the configured categories: the newest announcement of each (arXiv's /new page, or its RSS
    feed), added to the days already kept; or, with BEFORE, the announcement before that day."""
    cfg = lib.config()
    kinds = {"new", "cross"} if cfg.get("crossLists") else {"new"}
    old = lib.read("feed.json", {"items": []})
    items = {(i["id"], i["category"]): i for i in old.get("items", [])}
    # a scheduled run (several a night) once the last announcement's day is in: nothing asked of arXiv
    scheduled = os.environ.get("GITHUB_EVENT_NAME") == "schedule"
    due, listed = last_announcement()
    if scheduled and not before and old.get("checked") and datetime.datetime.fromisoformat(old["checked"]) >= due:
        say("feed: the list of %s is in (since %s); nothing fetched" % (listed, old["checked"]))
        return
    days = []
    if before:
        # an older day, asked for from the app: the announcement before BEFORE, from the arXiv API
        day = previous_weekday(before)
        for cat in cfg["categories"]:
            if re.fullmatch(r"[a-z-]+(\.[A-Za-z-]+)?", cat):
                try:
                    got = fetch_day(cat, day, cfg.get("crossLists"))
                except (urllib.error.URLError, ValueError) as e:
                    sys.exit("epsilon_library: could not fetch %s for %s: %s" % (cat, day, e))
                for i in got:
                    items.setdefault((i["id"], cat), i)      # a paper already listed keeps its day
                time.sleep(3)
        say("%s: %d papers" % (day, sum(1 for i in items.values() if i["announced"] == day.isoformat())))
    for cat in ([] if before else cfg["categories"]):
        if not re.fullmatch(r"[a-z-]+(\.[A-Za-z-]+)?", cat):
            say("skipping odd category %r" % cat)
            continue
        # the newest day: from arXiv's /new page (there from the announcement on), else from the RSS feed
        try:
            announced, got = listing_new(cat, cfg.get("crossLists"), listed.isoformat())
        except (urllib.error.URLError, ValueError) as e:
            say("  %s: the /new page failed (%s); reading the RSS feed" % (cat, e))
            announced, got = rss_new(cat, kinds)
        time.sleep(3)
        for i in got:
            items[(i["id"], cat)] = i
        days.append(announced)
        say("%s: %s, %d papers" % (cat, announced, len(got)))
    # checked: when the last announcement's day was found in (arXiv's page showing that day: not when it is late,
    # or on a holiday, so it is looked for again); the first time it was, not the last it was looked at (the app says
    # "in since")
    t, checked = now(), old.get("checked")
    if not (checked and datetime.datetime.fromisoformat(checked) >= due) and days and all(d >= listed.isoformat() for d in days):
        checked = t
    cutoff = (datetime.date.today() - datetime.timedelta(days=FEED_DAYS)).isoformat()
    keep = [i for i in items.values() if i["announced"] >= cutoff and i["category"] in cfg["categories"]
            and i["type"] in kinds]
    # as arXiv lists them: the latest day first; in a day, new submissions by number, then cross-lists
    keep.sort(key=lambda i: i["id"])
    keep.sort(key=lambda i: i["type"] != "new")
    keep.sort(key=lambda i: i["announced"], reverse=True)
    # a scheduled run with nothing new (GitHub's runs, several a night, most before or after the day's list) leaves
    # the file as it is; one the app started always writes it, as the app watches for its end
    sig = lambda its: [(i["id"], i["category"], i["announced"], i["type"]) for i in its]
    if (not before and scheduled and sig(keep) == sig(old.get("items", [])) and checked == old.get("checked")
            and old.get("categories") == cfg["categories"] and old.get("crossLists", False) == cfg.get("crossLists", False)):
        say("feed: nothing new (%d papers; the list of %s not yet out)" % (len(keep), listed))
        return
    htmls, cache, css = math_html([tex_text(i["title"]) for i in keep] + [tex_text(i["abstract"]) for i in keep])
    for k, i in enumerate(keep):
        i["titleHtml"], i["abstractHtml"] = htmls[k], htmls[len(keep) + k]
    # (updated: at every run but a scheduled one with nothing new, as the app watches for its run's end)
    lib.write("feed.json", {"updated": t, "checked": checked,
                            "categories": cfg["categories"], "crossLists": cfg.get("crossLists", False),
                            "items": keep, "math": {"cache": cache, "css": css}})
    say("feed: %d papers" % len(keep))


def remove(lib, keys):
    """Take papers out of the library: the entry, papers/<key>/ and its sources."""
    idx = lib.index()
    gone = []
    for key in keys:
        if not re.fullmatch(r"[\w.~-]+", key):
            sys.exit("epsilon_library: not a paper key: %r" % key)
        before = len(idx["papers"])
        idx["papers"] = [p for p in idx["papers"] if p["key"] != key]
        for d in (lib.root / "papers" / key, lib.root / "sources" / "arxiv" / key, lib.root / "sources" / "drafts" / key):
            if d.exists():
                shutil.rmtree(d)
        if len(idx["papers"]) < before:
            gone.append(key)
        say("%s: %s" % (key, "removed" if key in gone else "not in the library"))
    lib.write("library.json", idx)          # (the others' titles and abstracts as they were drawn: nothing to draw)
    return gone


# ---------------------------------------------------------------- git
def push(lib, message):
    def git(*a):
        return subprocess.run(["git", "-C", str(lib.root)] + list(a), capture_output=True, text=True)
    git("add", "-A")
    if not git("status", "--porcelain").stdout.strip():
        say("nothing to commit")
        return
    git("commit", "-q", "-m", message)
    last = None
    for attempt in range(5):
        r = git("push", "-q")
        if r.returncode == 0:
            say("pushed")
            return
        last = r
        # someone else wrote meanwhile (the app keeps reading places here): take their commits in and try again
        r = git("pull", "-q", "--rebase")
        if r.returncode != 0:
            git("rebase", "--abort")
            last = r
            break
        time.sleep(2 + 3 * attempt)
    sys.exit("epsilon_library: git push failed:\n" + ((last.stderr or last.stdout) if last else "").strip())


def main():
    ap = argparse.ArgumentParser(description="A library of Epsilon papers in a folder.")
    ap.add_argument("--library", default=".", help="the library folder (default: the current folder)")
    ap.add_argument("--push", action="store_true", help="commit and push the changes with git")
    sub = ap.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("convert", help="fetch and convert arXiv papers (ids, or 'outdated')")
    c.add_argument("ids", nargs="+")
    d = sub.add_parser("add-draft", help="copy a LaTeX project into the library and convert it")
    d.add_argument("tex")
    d.add_argument("--name")
    sub.add_parser("drafts", help="convert the drafts whose sources changed")
    fd = sub.add_parser("feed", help="refresh feed.json")
    fd.add_argument("--before", metavar="DATE", help="instead, add the announcement day before DATE (YYYY-MM-DD)")
    r = sub.add_parser("remove", help="take papers out of the library")
    r.add_argument("keys", nargs="+")
    sub.add_parser("list", help="list the papers")
    sub.add_parser("redraw", help="redraw the list's titles and abstracts (after updating this tool)")
    # the reader's marks and notes (epsilon_notes.py): read, and added to (written to the library at once, by its API)
    nt = sub.add_parser("notes", help="the papers with marks; with a key, a paper's marks and notes, in order, with links")
    nt.add_argument("key", nargs="?")
    tx = sub.add_parser("text", help="a paper's text as the app reads it (to quote words for a mark from)")
    tx.add_argument("key")
    tx.add_argument("--section", help="only this section (its number, e.g. 2.3, its title, or its heading id)")
    mk = sub.add_parser("mark", help="mark words in a paper, with a note if given (written to the library at once)")
    mk.add_argument("key")
    mk.add_argument("words", help="the words to mark, as the paper has them (see text)")
    mk.add_argument("--note")
    mk.add_argument("--colour", choices=["orange", "green", "pink", "violet"], default="violet")
    um = sub.add_parser("unmark", help="take a mark off a paper (its id, from notes)")
    um.add_argument("key")
    um.add_argument("id")
    argv = sys.argv[1:]
    push_too = "--push" in argv                    # accepted anywhere on the line
    a = ap.parse_args([x for x in argv if x != "--push"])
    a.push = a.push or push_too
    lib = Library(a.library)
    if a.cmd in ("notes", "text", "mark", "unmark"):
        import epsilon_notes as N
        if a.cmd == "notes":
            N.cmd_notes(lib.root, a.key)
        elif a.cmd == "text":
            N.cmd_text(lib.root, a.key, a.section)
        elif a.cmd == "mark":
            N.cmd_mark(lib.root, a.key, a.words, a.note, a.colour)
        else:
            N.cmd_unmark(lib.root, a.key, a.id)
        return
    if a.cmd == "convert":
        ids = " ".join(a.ids).replace(",", " ").split()
        if ids == ["outdated"]:
            todo = outdated(lib)
            say("%d papers made by an older converter" % len(todo))
            for p in todo:
                if p["kind"] == "arxiv":
                    convert_arxiv(lib, p["arxiv"]["id"], refetch=False)
                else:
                    convert_draft(lib, p["key"])
            msg = "Reconvert %d papers with converter %s" % (len(todo), CONVERTER)
        else:
            clean = []
            for i in ids:
                i = re.sub(r"^(https?://)?(www\.)?arxiv\.org/(abs|pdf|html)/", "", i.strip()).removesuffix(".pdf")
                if not ARXIV_ID.match(i):
                    sys.exit("epsilon_library: not an arXiv id: %r" % i)
                clean.append(i)
            # the app sends again the papers still waiting (a run waiting behind another can be dropped by GitHub):
            # one converted in the last half hour was done by an earlier run
            done = []
            for i in clean:
                e = lib.entry(arxiv_key(i)) or {}
                t = e.get("converted")
                if t and e.get("status") == "ok" and time.time() - datetime.datetime.fromisoformat(t).timestamp() < 1800:
                    say("%s: converted %s, skipped" % (arxiv_key(i), t))
                    continue
                convert_arxiv(lib, i)
                done.append(i)
            msg = "Add " + (", ".join(done) or "nothing new")
    elif a.cmd == "add-draft":
        e = add_draft(lib, a.tex, a.name)
        msg = "Draft " + e["key"]
    elif a.cmd == "drafts":
        names = changed_drafts(lib)
        for n in names:
            convert_draft(lib, n)
        msg = "Convert drafts: " + (", ".join(names) or "none")
    elif a.cmd == "remove":
        gone = remove(lib, " ".join(a.keys).replace(",", " ").split())
        msg = "Remove " + (", ".join(gone) or "nothing")
    elif a.cmd == "feed":
        fetch_feed(lib, a.before)
        msg = "Feed " + now()[:10]
    elif a.cmd == "redraw":
        idx = lib.index()
        for p in idx["papers"]:                   # (names kept from before: their TeX accents as letters)
            p["authors"] = [tex_accents(x) for x in p.get("authors") or []]
            if p.get("arxiv"):
                p["arxiv"]["authors"] = [tex_accents(x) for x in p["arxiv"].get("authors") or []]
            if p.get("kind") in ("draft", "note") and not p.get("abstract"):
                tex = main_tex(lib.root / "sources" / "drafts" / p["key"])
                if tex:
                    p["abstract"] = tex_abstract(tex)
        lib.write("library.json", draw_list(idx, lib.root))
        feed = lib.read("feed.json", None)
        if feed and feed.get("items"):            # and the feed's, from the titles and abstracts it keeps
            keep = feed["items"]
            for i in keep:
                i["authors"] = [tex_accents(x) for x in i.get("authors") or []]
            htmls, cache, css = math_html([tex_text(i["title"]) for i in keep] + [tex_text(i["abstract"]) for i in keep])
            for k, i in enumerate(keep):
                i["titleHtml"], i["abstractHtml"] = htmls[k], htmls[len(keep) + k]
            feed["math"] = {"cache": cache, "css": css}
            lib.write("feed.json", feed)
        msg = "Redraw the lists"
    else:
        for p in lib.index()["papers"]:
            print("%-22s %-7s %s" % (p["key"], p.get("status"), p.get("title", "")[:70]))
        return
    if a.push:
        push(lib, msg)


if __name__ == "__main__":
    main()
