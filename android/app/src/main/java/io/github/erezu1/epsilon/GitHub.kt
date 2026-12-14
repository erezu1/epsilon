package io.github.erezu1.epsilon

import java.net.HttpURLConnection
import java.net.URL

/**
 * The library repo through GitHub's API: a file read raw (raw: picks.json can pass the contents API's 1 MB JSON
 * limit), and a workflow started (as the web app's src.run does).
 */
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

    /** Starts a workflow of the library repo on main (POST .../actions/workflows/<file>/dispatches); GitHub answers 204. */
    fun dispatch(conn: Library.Conn, workflow: String): Int {
        val url = URL(conn.api.trimEnd('/') + "/repos/" + conn.repo + "/actions/workflows/" + workflow + "/dispatches")
        val c = url.openConnection() as HttpURLConnection
        c.connectTimeout = 20_000
        c.readTimeout = 30_000
        c.useCaches = false
        c.requestMethod = "POST"
        c.doOutput = true
        c.setRequestProperty("Authorization", "Bearer " + conn.token)
        c.setRequestProperty("Accept", "application/vnd.github+json")
        c.setRequestProperty("X-GitHub-Api-Version", "2022-11-28")
        c.setRequestProperty("User-Agent", "Epsilon-Android")
        c.setRequestProperty("Content-Type", "application/json")
        try {
            c.outputStream.use { it.write("{\"ref\":\"main\"}".toByteArray(Charsets.UTF_8)) }
            return c.responseCode
        } finally {
            c.disconnect()
        }
    }
}
