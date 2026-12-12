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

/** The "Daily picks" channel and its one notification. */
object Notify {
    const val CHANNEL = "daily-picks"
    private const val ID = 1
    const val MAX_LINES = 5

    fun createChannel(ctx: Context) {
        val ch = NotificationChannel(CHANNEL, ctx.getString(R.string.channel_picks), NotificationManager.IMPORTANCE_DEFAULT)
        ch.description = ctx.getString(R.string.channel_picks_desc)
        ctx.getSystemService(NotificationManager::class.java).createNotificationChannel(ch)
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

    fun picks(ctx: Context, dp: DayPicks) {
        val style = NotificationCompat.InboxStyle().setBigContentTitle(dp.heading)
        dp.titles.take(MAX_LINES).forEach { style.addLine(it) }
        if (dp.count > MAX_LINES) style.setSummaryText("+${dp.count - MAX_LINES} more")
        post(ctx, NotificationCompat.Builder(ctx, CHANNEL)
            .setContentTitle(dp.heading)
            .setContentText(dp.titles.firstOrNull().orEmpty())
            .setStyle(style)
            .setNumber(dp.count))
    }

    /** A plain message (for "Check picks now": nothing new, or what went wrong). */
    fun message(ctx: Context, title: String, text: String) {
        post(ctx, NotificationCompat.Builder(ctx, CHANNEL)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text)))
    }

    private fun post(ctx: Context, b: NotificationCompat.Builder) {
        if (!allowed(ctx)) return
        b.setSmallIcon(R.drawable.ic_stat_epsilon)
            .setContentIntent(openExplore(ctx))
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_RECOMMENDATION)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setShowWhen(true)
        try {
            NotificationManagerCompat.from(ctx).notify(ID, b.build())
        } catch (e: SecurityException) {
            // the permission was withdrawn between the check and the post
        }
    }
}
