#!/usr/bin/env python3
"""Daily picks: the few papers of a day's hep-th announcement (cross-lists included) that a reader would want to know
about, each with the facts that make it one. The facts come from INSPIRE, by author IDs and reference lists:

    people     a followed author, a coauthor, an author the reader cites or who cites the reader, one in the library
    cites you  the paper cites one of the reader's own papers
    overlap    references it shares with the reader's papers and library
    notable    an author with many citations, or one at a place the reader lists
    topics     the reader's own phrases, found in the title and abstract (and "less of" ones, held against)

Files in the library folder:
    taste.json    what the reader states (people, places, topics, picks a day, how much "notable" counts); made
                  with defaults from the reader's INSPIRE record when missing
    circle.json   derived from INSPIRE: the reader's papers, their references and the people around them, and a cache
                  of authors' citation totals (built again weekly)
    picks.json    each day's picks, with the score and reasons of each paper of the day

    epsilon_picks.py [--library DIR] circle            build circle.json again
    epsilon_picks.py [--library DIR] [--push] today    the newest announcement's picks, into picks.json
    epsilon_picks.py [--library DIR] dry N -o out.json the last N announcement days, scored, for review (no files
                                                       in the library are written but circle.json)
"""
import argparse
import datetime
import json
import math
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import epsilon_library as L  # noqa: E402

API = "https://inspirehep.net/api/"
BIG = 25                    # an author list longer than this is a collaboration's: its people are not counted
PICKS_DAYS = 30             # how long a day's picks stay in picks.json
CIRCLE_DAYS = 7             # circle.json is built again after this many days
FAME_DAYS = 45              # an author's citation total is asked again after this many days

DEFAULT_PLACES = [
    ["IAS", r"Inst\. Advanced Study"], ["Princeton", r"^Princeton U"], ["Harvard", r"^Harvard U"],
    ["Stanford", r"^Stanford U|^SLAC"], ["Caltech", r"^Caltech"], ["KITP", r"KITP"], ["MIT", r"^MIT\b"],
    ["Perimeter", r"^Perimeter"], ["Berkeley", r"^UC, Berkeley|Berkeley, LBL"], ["Weizmann", r"^Weizmann"],
    ["CERN", r"^CERN"], ["Cambridge", r"^Cambridge U\., DAMTP|^Cambridge U\.$"], ["Oxford", r"^Oxford U"],
    ["ETH Zürich", r"Zurich, ETH"], ["Simons Center", r"Simons Ctr|^Stony Brook U"], ["Chicago", r"^Chicago U"],
]
# the reader's subjects, as phrases (a phrase is found when each of its words is: "string stars" in "string star")
DEFAULT_TOPICS = ["string stars", "Hagedorn", "black hole string transition", "AdS3 worldsheet", "symmetric orbifold",
                  "vector models", "finite N", "quantum chaos", "random matrix", "replica wormholes", "no-boundary",
                  "de Sitter observer", "static patch", "Hawking-Page", "supersymmetric index", "tensionless string"]


# ---------------------------------------------------------------- INSPIRE
_last = [0.0]


