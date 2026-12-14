package io.github.erezu1.epsilon

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * The morning's notifications: "N picks for you" on the "Daily picks" channel, one per paper by a really famous
 * author on "Famous names" (high importance), all in one group, tapping each opening Explore.
 */
object Notify {
    const val CHANNEL = "daily-picks"
    const val CHANNEL_FAMOUS = "famous-names"
    private const val GROUP = "io.github.erezu1.epsilon.MORNING"
    private const val ID = 1
    private const val ID_SUMMARY = 3
    private const val ID_MORE = 4
    private const val ID_NOTE = 5
    const val MAX_LINES = 5

    fun createChannel(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        val ch = NotificationChannel(CHANNEL, ctx.getString(R.string.channel_picks), NotificationManager.IMPORTANCE_DEFAULT)
        ch.description = ctx.getString(R.string.channel_picks_desc)
        nm.createNotificationChannel(ch)
        val famous = NotificationChannel(CHANNEL_FAMOUS, ctx.getString(R.string.channel_famous), NotificationManager.IMPORTANCE_HIGH)
        famous.description = ctx.getString(R.string.channel_famous_desc)
        nm.createNotificationChannel(famous)
    }

    fun allowed(ctx: Context): Boolean =
        (Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) &&
            NotificationManagerCompat.from(ctx).areNotificationsEnabled()

    /** Tapping opens the app on Explore, where the picks' deck is. */
    private fun openExplore(ctx: Context): PendingIntent {
        val i = Intent(ctx, MainActivity::class.java)
            .putExtra(MainActivity.EXTRA_EXPLORE, true)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return PendingIntent.getActivity(ctx, 0, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /** The day's notifications: its picks (when some are undecided), its alerts, and the group's summary. */
    fun morning(ctx: Context, dp: DayPicks) {
        var shown = 0
        if (dp.count > 0) { picks(ctx, dp); shown++ }
        shown += alerts(ctx, dp.alerts)
        if (shown >= 2) summary(ctx, dp)
    }

    private fun picks(ctx: Context, dp: DayPicks) {
        val style = NotificationCompat.InboxStyle().setBigContentTitle(dp.heading)
        dp.titles.take(MAX_LINES).forEach { style.addLine(it) }
        if (dp.count > MAX_LINES) style.setSummaryText("+${dp.count - MAX_LINES} more")
        post(ctx, ID, NotificationCompat.Builder(ctx, CHANNEL)
            .setContentTitle(dp.heading)
            .setContentText(dp.titles.firstOrNull().orEmpty())
            .setStyle(style)
            .setNumber(dp.count)
            .setGroup(GROUP))
    }

    /** One notification per alert (at most [Alert.MAX_A_DAY]), then one for the rest; how many were posted. */
    private fun alerts(ctx: Context, alerts: List<Alert>): Int {
        var n = 0
        for (a in alerts.take(Alert.MAX_A_DAY)) {
            post(ctx, a.notificationId, NotificationCompat.Builder(ctx, CHANNEL_FAMOUS)
                .setContentTitle(a.heading)
                .setContentText(a.title)
                .setStyle(NotificationCompat.BigTextStyle().setBigContentTitle(a.heading).bigText(a.title + "\n" + a.authorsLine))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setOnlyAlertOnce(true)
                .setGroup(GROUP))
            n++
        }
        val more = Alert.moreHeading(alerts)
        if (more != null) {
            val rest = alerts.drop(Alert.MAX_A_DAY)
            val style = NotificationCompat.InboxStyle().setBigContentTitle(more)
            rest.take(MAX_LINES).forEach { style.addLine(Picks.joinNames(it.names) + ": " + it.title) }
            post(ctx, ID_MORE, NotificationCompat.Builder(ctx, CHANNEL_FAMOUS)
                .setContentTitle(more)
                .setContentText(rest.joinToString(", ") { Picks.joinNames(it.names) })
                .setStyle(style)
                .setOnlyAlertOnce(true)
                .setGroup(GROUP))
            n++
        }
        return n
    }

    /** The group's summary (Android shows the group under it); silent, its children make the sound. */
    private fun summary(ctx: Context, dp: DayPicks) {
        val lines = ArrayList<String>()
        if (dp.count > 0) lines.add(dp.heading)
        dp.alerts.take(Alert.MAX_A_DAY).forEach { lines.add(it.heading) }
        Alert.moreHeading(dp.alerts)?.let { lines.add(it) }
        val style = NotificationCompat.InboxStyle()
        lines.forEach { style.addLine(it) }
        post(ctx, ID_SUMMARY, NotificationCompat.Builder(ctx, CHANNEL)
            .setContentTitle(lines.first())
            .setContentText(lines.drop(1).joinToString(" · "))
            .setStyle(style)
            .setGroup(GROUP)
            .setGroupSummary(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN))
    }

    /** A plain message (for "Check picks now": nothing new, or what went wrong). */
    fun message(ctx: Context, title: String, text: String) {
        post(ctx, ID, NotificationCompat.Builder(ctx, CHANNEL)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text)))
    }

    /** A message of its own, beside the picks (for "Check picks now": no new day yet, the jobs asked for). */
    fun note(ctx: Context, title: String, text: String) {
        post(ctx, ID_NOTE, NotificationCompat.Builder(ctx, CHANNEL)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text)))
    }

    private fun post(ctx: Context, id: Int, b: NotificationCompat.Builder) {
        if (!allowed(ctx)) return
        b.setSmallIcon(R.drawable.ic_stat_epsilon)
            .setContentIntent(openExplore(ctx))
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_RECOMMENDATION)
            .setShowWhen(true)
        try {
            NotificationManagerCompat.from(ctx).notify(id, b.build())
        } catch (e: SecurityException) {
            // the permission was withdrawn between the check and the post
        }
    }
}
