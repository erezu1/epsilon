# Epsilon for Android

A small app, sideloaded (not in a store), that shows the Epsilon web app (https://erezu1.github.io/epsilon/) full
screen and adds what a web page cannot: a morning notification of the day's paper picks.

## What it does

- **The web app in a WebView**: JavaScript, local storage and the service worker as in Chrome; edge to edge, with
  the bars' icons light or dark on the page's ground (it follows the system's light/dark, and a theme chosen in the
  app's settings). Back goes back in the page's history, and leaves at its start. Links to other sites (arXiv,
  INSPIRE, doi.org, GitHub) open in the browser; downloads go to the system's Downloads. Rotating the phone or
  coming back to the app keeps the page.
- **The library connection**: the web app keeps it in its local storage (`l2m-app`: repo and token). After each
  page load (and when the app is left) the app copies repo and token into its own encrypted storage
  (EncryptedSharedPreferences), for the morning check. The WebView's storage is not Chrome's: connect the
  library once inside the app (Settings, as on the web). "Forget the token" there forgets it here too.
- **The morning notification**: at 08:30, or the time chosen (WorkManager, inexact) the app reads `picks.json` and `swipes.json`
  from the library repo (GitHub's contents API, raw). When the newest day is newer than the last one it told
  about, and the job is done with it (picks.json `complete`: INSPIRE has most of its papers; until then picks are
  still being added, and the run counts as finding nothing new), or this is the morning's last try (then as it is),
  and some of its picks have no swipe yet, it posts one notification per such pick (at most 10, best
  first): its title (TeX turned into plain text: AdS$_3$ as AdS₃), its strongest reason as the text ("27 references
  in common"; no reason: the authors), the authors and every reason when expanded; only the first makes a sound.
  Tapping one opens Explore at that paper with its abstract open (the web app's `?v=new&a=<arXiv id>`, or, the
  page already open, its `L2M_showNew`). With two or more they are grouped under "N picks for you", which opens
  Explore at the top, where the picks' deck is (all of them, past 10 too). While picks.json has no new day yet, it tries again every 30 minutes
  until 3 h 30 min after the morning time (08:30 -> 12:00; never past midnight), then waits for the next morning
  (weekends simply find nothing new). GitHub runs the library's scheduled jobs late by hours some days, or not at
  all, so a morning run that finds no new day on a Monday to Friday starts the `picks.yml` and `feed.yml` workflows
  itself (GitHub's API, the same token; at most once in 25 minutes; a failure is only logged). The same day's alerts (picks.json's `alerts`: papers by a really famous
  author, picked or not) each get a notification of their own on the "Famous names" channel (high importance),
  "New paper by Lance J. Dixon" ("A and B"; "A, B and others"), the paper's title as the text and the authors when
  expanded, unless swiped "no"; at most 5 a day, then one "N more papers by famous names". Tapping one opens Explore
  at its paper, as a pick's does; a pick with an alert gets only the alert (unless "Famous names" is off). They and
  the picks are one group; each notification's id comes from its arXiv id, so a rerun replaces rather than repeats it.
  Turn them off in Android's settings for the app (the channel), or with taste.json's `alerts: false`. Without a network it waits
  for one. Channel: "Daily picks". The schedule survives reboots (WorkManager) and updates of the app.
- **"Morning time"**: long-press the app's icon for this shortcut: the system's time picker on the time now
  chosen (08:30 at first); Set moves the next check to that time ("Morning check at 7:45").
- **"Check picks now"**: the other shortcut there. It checks at once and always says what it
  found (the picks and the famous names' papers, "No picks left to decide", or what went wrong), without waiting
  for the morning. With no new day it starts the two workflows too (any day, no 25-minute limit) and says so: the
  picks come once INSPIRE has the day's papers (usually 8–9:30 in Amsterdam).
- On first launch (Android 13 and later) it asks to allow notifications, with one sentence on why.
- **Updates**: the app looks at this repo's public releases (GitHub's API, no token) in the morning run (at most
  once in 20 hours) and at launch (when the last look is over 12 hours old); failures are silent. A release tagged
  `android-<versionCode>` with an `.apk` asset (`epsilon.apk`) and a higher versionCode than the app's is an update: a notification
  on the "App updates" channel ("Epsilon 1.2 is ready to install"; once per version, again after 7 days if still
  not installed) and, at launch, a dialog once per version. Installing downloads the APK into the app's cache
  (older downloads deleted), with a progress dialog, and hands it to Android's installer. The first time, Android
  asks to allow Epsilon to install apps. An update must be signed with the same key (below).

The worker's logic (`Picks.kt`, `Plan.kt`) and the release parsing (`Releases.kt`) have no Android in them and are
covered by plain unit tests.

## Building

Needs JDK 17 and the Android SDK (platform 35, build-tools 35.0.0):

```sh
brew install openjdk@17
export JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home
# the SDK at ~/Library/Android/sdk (command-line tools, then sdkmanager "platform-tools" "platforms;android-35" "build-tools;35.0.0")
echo "sdk.dir=$HOME/Library/Android/sdk" > local.properties      # (not committed)
./gradlew assembleRelease                  # -> app/build/outputs/apk/release/app-release.apk
./gradlew testReleaseUnitTest              # the picks and schedule tests
./gradlew testReleaseUnitTest -Ppicks=/path/to/picks.json -Pswipes=/path/to/swipes.json
                                           # also prints what the notification would say for these files
```

## The signing key

The release key is **not** in the repo: it lives in `~/.epsilon-android/`:

- `release.jks`: the keystore (alias `epsilon`, RSA 4096, valid 100 years)
- `keystore.properties`: `storeFile`, `storePassword`, `keyAlias`, `keyPassword` (a random password; mode 600)

`app/build.gradle.kts` reads them from there; without them the release APK is built unsigned. Keep a copy of
both files somewhere safe: an update must be signed with the same key, or Android refuses it (the app would have
to be uninstalled first, losing its WebView storage, so the library would need connecting again).

## Releasing a new version

1. In `app/build.gradle.kts`, raise `versionCode` by one and set `versionName` (e.g. 3 and "1.2").
2. Build and check it, and keep a copy by version (`release/` is not committed; Google Drive syncs it):
   ```sh
   ./gradlew assembleRelease testReleaseUnitTest
   mkdir -p release && cp app/build/outputs/apk/release/app-release.apk release/epsilon-1.2.apk
   ```
3. Publish it as a release of erezu1/epsilon: the tag `android-<versionCode>`, the title "Epsilon for Android
   <versionName>", one asset always named `epsilon.apk`, marked as the latest release:
   ```sh
   tmp=$(mktemp -d) && cp release/epsilon-1.2.apk "$tmp/epsilon.apk"
   gh release create android-3 "$tmp/epsilon.apk" --repo erezu1/epsilon --latest \
     --title "Epsilon for Android 1.2" --notes "What changed, in a line or two."
   rm -r "$tmp"
   ```
   The phones see it at their next morning run or launch. The permanent link to the newest APK, for a first
   install: https://github.com/erezu1/epsilon/releases/latest/download/epsilon.apk (it follows the release marked
   latest, so any other release made in this repo should be created with `--latest=false`).

## Installing on the phone

Copy the APK to the phone (Google Drive, a cable, or email), open it from Files (or the browser's downloads), allow
that app to install unknown apps once when Android asks, and tap Install. An update is installed the same way
over the old one (same key, higher `versionCode` in `app/build.gradle.kts`).
