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
  being added.
- `inspire`: `[have, total]`, how many of the day's papers (cross-lists included) INSPIRE had when the day was last
  written; absent in days written before 15 Dec 2026.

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
- `notable`: 0 (off), 0.5 (a nudge), 1 (strong). At strong a very highly cited author comes close to a pick alone; a
  listed place counts half the way to one (21 Dec 2026, Erez: "stronger boost, not alone"), so a place picks a paper
  together with a little more (shared references, an author the reader cites).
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
- D12. When feed.json's newest day is newer than picks.json's newest day, or picks.json has that day with
  `complete: false`, and no check (S3) is running, the app starts the picks workflow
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

## Explore's status (how far today's papers and picks are)

Words used here. E, the expected day: the day arXiv's last announcement lists (20:00 US Eastern, Sunday to Thursday,
half an hour allowed: the next calendar day). F: feed.json's newest day. P: picks.json's entry for F. "Tuesday" below
stands for the weekday of the day meant. Times are the device's own, as it writes them.

- S1. The status line is the first thing in Explore, above the deck (which stays first of everything else, D1). It is
  a button: a text, "Details" in the link color at its end, and under them a thin bar when the state has one. It is
  there in these states only, the first that holds:
  1. a check is running, arXiv's part: "Checking arXiv…", bar: the check's progress;
  2. a check is running, the picks' part: "Choosing your picks…", bar: the check's progress;
  3. F is before E: "Tuesday's papers are not in yet" (E's weekday), no bar;
  4. there is no P (and picks.json exists): "Tuesday's picks are not ready yet" (F's weekday), no bar;
  5. P has `complete: false`: "Waiting for INSPIRE · 62 of 111 papers", bar: 62 of 111 (without `inspire`: "Waiting
     for INSPIRE", no bar). One line at 390 px.
  Weekdays in these lines and in S4's messages are in English, as the sentences are. A picks run that D12 starts is
  not a check: the line stays as it is until picks.json has changed. Otherwise (P complete) there is no line. Without
  picks.json states 2, 4 and 5 never hold. Without a connection that can start a check (`src.run`) states 3 to 5 still
  show.
- S2. The line comes and goes with a height animation (the abstracts' time and curve); its text and bar change in
  place. With reduced motion it is just there or not; so too when Explore is first drawn, and when the reader is
  further down (the line is above the screen then: what they read stays where it is).
- S3. A check (the round button, pulling down, or by itself: `feedDue`) runs feed.yml, then, when P is missing or
  incomplete after it, waits for the picks run that follows feed.yml by itself (a `workflow_run`). Its progress is
  GitHub's own: the run's finished steps (`GET /actions/workflows/<file>/runs?per_page=1`, then `GET
  /actions/runs/<id>/jobs`), asked every 3 seconds; arXiv's part fills the bar to 60%, the picks' part the rest.
  It never goes back. Where GitHub does not tell of the run's steps, the bar runs without an amount (`indet`) to the
  check's end; where it does not tell of the run itself, the app watches feed.json instead, and the check ends with
  arXiv's part. It ends there too when F is still before E, and when the run failed.
- S4. How a check that the reader started ends, in a message:
  - new papers: "67 new papers." as soon as they are in;
  - none, and F still before E: "arXiv has not posted Tuesday's papers yet.";
  - none otherwise: "No new papers since the last check.";
  - the run failed on GitHub: "GitHub could not read arXiv's list. Try again in a few minutes.";
  - at its end, P incomplete: "INSPIRE has 62 of 111 papers so far, so more picks may come." with the button
    "Details", which opens the sheet (S5); it goes by itself after 8 seconds.
  The last comes after one of the first three, in its place, once the picks' part is over.
  A check the app started by itself shows only the first of these. While the sheet (S5) is open it says it all, and no
  message comes.
- S5. Tapping the line opens a sheet (the app's bottom sheet), titled with the day ("Tuesday, December 15", as the
  device writes it: E while F is before E, else F; then, too, P is taken as missing in the steps), with three steps,
  each with its mark (done, under way, or waiting), its name and a sentence:
  1. "arXiv's list": "67 new papers, in since 10:57 AM." (`feed.checked`, when the day's list first came in; without
     it just "67 new papers."); when F is before E: "Not posted yet. arXiv posts around 2:00 AM; on some holidays it
     does not."; while state 1 holds: "Being read now.";
  2. "INSPIRE's records": "62 of 111 papers, cross-lists included." with a bar, and "Your picks are chosen by each
     paper's references and authors, which come from INSPIRE. Most days it has nearly all by 9:30 AM; some days it
     takes longer." (9:30 AM: 08:30 UTC of E, in the device's time); when P is complete, only the count, "98 of 111
     papers."; without P: "Looked up once arXiv's list is in.";
  3. "Your picks": "6 so far. More are added as INSPIRE gets papers, until it has 89 of them, or 6:30 PM at the
     latest." (89: 80% of 111, rounded up; the time: 16 hours after 20:30 US Eastern of the announcement E came with;
     arXiv's own "around 2:00 AM" in step 1 is 20:00 US Eastern); "Nothing strong so far. ..." when P has no picks;
     complete: "6 picks."; without P: "Chosen a minute or two after arXiv's list is in."; while state 2 holds: "Being
     chosen now."
  Without `inspire` step 2 says "Not all of the papers yet." for the count (P complete: "The papers are in."), without
  a bar, and step 3 "until it has most of them". Marks: state 3 waiting, waiting, waiting; state 4 done, waiting,
  waiting; state 5 done, under way, under way. While state 1 holds step 1 is under way with a bar, how far that part
  of the check is, 0 to 100%; while state 2 holds, so is step 3.
  And a button "Check again" (absent without `src.run`): it starts a check (S3) and the sheet stays, its steps and
  bars changing as the check goes; it is disabled and says "Checking…" meanwhile.
- S6. When new picks arrive while Explore is open they join the deck (D2) without moving the top card, until it is
  decided. (As the app opens, the kept copies giving way to the library's lists, D2's order holds.)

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
- Status: the line `button#fit-status[data-state="1".."5"]` (absent, or inside a closed wrapper of no height, without
  one), its text `.fs-text`, its bar `.app-progress` (with `indet` when it has no amount; else `aria-valuenow` 0 to
  100); in the sheet (`.app-sheet`), each step `.fs-step[data-step="arxiv"|"inspire"|"picks"][data-mark="done"|"now"|"wait"]`
  and the button `[data-fs-check]`.
- Explore rows: the mark `.fit-mark[data-level="1"|"2"]` holding the reason text; the tag `.for-you-tag`; a followed
  author's name wrapped in `.au-follow`; the order control `button[data-fit-sort="arxiv"|"fit"]` with
  `aria-pressed` (or `aria-checked`) on the chosen one.
- Taste tab: the tab button `[data-settings-tab="taste"]`; each section `[data-taste="perDay"|"follow"|"mute"|
  "places"|"notable"|"topics"|"less"|"crossLists"|"learned"]`; in a chip section each chip `.taste-chip` with its
  text, its remove button `button[data-taste-remove]`, the add button `button[data-taste-add]`, the text field
  `input[data-taste-input]`; perDay's and notable's choices `button[data-value]` with `aria-pressed`/`aria-checked`;
  crossLists a checkbox or switch `[data-taste-toggle]`.
