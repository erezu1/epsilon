package io.github.erezu1.epsilon

import android.Manifest
import android.app.Notification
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
 * The day's notifications: one per pick on the "Daily picks" channel and one per paper by a really famous author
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
    fun famousOn(ctx: Context): Boolean =
        NotificationManagerCompat.from(ctx).getNotificationChannelCompat(CHANNEL_FAMOUS)?.importance
            .let { it == null || it != NotificationManagerCompat.IMPORTANCE_NONE }

    /**
     * A check's notifications: its [news] of the day [dp], and the group's summary when two or more of the group are on
     * the screen then, earlier checks' too ([told]: all that has been told of the day, [news] included).
     */
    fun tell(ctx: Context, dp: DayPicks, news: News, told: Told) {
        if (news.isEmpty || !allowed(ctx)) return
        val posted = alerts(ctx, news) + picks(ctx, news.picks, sound = news.alerts.isEmpty() && news.more.isEmpty())
        // (those just posted may not be among the active ones yet: Android takes them in a moment later)
        if ((showing(ctx) + posted).size >= 2) summary(ctx, dp, told)
    }

    /** The ids of the group's notifications now showing, its summary left out. */
    private fun showing(ctx: Context): Set<Int> =
        ctx.getSystemService(NotificationManager::class.java).activeNotifications
            .filter { it.notification.group == GROUP && it.notification.flags and Notification.FLAG_GROUP_SUMMARY == 0 }
            .map { it.id }.toSet()

    /** One notification per pick, the first with the channel's sound; their ids. */
    private fun picks(ctx: Context, picks: List<Pick>, sound: Boolean): List<Int> {
        picks.forEachIndexed { i, p ->
            post(ctx, p.notificationId, NotificationCompat.Builder(ctx, CHANNEL)
                .setContentTitle(p.title)
                .setContentText(p.line)
                .setStyle(NotificationCompat.BigTextStyle().setBigContentTitle(p.title).bigText(p.details))
                .setSilent(!(sound && i == 0))
                .setOnlyAlertOnce(true)
                .setGroup(GROUP), openPaper(ctx, p.id, p.notificationId))
        }
        return picks.map { it.notificationId }
    }

    /** One notification per alert, then one for those past the day's cap; their ids. */
    private fun alerts(ctx: Context, news: News): List<Int> {
        for (a in news.alerts) {
            post(ctx, a.notificationId, NotificationCompat.Builder(ctx, CHANNEL_FAMOUS)
                .setContentTitle(a.heading)
                .setContentText(a.title)
                .setStyle(NotificationCompat.BigTextStyle().setBigContentTitle(a.heading).bigText(a.title + "\n" + a.authorsLine))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setOnlyAlertOnce(true)
                .setGroup(GROUP), openPaper(ctx, a.id, a.notificationId))
        }
        val ids = news.alerts.map { it.notificationId }
        if (news.more.isEmpty()) return ids
        val more = Alert.moreHeading(news.more.size)
        val style = NotificationCompat.InboxStyle().setBigContentTitle(more)
        news.more.take(MAX_LINES).forEach { style.addLine(Picks.joinNames(it.names) + ": " + it.title) }
        post(ctx, ID_MORE, NotificationCompat.Builder(ctx, CHANNEL_FAMOUS)
            .setContentTitle(more)
            .setContentText(news.more.joinToString(", ") { Picks.joinNames(it.names) })
            .setStyle(style)
            .setOnlyAlertOnce(true)
            .setGroup(GROUP))
        return ids + ID_MORE
    }

    /** The group's summary (Android shows the group under it), of all the day's picks; silent, its children make the sound. */
    private fun summary(ctx: Context, dp: DayPicks, told: Told) {
        val lines = ArrayList<String>()
        if (dp.count > 0) lines.add(dp.heading + if (dp.count > Pick.MAX_A_DAY) " (the deck has them all)" else "")
        dp.alerts.filter { it.id in told.alerts }.forEach { lines.add(it.heading) }
        val more = dp.alerts.count { it.id in told.more }
        if (more > 0) lines.add(Alert.moreHeading(more))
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

    /** The one plain note, beside the papers' ("Check picks now": no new day yet, or what went wrong); null takes it away. */
    fun note(ctx: Context, n: Note?) {
        if (n == null) return NotificationManagerCompat.from(ctx).cancel(ID)
        post(ctx, ID, NotificationCompat.Builder(ctx, CHANNEL)
            .setContentTitle(n.title)
            .setContentText(n.text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(n.text)))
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
