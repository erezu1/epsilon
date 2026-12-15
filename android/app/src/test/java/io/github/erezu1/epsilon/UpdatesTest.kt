package io.github.erezu1.epsilon

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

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
}
