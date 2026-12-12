package io.github.erezu1.epsilon

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.core.content.edit
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKeys
import org.json.JSONObject
import org.json.JSONTokener
import java.io.File

/**
 * The library connection, copied from the web app's localStorage ("l2m-app": {"repo", "token", "api"?}) into the
 * app's private, encrypted storage, so that the morning check can read picks.json without the page.
 */
object Library {
    data class Conn(val repo: String, val token: String, val api: String)

    private const val FILE = "library"
    private const val TAG = "Epsilon"
    private val REPO = Regex("""^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$""")
    const val DEFAULT_API = "https://api.github.com"

    @Volatile private var cached: SharedPreferences? = null

    private fun prefs(ctx: Context): SharedPreferences {
        cached?.let { return it }
        synchronized(this) {
            cached?.let { return it }
            val app = ctx.applicationContext
            fun open() = EncryptedSharedPreferences.create(
                FILE, MasterKeys.getOrCreate(MasterKeys.AES256_GCM_SPEC), app,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
            )
            val p = try {
                open()
            } catch (e: Exception) {
                // a key the keystore no longer has (it happens after some restores): start afresh; the page has it
                Log.w(TAG, "library store unreadable, reset", e)
                app.deleteSharedPreferences(FILE)
                File(app.filesDir.parentFile, "shared_prefs/$FILE.xml").delete()
                open()
            }
            cached = p
            return p
        }
    }

    fun load(ctx: Context): Conn? {
        val p = try { prefs(ctx) } catch (e: Exception) { return null }
        val repo = p.getString("repo", null) ?: return null
        val token = p.getString("token", null) ?: return null
        return Conn(repo, token, p.getString("api", null) ?: DEFAULT_API)
    }

    /**
     * Takes what the page's evaluateJavascript gave for {ok, v: localStorage.getItem('l2m-app')} (as JSON). Only an
     * answer read from the page itself counts: ok false (an error page, no storage) changes nothing.
     */
    fun syncFromPage(ctx: Context, jsResult: String?) {
        try {
            if (jsResult.isNullOrBlank() || jsResult == "null") return
            val r = JSONTokener(jsResult).nextValue() as? JSONObject ?: return
            if (!r.optBoolean("ok")) return
            val raw = if (r.isNull("v")) null else r.optString("v")
            val o = raw?.let { runCatching { JSONObject(it) }.getOrNull() }
            val repo = o?.optString("repo")?.trim().orEmpty()
            val token = if (o == null || o.isNull("token")) "" else o.optString("token").trim()
            val api = if (o == null || o.isNull("api")) "" else o.optString("api").trim()
            val p = prefs(ctx)
            if (repo.matches(REPO) && token.isNotEmpty()) {
                if (p.getString("repo", null) != repo || p.getString("token", null) != token || p.getString("api", null) != api.ifEmpty { null }) {
                    p.edit {
                        putString("repo", repo)
                        putString("token", token)
                        if (api.startsWith("https://")) putString("api", api) else remove("api")
                    }
                }
            } else if (p.contains("token")) {
                // the page has no connection (or "Forget the token" was used): forget it here too
                p.edit { remove("token") }
            }
        } catch (e: Exception) {
            Log.w(TAG, "could not read the page's connection", e)
        }
    }
}
