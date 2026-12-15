# Daily picks: design and rules

Every announcement day, the day's hep-th papers that clear the bar (at least 3, or the number the reader sets) (cross-lists included) are picked for the reader, each
with the facts that make it one. The plan with mockups: https://claude.ai/artifact/52UUJcyNBVe7ZaKXw5MRfR.
Erez's decisions (12 Dec 2026): the deck sits at the top of Explore (no new tab); a left swipe ("not for me")
teaches the score; well-known people and places can pick a paper on their own; cross-lists are in the pool; no
API key (the score runs free in GitHub Actions; a monthly review of the taste is done with Claude by hand).

## Files (library repo)

The backend (`epsilon_picks.py`, run by the library's `picks.yml` workflow) writes `picks.json`, `circle.json`
and, the first time, `taste.json`. The app writes `swipes.json` and `taste.json`. Nothing else writes them.

The workflow starts after every feed run, every 20 minutes from 06:13 to 10:53 UTC on weekdays, from the app (D12)
and from the Android app's morning check, because GitHub starts scheduled runs hours late or drops them (14 Dec
2026: none ran). Its first step (`epsilon_picks.py due`) ends a run in seconds once the newest day is complete.
The day is written as soon as arXiv lists it, incomplete (`complete: false`): only the papers from the threshold up,
those not in INSPIRE yet scored by their names; each later run adds what INSPIRE brings (INSPIRE has most of a day's
papers about 07:00–08:30 UTC, some days far fewer: 15 Dec 2026, 62 of 111 all day). A pick once written stays. The
day is complete when INSPIRE has 80% of its papers, or 16 hours after the announcement; then the fewest asked for are
added too. A run that changes nothing writes nothing. arXiv's /new page is read past arXiv's cache when the cached
copy is of an older day (15 Dec 2026: Monday's list until about 09:00 UTC).

### picks.json (written by the job; the app only reads it)

```json
{
 "updated": "2026-12-12T09:14:03+00:00",
 "days": [
  {"day": "2026-12-11",
   "complete": true,
   "picks": ["2612.17034", "2612.15638", "2612.16036"],
   "papers": {
     "2612.17034": {"score": 72.1, "level": 2, "type": "new",
                    "why": [["citesyou", "Cites your “Type II string theory on AdS3×S3×T4…”"],
                            ["overlap", "33 references in common"]]},
     "2612.15600": {"score": 0, "level": 0, "type": "new", "why": []}
   },
   "alerts": [{"id": "2612.16541", "names": ["Cumrun Vafa"]}],
   "items": {
     "2612.17034": {"title": "...", "titleHtml": "...", "authors": ["..."], "abstract": "...",
                    "abstractHtml": "...", "type": "new", "category": "hep-th"}
   }}
 ],
 "learned": [{"key": "r1009133", "name": "Matthias R. Gaberdiel", "n": 2}],
 "math": {"cache": "...", "css": "..."}
}
```

- `days`: newest first, the last 30 announcement days. `picks`: the day's picks in order, best first.
- `papers`: every paper of the day, new submissions and cross-lists, by arXiv id. `level` is 2 (a strong match:
  every pick, and any paper over the pick threshold), 1 (some match) or 0 (none). `why` is the facts, strongest
  first, as `[kind, text]`; kinds: `follow`/`people` (a followed author, coauthor, cited, citing or library
  author), `citesyou`, `overlap`, `notable`, `place`, `topic`, `less`, `yours` (the reader's own paper),
  `pending` (not in INSPIRE yet: names only).
- `alerts`: the day's papers (picked or not) with a really famous author, best scored first, for a notification of
  their own (Erez, 12 Dec 2026): an author with at least 30k citations from papers of at most 10 authors and at
  least 150 a paper on average (a total alone is also a prolific author's). Never a muted author's paper, the
  reader's own, or a collaboration's. Absent when taste.json's `alerts` is false. Their papers are in `items` too.
- `items`: the picks' cards in full (and the alerts' papers), so that a cross-list missing from feed.json (Explore may hide cross-lists)
  can still be shown. `titleHtml`/`abstractHtml` are drawn like feed.json's, with `math` like feed.json's `math`.
- `learned`: what the swipes taught, per author (`n` > 0: more, < 0: less), for the Taste tab.
- `complete`: false while INSPIRE lacks more than a fifth of the day's papers (16 hours at most): picks are still
  being added. The Android app tells a day once it is complete, or at its morning's last try as it is.

### swipes.json (written by the app only)

```json
{"2612.17034": {"v": "add", "at": "2026-12-12T08:01:00.000Z", "day": "2026-12-11"},
 "2612.15638": {"v": "no",  "at": "...", "day": "2026-12-11"},
 "2612.16036": {"v": "later", "at": "...", "day": "2026-12-11"}}
```

`v`: `add` (swiped right: added to the library), `no` (swiped left: not for me), `later` (put back). An undo removes
the entry (or restores the one it replaced). Written with `src.putJSON` and its sha (read with `src.readWithSha`),
like reading.json; a 409 (someone else wrote) re-reads, merges by id (the later `at` wins) and writes again.

### taste.json (the job makes it once; then the app's Taste tab edits it)

```json
{"me": "Erez.Y.Urbach.1",
 "perDay": [3],
 "follow": [{"name": "Ofer Aharony", "key": "r997613"}],
 "mute": [],
 "places": [["IAS", "Inst\\. Advanced Study"], ["Princeton", "^Princeton U"]],
 "notable": 1.0,
 "topics": ["string stars", "Hagedorn"],
 "less": [],
 "crossLists": true,
 "alerts": true,
 "forget": []}
```

- `perDay`: [fewest] picks a day (1 to 7; 3 at first). There is no most: every paper that clears the bar is picked
  (Erez, 12 Dec 2026), and a quiet day still gets the fewest.
- `follow`/`mute`: people; `key` is INSPIRE's author record (`r` + number) when known; a name typed in the app is
  stored as `{"name": ...}` and matched by name.
- `places`: [shown name, pattern matched against INSPIRE affiliations]; a place typed in the app gets its name as
  the pattern (escaped).
- `notable`: 0 (off), 0.5 (a nudge), 1 (strong: can pick a paper alone).
- `topics`: phrases found in the title or abstract, word for word in a row; `less`: phrases held against a paper.
- `forget`: author keys whose learned weight the reader removed.
- `alerts`: false leaves `alerts` out of picks.json (absent means true). The Android app also lets the "Famous
  names" notifications be turned off in Android's own settings, as a channel.

## The deck (top of Explore)

- D1. The deck is the first thing in Explore, above the day lists, in the text column. It shows the queue's first
  card in full with the next two edges stacked behind it (as in the mockup).
- D2. The queue: the picks of the 10 newest days in picks.json (its 10 newest entries) that have no swipe, or whose swipe is `later`. Order:
  undecided before later; undecided by day (newest first), then by pick order; later ones by their `at`.
- D3. A card: title (titleHtml; a link to the paper as Explore's rows link), authors (all, wrapped), a line with
  "hep-th · <id>" (or "cross-list from <category>") and the day, the `why` chips (at most four), the abstract
  (abstractHtml) clipped to the card with a fade. Tapping the card body (not a link or chip) opens the whole
  abstract in place, with the same height animation and curve as Explore's abstracts; tapping again closes it.
- D4. Right (a drag past the threshold, the ＋ button, or → with the deck focused): the paper is added to the library
  as Explore's ＋ adds it, and `{v: "add"}` is written. Left (drag, ×, ←): `{v: "no"}`. Later (◷, ↓): `{v: "later"}`
  and the card goes to the back of the queue.
- D5. A drag: the card follows the finger horizontally with a slight tilt; "Add" (left top, green) or "Not for me"
  (right top, red) fades in with the distance. Released past 30% of the card's width (or a fast fling) it flies off
  that side; otherwise it springs back. Vertical movement scrolls the page as usual (`touch-action: pan-y`): the card
  owns horizontal drags only, so swiping between Library and Explore keeps working everywhere else.
- D6. After each decision a message (the app's bottom glass sheet) says "Added" / "Not for me" / "Later" with Undo
  for 5 seconds. Undo brings the card back on top and removes the swipe (an add is not undone in the library: the
  message says so: "Added · it stays in your library").
- D7. When no undecided card is left, the deck folds (height animation on the abstracts' curve) to one line:
  "Today's picks are done · 2 added · 3 not for me" (counts of the newest day), plus "· 2 for later" if any; the
  line's "Show" opens the deck again with the later cards, or if none, the newest day's picks with their decisions
  marked (a swipe changes the decision).
- D8. The Explore tab shows a count (the tab's badge) of undecided cards, later ones not counted; none at zero.
- D9. Wide screens (≥ 720px): the same deck, with the three buttons under the card and a line of keys
  ("← not for me · ↓ later · → add · Space abstract"); the keys work while the deck has focus (it is focusable and
  takes focus when clicked).
- D10. No picks.json, or no picks in its 10 newest days: no deck, no line, no badge.
- D11. Without write access (no `src.putJSON`): the deck shows, the buttons and drags work, the swipes are kept on
  the device only (localStorage) and the add is not offered (the right button hidden; a right drag springs back).
- D12. When feed.json's newest day is newer than picks.json's newest day, the app starts the picks workflow
  (`src.run("picks.yml")`), at most once in 45 minutes (a stamp in localStorage), and reads picks.json again when
  it next refreshes Explore (as after a feed check).

## Marks in Explore

- E1. Each Explore row whose paper has a `papers` entry in picks.json: level 2 shows a filled dot, level 1 a ring,
  before the first `why` text, on one line under the authors (cut with "…"). Level 0: nothing.
- E2. A pick's title starts with a small "For you" tag.
- E3. In the authors line, a followed author (taste.json `follow`, by name) is in ink and semibold.
- E4. A control at the top of the Explore list: "arXiv order | For you first" (the app's segmented control).
  "For you first" orders each day's papers by score, highest first; arXiv order is the default; the choice is kept
  on the device.
- E5. Explore's address `?v=new&a=<arXiv id>` opens Explore at that paper: its day shown, the row brought under the bar
  and its date (a smooth scroll; a far one jumps to within a screen first), then its abstract slides open as a tap on
  its title opens it. A paper not in the lists yet waits for the fresh lists; still missing then, Explore stays as it
  is. The address becomes `?v=new` (a reload does not do it again). The Android app's notifications use it, or, the
  page already open, `window.L2M_showNew(id)`.

## The Taste tab (Settings)

- T1. Settings get a third tab, "Taste", after View and System, when the library is connected with write access.
  Without taste.json yet, it says "Your taste settings appear after the first picks are made."
- T2. Sections, top to bottom: Picks a day (the fewest: 1–7, the app's segmented control), People you
  follow (chips with ×, "+ Add" opens a text field: Enter adds), Muted people (same), Places (same, by name),
  Well-known people and places (Off / A nudge / Strong), Topics (chips + Add), Less of (chips + Add), Cross-lists in
  picks (on/off), Learned from your swipes (picks.json `learned`: name and "+2" / "−1", × removes: its key goes into
  `forget`).
- T3. Every change is written to taste.json (`src.writeJSON`, message "Taste: <what changed>") 800 ms after the last
  change; the tab shows nothing while saving and a quiet line if a write fails.
- T4. Text the reader types is stored as typed (trimmed); duplicates are not added.

## Hooks (fixed names, for the spec test)

The code may use any other classes it likes, but these must exist as described:

- Deck: `#picks-deck` (the deck; absent per D10; focusable); each card `.pick-card[data-id="<arXiv id>"]`, the top
  card also `[data-top]`; buttons `button[data-pick-act="add"|"no"|"later"]`; the folded line `#picks-done` with a
  `button[data-pick-show]`; the Explore tab's count `.picks-badge` (text: the number; absent or hidden at zero).
- Undo: the message's button `button[data-pick-undo]`.
- Explore rows: the mark `.fit-mark[data-level="1"|"2"]` holding the reason text; the tag `.for-you-tag`; a followed
  author's name wrapped in `.au-follow`; the order control `button[data-fit-sort="arxiv"|"fit"]` with
  `aria-pressed` (or `aria-checked`) on the chosen one.
- Taste tab: the tab button `[data-settings-tab="taste"]`; each section `[data-taste="perDay"|"follow"|"mute"|
  "places"|"notable"|"topics"|"less"|"crossLists"|"learned"]`; in a chip section each chip `.taste-chip` with its
  text, its remove button `button[data-taste-remove]`, the add button `button[data-taste-add]`, the text field
  `input[data-taste-input]`; perDay's and notable's choices `button[data-value]` with `aria-pressed`/`aria-checked`;
  crossLists a checkbox or switch `[data-taste-toggle]`.
