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
 * The morning's notifications: one per pick on the "Daily picks" channel and one per paper by a really famous author
 * on "Famous names" (high importance), all in one group under "N picks for you"; tapping a paper's opens Explore at
 * that paper, its abstract open, and the group's (or any other) opens Explore at the top, where the picks' deck is.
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

    /** Tapping opens Explore at this paper, its abstract open (each its own request code: its own extra). */
    private fun openPaper(ctx: Context, id: String, requestCode: Int): PendingIntent {
        val i = Intent(ctx, MainActivity::class.java)
            .putExtra(MainActivity.EXTRA_EXPLORE, true)
            .putExtra(MainActivity.EXTRA_PAPER, id)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        return PendingIntent.getActivity(ctx, requestCode, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    /** Whether the "Famous names" channel is on (off: its papers get a pick's notification when they are picks). */
    private fun famousOn(ctx: Context): Boolean =
        NotificationManagerCompat.from(ctx).getNotificationChannelCompat(CHANNEL_FAMOUS)?.importance
            .let { it == null || it != NotificationManagerCompat.IMPORTANCE_NONE }

    /** The day's notifications: its picks (those undecided), its alerts, and the group's summary. */
    fun morning(ctx: Context, dp: DayPicks) {
        val famous = famousOn(ctx)                       // (off: Android would drop the alerts; not counted)
        var shown = if (famous) alerts(ctx, dp.alerts) else 0
        shown += picks(ctx, dp, famous, sound = shown == 0)
        if (shown >= 2) summary(ctx, dp, famous)
    }

    /** One notification per pick (see [DayPicks.ownNotifications]), the first with the channel's sound; how many. */
    private fun picks(ctx: Context, dp: DayPicks, famous: Boolean, sound: Boolean): Int {
        val own = dp.ownNotifications(famous)
        own.forEachIndexed { i, p ->
            post(ctx, p.notificationId, NotificationCompat.Builder(ctx, CHANNEL)
                .setContentTitle(p.title)
                .setContentText(p.line)
                .setStyle(NotificationCompat.BigTextStyle().setBigContentTitle(p.title).bigText(p.details))
                .setSilent(!(sound && i == 0))
                .setOnlyAlertOnce(true)
                .setGroup(GROUP), openPaper(ctx, p.id, p.notificationId))
        }
        return own.size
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
                .setGroup(GROUP), openPaper(ctx, a.id, a.notificationId))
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
    private fun summary(ctx: Context, dp: DayPicks, famous: Boolean) {
        val lines = ArrayList<String>()
        if (dp.count > 0) lines.add(dp.heading + if (dp.count > Pick.MAX_A_DAY) " (the deck has them all)" else "")
        if (famous) {
            dp.alerts.take(Alert.MAX_A_DAY).forEach { lines.add(it.heading) }
            Alert.moreHeading(dp.alerts)?.let { lines.add(it) }
        }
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

    private fun post(ctx: Context, id: Int, b: NotificationCompat.Builder, open: PendingIntent? = null) {
        if (!allowed(ctx)) return
        b.setSmallIcon(R.drawable.ic_stat_epsilon)
            .setContentIntent(open ?: openExplore(ctx))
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