def inspire(path, **params):
    """GET inspirehep.net/api/<path>: JSON. INSPIRE allows 15 requests in 5 seconds."""
    url = API + path + ("?" + urllib.parse.urlencode(params) if params else "")
    for k in range(4):
        wait = _last[0] + 0.36 - time.time()
        if wait > 0:
            time.sleep(wait)
        _last[0] = time.time()
        try:
            req = urllib.request.Request(url, headers={"User-Agent": L.UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read())
        except (urllib.error.URLError, TimeoutError) as e:
            if k == 3 or (isinstance(e, urllib.error.HTTPError) and 400 <= e.code < 500 and e.code != 429):
                raise
            time.sleep(5 * (k + 1))


def search(q, fields, size=50):
    """Every record a literature search finds (all pages)."""
    out, page = [], 1
    while True:
        d = inspire("literature", q=q, fields=",".join(fields), size=size, page=page, sort="mostrecent")
        hits = d["hits"]["hits"]
        out += [h["metadata"] for h in hits]
        if len(out) >= d["hits"]["total"] or not hits:
            return out
        page += 1


def recid(ref):
    return ref["$ref"].rsplit("/", 1)[-1] if ref and "$ref" in ref else None


def plain(s):
    return "".join(c for c in unicodedata.normalize("NFKD", s) if not unicodedata.combining(c)).lower()


def name_key(full):
    """'Gaberdiel, Matthias R.' or 'Matthias R. Gaberdiel' -> 'gaberdiel m'."""
    full = plain(full).strip()
    if "," in full:
        last, first = [x.strip() for x in full.split(",", 1)]
    else:
        parts = full.split()
        if not parts:
            return ""
        last, first = parts[-1], " ".join(parts[:-1])
    return "%s %s" % (re.sub(r"[^a-z-]", "", last), first[:1])


def person(a):
    """An INSPIRE author: (key, BAI, name). The key is the author record's number, else the BAI, else the name."""
    bai = next((i["value"] for i in a.get("ids", []) if i.get("schema") == "INSPIRE BAI"), None)
    rid = recid(a.get("record"))
    name = a.get("full_name", "")
    return ("r" + rid if rid else "b" + bai if bai else "n" + name_key(name)), bai, name


def show_name(full):
    """'Gaberdiel, Matthias R.' -> 'Matthias R. Gaberdiel'."""
    return " ".join(reversed([x.strip() for x in full.split(",", 1)])) if "," in full else full


LIT_FIELDS = ["control_number", "titles.title", "arxiv_eprints.value", "authors.full_name", "authors.record",
              "authors.ids", "authors.affiliations.value", "references.record"]


def by_arxiv(ids):
    """INSPIRE's records of these arXiv papers (those it has): {arxiv id: record}."""
    out = {}
    ids = list(ids)
    for k in range(0, len(ids), 20):
        part = ids[k:k + 20]
        for m in search(" or ".join("arxiv:" + i for i in part), LIT_FIELDS, size=25):
            for e in m.get("arxiv_eprints", []):
                if e["value"] in part:
                    out[e["value"]] = m
    return out


def by_recid(rids, fields):
    out = {}
    rids = list(rids)
    for k in range(0, len(rids), 40):
        part = rids[k:k + 40]
        for m in search(" or ".join("recid:" + r for r in part), fields, size=50):
            out[str(m["control_number"])] = m
    return out


# ---------------------------------------------------------------- the circle
def build_circle(lib, taste, library_before=None):
    """circle.json from INSPIRE: the reader's papers and references, and the people around them."""
    me = taste["me"]
    L.say("circle: %s's papers" % me)
    mine = search("a " + me, LIT_FIELDS)
    my_ids = {str(m["control_number"]) for m in mine}
    refs, people = {}, {}

    def bump(key, name, field, by=1.0):
        p = people.setdefault(key, {"name": name})
        p[field] = round(p.get(field, 0) + by, 3)

    me_keys = set()
    for m in mine:
        for a in m.get("authors", []):
            k, bai, name = person(a)
            if bai == me:
                me_keys.add(k)
        for a in m.get("authors", []):
            k, bai, name = person(a)
            if k not in me_keys and len(m["authors"]) <= BIG:
                bump(k, name, "co")
        for r in {recid(x.get("record")) for x in m.get("references", [])} - {None}:
            refs[r] = refs.get(r, 0) + 1
    L.say("circle: %d papers, %d works cited; their authors" % (len(mine), len(refs)))
    for r, m in by_recid([r for r in refs if r not in my_ids], ["control_number", "authors.full_name",
                                                                 "authors.record", "authors.ids"]).items():
        if len(m.get("authors", [])) <= BIG:
            for a in m["authors"]:
                k, bai, name = person(a)
                if k not in me_keys:
                    bump(k, name, "cited", refs[r])
    L.say("circle: who cites the reader")
    citing = {}
    for r in my_ids:
        for m in search("refersto:recid:" + r, ["control_number", "authors.full_name", "authors.record", "authors.ids"]):
            citing[str(m["control_number"])] = m
    for m in citing.values():
        if str(m["control_number"]) not in my_ids and len(m.get("authors", [])) <= BIG:
            for a in m["authors"]:
                k, bai, name = person(a)
                if k not in me_keys:
                    bump(k, name, "citing")
    # the library: its papers' references count half, its authors by how far they were read
    idx, reading = lib.index(), lib.read("reading.json", {}).get("papers", {})
    papers = [p for p in idx["papers"] if p.get("kind") == "arxiv" and p.get("arxiv", {}).get("id")
              and (not library_before or p.get("added", "") < library_before)]
    L.say("circle: %d library papers" % len(papers))
    libmap = by_arxiv(re.sub(r"v\d+$", "", p["arxiv"]["id"]) for p in papers)
    lib_ids, lib_refs = {}, {}
    for p in papers:
        m = libmap.get(re.sub(r"v\d+$", "", p["arxiv"]["id"]))
        if not m:
            continue
        lib_ids[str(m["control_number"])] = p["title"]
        w = 1 + min(1.0, reading.get(p["key"], {}).get("progress", 0) * 2)
        if len(m.get("authors", [])) <= BIG:
            for a in m["authors"]:
                k, bai, name = person(a)
                if k not in me_keys:
                    bump(k, name, "lib", w)
        for r in {recid(x.get("record")) for x in m.get("references", [])} - {None}:
            lib_refs[r] = lib_refs.get(r, 0) + 1
    old = lib.read("circle.json", {})
    circle = {"built": L.now(), "me": me, "meKeys": sorted(me_keys),
              "mine": {str(m["control_number"]): m["titles"][0]["title"] for m in mine},
              "refs": {r: round(refs.get(r, 0) + 0.5 * lib_refs.get(r, 0), 2) for r in set(refs) | set(lib_refs)},
              "library": lib_ids, "people": people,
              "fame": old.get("fame", {})}
    L.say("circle: %d people" % len(people))
    return circle


def fame(circle, keys):
    """Authors' citation totals and paper counts (INSPIRE's citation summary, by BAI), from their papers with at
    most 10 authors (a collaboration's papers, and profiles that mix several people of one name, inflate the
    total), cached in the circle: {key: (citations, papers)}."""
    cache, today = circle.setdefault("fame", {}), datetime.date.today()
    for key, bai in keys:
        c = cache.get(key)
        if c and len(c) > 2 and (today - datetime.date.fromisoformat(c[1])).days < FAME_DAYS:
            continue
        if not bai:
            continue
        try:
            d = inspire("literature/facets", facet_name="citation-summary", q="a %s and ac 1->10" % bai)
            c = d["aggregations"]["citation_summary"]
            n, docs = int(c["citations"]["buckets"]["all"]["citations_count"]["value"]), int(c["doc_count"])
        except (urllib.error.URLError, KeyError, ValueError):
            continue
        cache[key] = [n, today.isoformat(), docs]
    return {k: (cache[k][0], cache[k][2] if len(cache[k]) > 2 else 0) for k, _ in keys if k in cache}


# ---------------------------------------------------------------- the taste
def default_taste(me):
    return {"me": me, "perDay": [3], "follow": [], "mute": [], "places": DEFAULT_PLACES,
            "notable": 1.0, "topics": DEFAULT_TOPICS, "less": [], "crossLists": True}


def taste_of(lib, me=None):
    t = lib.read("taste.json", None)
    if t is None:
        if not me:
            sys.exit("epsilon_picks: no taste.json; give --me <INSPIRE BAI> once")
        t = default_taste(me)
    return t


def words(s):
    s = plain(s)
    s = re.sub(r"\\[a-z]+|[${}_^\\]", "", s)          # AdS$_3$ -> ads3
    return re.findall(r"[a-z0-9]+", s)


def stem(w):
    return re.sub(r"(es|s)$", "", w) if len(w) > 4 else w


def phrase_in(phrase, text_words):
    """The phrase's words, in a row, in the text (each word up to a plural ending)."""
    ph, tx = [stem(w) for w in words(phrase)], [stem(w) for w in text_words]
    return bool(ph) and any(tx[k:k + len(ph)] == ph for k in range(len(tx) - len(ph) + 1))


# ---------------------------------------------------------------- scoring
def short(title, n=48):
    title = re.sub(r"<[^>]+>", "", title)
    return title if len(title) <= n else title[:n - 1].rsplit(" ", 1)[0] + "…"


def score(item, rec, circle, taste, famous):
    """A paper's score and its reasons [(points, kind, text)], from its INSPIRE record (or its arXiv names only)."""
    reasons, parts = [], {}
    people = circle["people"]
    def who(lst):
        return ({f["key"] for f in lst if f.get("key")}, {name_key(f["name"]) for f in lst if f.get("name")})
    follow, follow_n = who(taste.get("follow", []))
    mute, mute_n = who(taste.get("mute", []))
    learned = circle.get("learned", {})
    liked = learned.get("people", {})
    names = {}
    for k, p in people.items():
        names.setdefault(name_key(p["name"]), k)
    if rec:
        authors = [person(a) + (a,) for a in rec.get("authors", [])]
    else:
        authors = [(names.get(name_key(n), "n" + name_key(n)), None, n, {}) for n in item["authors"]]
    keys = [a[0] for a in authors]
    if set(keys) & set(circle.get("meKeys", [])):
        return 0, [(0, "yours", "Your paper")], {"yours": 1}
    if set(keys) & mute or {name_key(a[2]) for a in authors} & mute_n:
        return -100, [(0, "muted", "A muted author")], {"muted": 1}

    # people: each author's strongest tie; the paper's best author in full, the next ones less
    ties, passed = [], []
    for k, bai, name, a in authors:
        p = people.get(k) or people.get(names.get(name_key(name), ""), {})
        nm = show_name(name)
        best = (0, "", "")
        if k in follow or name_key(name) in follow_n:
            best = max(best, (40, "follow", nm + " · followed"))
        n = liked.get(k, {}).get("n", 0)
        if n > 0:
            best = max(best, (min(24, 12 * n), "liked", nm + " · you added their papers"))
        elif n < 0:
            passed.append((max(-15, 5 * n), nm))
        if p.get("co"):
            best = max(best, (22 + 4 * min(p["co"], 4), "co", nm + " · coauthor"))
        if p.get("cited"):
            best = max(best, (min(20, 6 * math.log2(1 + p["cited"])), "cited", nm + " · you cite them"))
        if p.get("citing"):
            best = max(best, (min(14, 5 * math.log2(1 + p["citing"])), "citing", nm + " · cites you"))
        if p.get("lib"):
            best = max(best, (min(14, 7 * p["lib"]), "lib", nm + " · in your library"))
        if best[0]:
            ties.append(best)
    ties.sort(reverse=True)
    pts = sum(t[0] * w for t, w in zip(ties, (1, 0.5, 0.25, 0.25)))
    if pts:
        parts["people"] = min(45, pts)
        for t in ties[:2]:
            reasons.append((round(t[0]), "follow" if t[1] == "follow" else "people", t[2]))
    passed.sort()
    if passed:
        parts["passed"] = max(-20, passed[0][0] + 0.5 * sum(x[0] for x in passed[1:]))
        reasons.append((parts["passed"], "less", passed[0][1] + " · you passed on their papers"))

    if rec:
        rs = {recid(x.get("record")) for x in rec.get("references", [])} - {None}
        mine = [circle["mine"][r] for r in rs if r in circle["mine"]]
        if mine:
            parts["citesyou"] = min(40, 30 + 5 * (len(mine) - 1))
            reasons.append((parts["citesyou"], "citesyou", "Cites your " + "“" + short(mine[0]) + "”" +
                            (" and %d more" % (len(mine) - 1) if len(mine) > 1 else "")))
        plus, minus = learned.get("plus", {}), learned.get("minus", {})
        s = sum(min(circle["refs"].get(r, 0) + 0.5 * plus.get(r, 0), 3) for r in rs if r not in circle["mine"])
        shared = sum(1 for r in rs if (r in circle["refs"] or r in plus) and r not in circle["mine"])
        against = sum(1 for r in rs if r in minus and r not in circle["refs"] and r not in plus)
        if against >= 3:                       # (much of what papers passed on cite)
            parts["passedrefs"] = -min(15, 1.5 * against)
        libs = [circle["library"][r] for r in rs if r in circle["library"]]
        if s or libs:
            parts["overlap"] = 40 * (1 - math.exp(-s / 18)) + min(12, 6 * len(libs))
            text = "%d references in common" % shared if shared else ""
            if libs:
                text += (" · " if text else "") + "cites " + ("“" + short(libs[0], 36) + "”" if len(libs) == 1
                                                              else "%d papers in your library" % len(libs))
            reasons.append((round(parts["overlap"]), "overlap", text))
    else:
        reasons.append((0, "pending", "Not yet in INSPIRE: names only"))

    # notable: an author's citations (only from a collaboration's size down), a listed place
    nt = float(taste.get("notable", 1.0))
    if len(authors) <= BIG and famous:
        def known(f):
            n, docs = f
            tier = 34 if n >= 30000 else 26 if n >= 15000 else 15 if n >= 7000 else 6 if n >= 3000 else 0
            avg = n / docs if docs else 0           # (a prolific author with a modest average counts less)
            return tier * (1 if avg >= 100 else 0.6 if avg >= 50 else 0.3)
        top = max(((known(famous.get(a[0], (0, 0))), famous.get(a[0], (0, 0))[0], show_name(a[2])) for a in authors),
                  default=(0, 0, ""))
        tier, n = top[0], top[1]
        top = (n, top[2])
        if tier:
            parts["notable"] = tier * nt
            reasons.append((round(tier * nt), "notable", "%s · %s citations" % (top[1], kfmt(n))))
    places = []
    for a in authors:
        for af in a[3].get("affiliations", []) if a[3] else []:
            for nm, pat in taste.get("places", []):
                if re.search(pat, af.get("value", "")) and nm not in places:
                    places.append(nm)
    if places:                              # (half the way to a pick: with a little more, a pick; 21 Dec 2026)
        parts["place"] = PLACE * nt
        reasons.append((round(PLACE * nt), "place", " · ".join(places[:3])))

    tw = words(item["title"] + " " + item.get("abstract", ""))
    more = [t for t in taste.get("topics", []) if phrase_in(t, tw)]
    less = [t for t in taste.get("less", []) if phrase_in(t, tw)]
    if more:
        parts["topics"] = min(24, 12 * len(more))
        reasons.append((parts["topics"], "topic", " · ".join(more[:3])))
    if less:
        parts["less"] = -25 * len(less)
        reasons.append((parts["less"], "less", "Less of: " + ", ".join(less)))

    total = sum(parts.values())
    reasons.sort(key=lambda r: -r[0])
    return round(total, 1), reasons, {k: round(v, 1) for k, v in parts.items()}


def kfmt(n):
    return "%dk" % round(n / 1000) if n >= 10000 else "%.1fk" % (n / 1000) if n >= 1000 else str(n)


THRESHOLD = 38            # a typical day: 3 to 7 picks, about 5 (10 days, Nov 30 - Dec 11 2026)
PLACE = THRESHOLD / 2     # a listed place, at "Strong" (A nudge: half that); about 1.5 more picks a day (Dec 11-21)
# a really famous author, for the alerts: many citations, and many a paper (a total alone is a prolific author's too:
# Odintsov, 78k over 782 papers, is out; Vafa, 83k over 365, and Arkani-Hamed, 56k over 150, are in)
STAR_CITES, STAR_AVG = 30000, 150


def stars(rec, famous):
    """The paper's really famous authors (names), from its INSPIRE record: none for a collaboration's paper."""
    if not rec or len(rec.get("authors", [])) > BIG:
        return []
    out = []
    for a in rec["authors"]:
        k, _, name = person(a)
        n, docs = famous.get(k, (0, 0))
        if n >= STAR_CITES and docs and n / docs >= STAR_AVG:
            out.append(show_name(name))
    return out


def choose(scored, taste):
    """The day's picks: every paper from the threshold up, and at least the fewest asked for (taste.json's
    perDay[0]; there is no most)."""
    lo = int((taste.get("perDay") or [3])[0])
    ok = [s for s in scored if s["score"] > 0 and not s["parts"].get("yours")]
    ok.sort(key=lambda s: -s["score"])
    n = max(lo, sum(1 for s in ok if s["score"] >= THRESHOLD))
    return [s["id"] for s in ok[:n]]


def score_day(items, circle, taste):
    recs = by_arxiv(i["id"] for i in items)
    keys = {}
    for r in recs.values():
        if len(r.get("authors", [])) <= BIG:
            for a in r["authors"]:
                k, bai, name = person(a)
                keys[k] = bai
    famous = fame(circle, list(keys.items()))
    out = []
    for i in items:
        rec = recs.get(i["id"])
        s, reasons, parts = score(i, rec, circle, taste, famous)
        out.append({"id": i["id"], "type": i.get("type", "new"), "primary": i.get("primary"), "score": s,
                    "parts": parts, "why": [[r[1], r[2]] for r in reasons if r[2]],
                    "inspire": bool(rec),
                    "stars": [] if parts.get("muted") or parts.get("yours") else stars(rec, famous)})
    picks = choose(out, taste)
    return out, picks


# ---------------------------------------------------------------- commands
def day_items(day):
    """A day's hep-th announcement with its cross-lists, from the arXiv API."""
    return L.api_day("hep-th", day, True)


def learn(lib, circle, taste):
    """What the swipes teach (swipes.json, written by the app): an author of a paper added counts +1, of one passed
    on -1; the references of papers added count like the library's, those of papers passed on against. Authors in
    taste.json's "forget" are left out."""
    sw = lib.read("swipes.json", {})
    ids = [i for i, x in sw.items() if x.get("v") in ("add", "no")]
    recs = by_arxiv(ids) if ids else {}
    forget, me = set(taste.get("forget", [])), set(circle.get("meKeys", []))
    people, plus, minus = {}, {}, {}
    for i in ids:
        m, v = recs.get(i), 1 if sw[i]["v"] == "add" else -1
        if not m:
            continue
        if len(m.get("authors", [])) <= BIG:
            for a in m["authors"]:
                k, bai, name = person(a)
                if k not in me and k not in forget:
                    p = people.setdefault(k, {"key": k, "name": show_name(name), "n": 0})
                    p["n"] += v
        side = plus if v > 0 else minus
        for r in {recid(x.get("record")) for x in m.get("references", [])} - {None}:
            side[r] = side.get(r, 0) + 1
    # (sorted: the sets above come in any order, and a run that learns nothing must not change the file)
    circle["learned"] = {"people": {k: p for k, p in people.items() if p["n"]},
                         "plus": dict(sorted(plus.items())), "minus": dict(sorted(minus.items()))}


def level(s, picks):
    return 2 if s["id"] in picks or s["score"] >= THRESHOLD else 1 if s["score"] >= 12 and s["why"] else 0


def publish(lib, picks):
    """picks.json's cards drawn (titles and abstracts with their formulas, as feed.json's), and written."""
    cards = [c for d in picks["days"] for c in d["items"].values()]
    htmls, cache, css = L.math_html([L.tex_text(c["title"]) for c in cards] + [L.tex_text(c["abstract"]) for c in cards])
    for k, c in enumerate(cards):
        c["titleHtml"], c["abstractHtml"] = htmls[k], htmls[len(cards) + k]
    picks["math"] = {"cache": cache, "css": css}
    lib.write("picks.json", picks)


def today(lib, me=None, day=None, force=False, push=False):
    """The newest announcement's picks (or DAY's), into picks.json, as soon as arXiv lists the day: while INSPIRE has
    less than 80% of its papers (up to 16 hours after the announcement) the day is written incomplete, with only the
    papers from the threshold up (the papers not in INSPIRE yet scored by their names), and each later run adds what
    INSPIRE brings (a pick once shown stays); once complete, the fewest asked for too, and it is left as it is. A run
    that changes nothing writes nothing."""
    had_taste = lib.read("taste.json", None) is not None
    taste = taste_of(lib, me)
    circle = lib.read("circle.json", None)
    if (not circle or circle.get("me") != taste["me"] or
            (datetime.datetime.now(datetime.timezone.utc) - datetime.datetime.fromisoformat(circle["built"])).days >= CIRCLE_DAYS):
        circle = build_circle(lib, taste)
    if not had_taste:          # the first time: following the coauthors of two papers or more
        taste["follow"] = [{"name": show_name(p["name"]), "key": k} for k, p in
                           sorted(circle["people"].items(), key=lambda kv: -kv[1].get("co", 0)) if p.get("co", 0) >= 2]
        lib.write("taste.json", taste)
    picks = lib.read("picks.json", {"days": []})
    cross = taste.get("crossLists", True)
    due, listed = L.last_announcement()
    if day:
        iso, items = day.isoformat(), L.api_day("hep-th", day, cross)
    else:
        iso = listed.isoformat()
        have = next((d for d in picks["days"] if d["day"] == iso), None)
        if have and have.get("complete") and not force:
            L.say("picks: %s is done" % iso)
            return
        got, items = L.listing_new("hep-th", cross, iso)
        if got != iso:
            L.say("picks: arXiv's list is of %s, not yet %s" % (got, iso))
            return
    learn(lib, circle, taste)
    scored, chosen = score_day(items, circle, taste)
    lib.write("circle.json", circle)
    have = sum(s["inspire"] for s in scored)
    late = datetime.datetime.now(datetime.timezone.utc) - due > datetime.timedelta(hours=16)
    complete = have >= 0.8 * len(scored) or late or force or bool(day)
    if not complete:                        # (the fewest asked for wait for the whole day: no filler from names)
        strong = {s["id"] for s in scored if s["score"] >= THRESHOLD}
        chosen = [i for i in chosen if i in strong]
    # a day written before (incomplete): its picks stay, first (a card once in the deck does not go away)
    old = next((d for d in picks["days"] if d["day"] == iso), {"picks": [], "items": {}})
    kept = list(old["picks"])
    chosen = kept + [i for i in chosen if i not in kept]
    meta = {i["id"]: i for i in items}
    entry = {"day": iso, "complete": complete, "inspire": [have, len(scored)], "picks": chosen,
             "papers": {s["id"]: {"score": s["score"], "level": level(s, chosen), "type": s["type"],
                                  "why": [w for w in s["why"] if w[0] != "pending"][:4]} for s in scored},
             "items": {}}
    # the alerts: the day's papers by a really famous author (picked or not), unless taste.json's "alerts" is false
    if taste.get("alerts", True):
        entry["alerts"] = [{"id": s["id"], "names": s["stars"]} for s in sorted(scored, key=lambda s: -s["score"])
                           if s.get("stars")]
    for i in chosen + [a["id"] for a in entry.get("alerts", []) if a["id"] not in chosen]:
        m = meta.get(i) or old["items"].get(i)
        entry["items"][i] = {k: m.get(k) for k in ("title", "authors", "abstract", "type", "category")}
    if old.get("day") and not entry_changed(old, entry):
        L.say("picks: %s unchanged (%d of %d papers in INSPIRE)" % (iso, have, len(scored)))
        if push:
            L.push(lib, "Picks: %s (INSPIRE: %d of %d)" % (iso, have, len(scored)))     # (circle.json's citations)
        return
    days = [d for d in picks["days"] if d["day"] != iso] + [entry]
    days.sort(key=lambda d: d["day"], reverse=True)
    picks["days"] = days[:PICKS_DAYS]
    people = sorted(circle["learned"]["people"].values(), key=lambda p: (-abs(p["n"]), p["name"]))
    picks["learned"] = people[:40]
    picks["updated"] = L.now()
    publish(lib, picks)
    L.say("picks: %s, %d of %d papers (%d in INSPIRE): %s" % (iso, len(chosen), len(scored), have, ", ".join(chosen)))
    if push:
        L.push(lib, "Picks: %s" % iso)


def entry_changed(old, new):
    """Whether a day's entry says anything new: its picks, alerts, completeness, how much INSPIRE has, or scores and
    reasons."""
    keep = lambda d: [d.get(k) for k in ("picks", "alerts", "complete", "inspire", "papers")]
    return keep(old) != keep(new)


def due(lib):
    """Whether a run has work: the newest announcement's day not yet complete in picks.json (checked before the
    workflow installs anything, so that its many runs cost seconds once the day is done)."""
    _, listed = L.last_announcement()
    have = next((d for d in lib.read("picks.json", {"days": []})["days"] if d["day"] == listed.isoformat()), None)
    return not (have and have.get("complete"))


def dry(lib, n, out, library_before=None, me=None):
    taste = taste_of(lib, me)
    circle = build_circle(lib, taste, library_before)
    lib.write("circle.json", circle)
    _, listed = L.last_announcement()
    days, d = [], listed
    while len(days) < n:
        if d.weekday() < 5:
            days.append(d)
        d -= datetime.timedelta(days=1)
    res = {"built": L.now(), "taste": taste, "days": []}
    for day in days:
        items = day_items(day)
        time.sleep(3)
        L.say("%s: %d papers (%d cross-lists)" % (day, len(items), sum(i["type"] == "cross" for i in items)))
        scored, picks = score_day(items, circle, taste)
        lib.write("circle.json", circle)                     # (the citation totals, kept as they come)
        meta = {i["id"]: i for i in items}
        for s in scored:
            m = meta[s["id"]]
            s.update(title=m["title"], authors=m["authors"], abstract=m["abstract"])
        scored.sort(key=lambda s: -s["score"])
        res["days"].append({"day": day.isoformat(), "picks": picks, "papers": scored})
        Path(out).write_text(json.dumps(res, ensure_ascii=False, indent=1))
        for s in scored[:8]:
            L.say("  %5.1f %s %s%s | %s" % (s["score"], s["id"], "*" if s["id"] in picks else " ",
                                            short(s["title"], 50), "; ".join(w[1] for w in s["why"][:3])))


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--library", default=".")
    ap.add_argument("--me", help="the reader's INSPIRE BAI (for a library without taste.json)")
    ap.add_argument("--push", action="store_true")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("circle")
    sub.add_parser("due", help="due=true or due=false (for GITHUB_OUTPUT)")
    t = sub.add_parser("today")
    t.add_argument("--day", help="an earlier announcement day (YYYY-MM-DD) instead of the newest")
    t.add_argument("--force", action="store_true", help="write the day even if INSPIRE lacks many of its papers")
    d = sub.add_parser("dry")
    d.add_argument("n", type=int)
    d.add_argument("-o", "--out", required=True)
    d.add_argument("--library-before", help="leave out library papers added from this date (to test on them)")
    a = ap.parse_args()
    lib = L.Library(a.library)
    if a.cmd == "circle":
        lib.write("circle.json", build_circle(lib, taste_of(lib, a.me)))
    elif a.cmd == "today":
        today(lib, a.me, datetime.date.fromisoformat(a.day) if a.day else None, a.force, a.push)
    elif a.cmd == "due":
        print("due=" + ("true" if due(lib) else "false"))
    elif a.cmd == "dry":
        dry(lib, a.n, a.out, a.library_before, a.me)


if __name__ == "__main__":
    main()
