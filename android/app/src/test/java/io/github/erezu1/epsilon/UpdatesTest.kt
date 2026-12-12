package io.github.erezu1.epsilon

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime

class UpdatesTest {

    private val releases = """
    [
     {"tag_name": "v1.5.5", "name": "Epsilon 1.5.5", "draft": false,
      "assets": [{"name": "epsilon-1.5.5.zip", "size": 100, "browser_download_url": "https://github.com/erezu1/epsilon/releases/download/v1.5.5/epsilon-1.5.5.zip"}]},
     {"tag_name": "android-9", "name": "Epsilon for Android 1.9", "draft": false,
      "assets": [{"name": "notes.txt", "size": 5, "browser_download_url": "https://github.com/erezu1/epsilon/releases/download/android-9/notes.txt"}]},
     {"tag_name": "android-3", "name": "Epsilon for Android 1.2", "draft": false,
      "assets": [{"name": "epsilon.apk", "size": 2800000, "browser_download_url": "https://github.com/erezu1/epsilon/releases/download/android-3/epsilon.apk"}]},
     {"tag_name": "android-4x", "name": "not the convention", "draft": false,
      "assets": [{"name": "epsilon.apk", "size": 1, "browser_download_url": "https://github.com/erezu1/epsilon/releases/download/android-4x/epsilon.apk"}]},
     {"tag_name": "android-2", "name": "Epsilon for Android 1.1", "draft": false,
      "assets": [{"name": "epsilon.apk", "size": 2767254, "browser_download_url": "https://github.com/erezu1/epsilon/releases/download/android-2/epsilon.apk"}]}
    ]
    """

    @Test fun newestReleaseWithAnApk() {
        val r = Releases.newest(releases)!!
        assertEquals(3, r.code)
        assertEquals("1.2", r.name)
        assertEquals("epsilon.apk", r.apkName)
        assertEquals("https://github.com/erezu1/epsilon/releases/download/android-3/epsilon.apk", r.apkUrl)
        assertEquals(2800000L, r.size)
    }

    @Test fun versionNameFromTheTitle() {
        // the title gives the name; without the convention's title, an older asset name; else the build number
        val j = """[{"tag_name": "android-7", "name": "Epsilon for Android 2.0", "assets": [{"name": "epsilon.apk", "browser_download_url": "https://x/epsilon.apk"}]}]"""
        assertEquals("2.0", Releases.newest(j)!!.name)
        val k = """[{"tag_name": "android-7", "name": "", "assets": [{"name": "epsilon-2.0.apk", "browser_download_url": "https://x/epsilon-2.0.apk"}]}]"""
        assertEquals("2.0", Releases.newest(k)!!.name)
        val l = """[{"tag_name": "android-7", "name": "", "assets": [{"name": "epsilon.apk", "browser_download_url": "https://x/epsilon.apk"}]}]"""
        assertEquals("build 7", Releases.newest(l)!!.name)
    }

    @Test fun noReleases() {
        assertNull(Releases.newest("[]"))
        assertNull(Releases.newest("""[{"tag_name": "v1.0", "assets": []}, {"tag_name": "android-5", "assets": []}]"""))
    }

    private val zone = ZoneId.of("America/New_York")
    private fun at(s: String) = ZonedDateTime.of(LocalDateTime.parse(s), zone)

    @Test fun customMorningTime() {
        val t = LocalTime.of(7, 45)
        // later than now today: today; earlier: tomorrow
        assertEquals(at("2026-12-14T07:45"), Plan.nextMorning(at("2026-12-14T06:00"), t))
        assertEquals(at("2026-12-15T07:45"), Plan.nextMorning(at("2026-12-14T07:45"), t))
        assertEquals(at("2026-12-15T07:45"), Plan.nextMorning(at("2026-12-14T09:10"), t))
        // the window: every 30 minutes until 11:15 (3 h 30 min after)
        assertEquals(LocalTime.of(11, 15), Plan.windowEnd(t))
        assertEquals(at("2026-12-14T08:15"), Plan.nextRun(at("2026-12-14T07:45"), false, t))
        assertEquals(at("2026-12-14T11:15"), Plan.nextRun(at("2026-12-14T10:45"), false, t))
        assertEquals(at("2026-12-15T07:45"), Plan.nextRun(at("2026-12-14T10:50"), false, t))
        assertEquals(at("2026-12-15T07:45"), Plan.nextRun(at("2026-12-14T07:46"), true, t))
        // 08:30 as before: until 12:00
        assertEquals(LocalTime.of(12, 0), Plan.windowEnd(LocalTime.of(8, 30)))
    }

    @Test fun lateMorningTimeStopsBeforeMidnight() {
        val t = LocalTime.of(22, 0)
        assertEquals(LocalTime.of(23, 59), Plan.windowEnd(t))
        assertEquals(at("2026-12-14T23:50"), Plan.nextRun(at("2026-12-14T23:20"), false, t))
        assertEquals(at("2026-12-15T22:00"), Plan.nextRun(at("2026-12-14T23:30"), false, t))
        assertEquals(at("2026-12-14T22:00"), Plan.nextRun(at("2026-12-14T15:00"), false, t))
        assertEquals(LocalTime.of(23, 59), Plan.windowEnd(LocalTime.of(20, 30)))
        assertEquals(LocalTime.of(23, 29), Plan.windowEnd(LocalTime.of(19, 59)))
    }
}
