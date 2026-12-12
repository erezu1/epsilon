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
- **The morning notification**: at 08:30 (WorkManager, inexact) the app reads `picks.json` and `swipes.json`
  from the library repo (GitHub's contents API, raw). When the newest day is newer than the last one it told
  about, and some of its picks have no swipe yet, it posts "N picks for you", the first pick's title as the
  text, and up to five titles when expanded (TeX in titles turned into plain text: AdS$_3$ as AdS₃). Tapping it
  opens Explore, where the picks' deck is. While picks.json has no new day yet, it tries again every 30 minutes
  until 12:00, then waits for the next 08:30 (weekends simply find nothing new). Without a network it waits
  for one. Channel: "Daily picks". The schedule survives reboots (WorkManager) and updates of the app.
- **"Check picks now"**: long-press the app's icon for this shortcut. It checks at once and always says what it
  found (the picks, "No picks left to decide", or what went wrong), without waiting for 08:30.
- On first launch (Android 13 and later) it asks to allow notifications, with one sentence on why.

The worker's logic (`Picks.kt`, `Plan.kt`) has no Android in it and is covered by plain unit tests.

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

## Installing on the phone

Copy the APK to the phone (Google Drive, a cable, or email), open it from Files (or the browser's downloads), allow
that app to install unknown apps once when Android asks, and tap Install. An update is installed the same way
over the old one (same key, higher `versionCode` in `app/build.gradle.kts`).
