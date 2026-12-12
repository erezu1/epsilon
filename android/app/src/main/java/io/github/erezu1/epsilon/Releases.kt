package io.github.erezu1.epsilon

import org.json.JSONArray

/**
 * The app's releases on GitHub (no Android in here, for the unit tests). The convention: tag android-<versionCode>,
 * title "Epsilon for Android <versionName>", one asset epsilon.apk (the same name in every release, so that
 * https://github.com/erezu1/epsilon/releases/latest/download/epsilon.apk is always the newest).
 */
object Releases {
    data class Release(val code: Int, val name: String, val apkUrl: String, val apkName: String, val size: Long)

    private val TAG = Regex("""^android-(\d+)$""")
    private val ASSET = Regex("""^epsilon-(.+)\.apk$""", RegexOption.IGNORE_CASE)
    private val TITLE = Regex("""^Epsilon for Android\s+(.+)$""")

    /** The highest versionCode among android-<code> releases with an .apk asset; null if none. */
    fun newest(releasesJson: String): Release? {
        val list = JSONArray(releasesJson)
        var best: Release? = null
        for (i in 0 until list.length()) {
            val r = list.optJSONObject(i) ?: continue
            if (r.optBoolean("draft")) continue
            val code = TAG.find(r.optString("tag_name"))?.groupValues?.get(1)?.toIntOrNull() ?: continue
            val assets = r.optJSONArray("assets") ?: continue
            var apk: Release? = null
            for (j in 0 until assets.length()) {
                val a = assets.optJSONObject(j) ?: continue
                val file = a.optString("name")
                val url = a.optString("browser_download_url")
                if (!file.endsWith(".apk", ignoreCase = true) || !url.startsWith("https://")) continue
                val name = TITLE.find(r.optString("name").trim())?.groupValues?.get(1)
                    ?: ASSET.find(file)?.groupValues?.get(1)        // (an older naming: epsilon-<versionName>.apk)
                    ?: "build $code"
                apk = Release(code, name, url, file, a.optLong("size"))
                break
            }
            if (apk != null && (best == null || apk.code > best.code)) best = apk
        }
        return best
    }
}
