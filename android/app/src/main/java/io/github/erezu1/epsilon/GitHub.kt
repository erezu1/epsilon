package io.github.erezu1.epsilon

import java.net.HttpURLConnection
import java.net.URL

/** A file of the library repo, read raw through GitHub's contents API (raw: picks.json can pass its 1 MB JSON limit). */
object GitHub {
    class Reply(val code: Int, val body: String?)

    fun raw(conn: Library.Conn, path: String): Reply {
        val url = URL(conn.api.trimEnd('/') + "/repos/" + conn.repo + "/contents/" + path)
        val c = url.openConnection() as HttpURLConnection
        c.connectTimeout = 20_000
        c.readTimeout = 60_000
        c.useCaches = false
        c.instanceFollowRedirects = true
        c.setRequestProperty("Authorization", "Bearer " + conn.token)
        c.setRequestProperty("Accept", "application/vnd.github.raw+json")
        c.setRequestProperty("X-GitHub-Api-Version", "2022-11-28")
        c.setRequestProperty("User-Agent", "Epsilon-Android")
        try {
            val code = c.responseCode
            val body = if (code in 200..299) c.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() } else null
            return Reply(code, body)
        } finally {
            c.disconnect()
        }
    }
}
