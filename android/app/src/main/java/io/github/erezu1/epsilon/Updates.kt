package io.github.erezu1.epsilon

import android.app.Activity
import android.app.AlertDialog
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.edit
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * New versions of the app, from the public releases of erezu1/epsilon (tag android-<versionCode>, title "Epsilon for
 * Android <versionName>", asset epsilon.apk; see [Releases]). Looked for by the morning run (at most once in 20 hours) and at launch
 * (when the last look is over 12 hours old); a failure is silent. An update found is told once per version by a
 * notification (again after 7 days if still not installed) and, at launch, once per version by a dialog.
 */
object Updates {
    const val CHANNEL = "app-updates"
    const val ID = 2
    const val WORKER_EVERY_MS = 20L * 3600_000
    const val LAUNCH_EVERY_MS = 12L * 3600_000
    private const val RENOTIFY_MS = 7L * 24 * 3600_000
    private const val PREFS = "updates"
    private const val TAG = "Epsilon"
    private const val API = "https://api.github.com/repos/erezu1/epsilon/releases?per_page=20"

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun createChannel(ctx: Context) {
        val ch = NotificationChannel(CHANNEL, ctx.getString(R.string.channel_updates), NotificationManager.IMPORTANCE_DEFAULT)
        ch.description = ctx.getString(R.string.channel_updates_desc)
        ctx.getSystemService(NotificationManager::class.java).createNotificationChannel(ch)
    }

    /** Asks GitHub when the last answer is older than [minAgeMs] (on a background thread); the update known, if any. */
    fun checkIfDue(ctx: Context, minAgeMs: Long): Releases.Release? {
        val p = prefs(ctx)
        val now = System.currentTimeMillis()
        val last = p.getLong("lastCheck", 0)
        if (now - last >= minAgeMs || now < last) {
            try {
                val r = fetch()
                p.edit {
                    putLong("lastCheck", now)
                    if (r == null) {
                        remove("code"); remove("name"); remove("url"); remove("size")
                    } else {
                        putInt("code", r.code); putString("name", r.name); putString("url", r.apkUrl); putLong("size", r.size)
                    }
                }
            } catch (e: Exception) {
                Log.i(TAG, "update check failed: $e")       // silent: tried again at the next occasion
            }
        }
        return available(ctx)
    }

    private fun fetch(): Releases.Release? {
        val c = URL(API).openConnection() as HttpURLConnection
        c.connectTimeout = 20_000
        c.readTimeout = 30_000
        c.useCaches = false
        c.setRequestProperty("Accept", "application/vnd.github+json")
        c.setRequestProperty("X-GitHub-Api-Version", "2022-11-28")
        c.setRequestProperty("User-Agent", "Epsilon-Android")
        try {
            if (c.responseCode != 200) throw IOException("GitHub answered ${c.responseCode}")
            return Releases.newest(c.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() })
        } finally {
            c.disconnect()
        }
    }

    /** The newest release known, when it is newer than this app. */
    fun available(ctx: Context): Releases.Release? {
        val p = prefs(ctx)
        val code = p.getInt("code", 0)
        if (code <= BuildConfig.VERSION_CODE) return null
        val url = p.getString("url", null) ?: return null
        val name = p.getString("name", null) ?: "build $code"
        return Releases.Release(code, name, url, url.substringAfterLast('/'), p.getLong("size", 0))
    }

    private fun openInstall(ctx: Context): PendingIntent =
        PendingIntent.getActivity(ctx, 1, Intent(ctx, UpdateActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    /** "Epsilon 1.2 is ready to install", once per version, and again after 7 days if still not installed. */
    fun notifyIfDue(ctx: Context, r: Releases.Release) {
        val p = prefs(ctx)
        val now = System.currentTimeMillis()
        if (p.getInt("notifiedCode", 0) == r.code && now - p.getLong("notifiedAt", 0) in 0 until RENOTIFY_MS) return
        if (!Notify.allowed(ctx)) return
        val n = NotificationCompat.Builder(ctx, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_epsilon)
            .setContentTitle(ctx.getString(R.string.update_ready, r.name))
            .setContentText(ctx.getString(R.string.update_tap))
            .setContentIntent(openInstall(ctx))
            .setAutoCancel(true)
            .build()
        try {
            NotificationManagerCompat.from(ctx).notify(ID, n)
            p.edit { putInt("notifiedCode", r.code); putLong("notifiedAt", now) }
        } catch (e: SecurityException) {
        }
    }

    /** At launch: a look when the last is over 12 hours old, then the dialog, once per version; old downloads go. */
    fun onLaunch(activity: Activity) {
        val ctx = activity.applicationContext
        Thread {
            val r = checkIfDue(ctx, LAUNCH_EVERY_MS)
            if (r == null) clearDownloads(ctx)
            activity.runOnUiThread {
                if (r == null || activity.isFinishing || activity.isDestroyed) return@runOnUiThread
                val p = prefs(ctx)
                if (p.getInt("dialogCode", 0) == r.code) return@runOnUiThread
                p.edit {
                    putInt("dialogCode", r.code)
                    putInt("notifiedCode", r.code); putLong("notifiedAt", System.currentTimeMillis())   // (no note as well)
                }
                AlertDialog.Builder(activity)
                    .setTitle(ctx.getString(R.string.update_dialog, r.name))
                    .setPositiveButton(R.string.update_install) { _, _ ->
                        activity.startActivity(Intent(activity, UpdateActivity::class.java))
                    }
                    .setNegativeButton(R.string.update_later, null)
                    .show()
            }
        }.start()
    }

    private fun downloads(ctx: Context) = File(ctx.cacheDir, "updates")

    fun clearDownloads(ctx: Context) {
        downloads(ctx).listFiles()?.forEach { it.delete() }
    }

    /**
     * The release's APK into the app's cache (older downloads deleted first). [progress] gets bytes so far and the
     * total (0 when unknown) and answers false to stop.
     */
    fun download(ctx: Context, r: Releases.Release, progress: (Long, Long) -> Boolean): File {
        val dir = downloads(ctx)
        dir.mkdirs()
        clearDownloads(ctx)
        val out = File(dir, "epsilon-${r.code}.apk")
        val part = File(dir, "epsilon-${r.code}.apk.part")
        val c = URL(r.apkUrl).openConnection() as HttpURLConnection
        c.connectTimeout = 20_000
        c.readTimeout = 60_000
        c.instanceFollowRedirects = true                 // (GitHub sends the asset from its storage host)
        c.setRequestProperty("User-Agent", "Epsilon-Android")
        c.setRequestProperty("Accept", "application/octet-stream")
        try {
            if (c.responseCode != 200) throw IOException("download: ${c.responseCode}")
            val total = c.contentLengthLong.takeIf { it > 0 } ?: r.size
            var done = 0L
            c.inputStream.use { input ->
                part.outputStream().use { output ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        output.write(buf, 0, n)
                        done += n
                        if (!progress(done, total)) throw IOException("cancelled")
                    }
                }
            }
            if (!part.renameTo(out)) throw IOException("could not keep the download")
            return out
        } catch (e: Exception) {
            part.delete()
            throw e
        } finally {
            c.disconnect()
        }
    }
}
