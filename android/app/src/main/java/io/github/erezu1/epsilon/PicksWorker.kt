package io.github.erezu1.epsilon

import android.content.Context
import android.util.Log
import androidx.core.content.edit
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.IOException
import java.time.Duration
import java.time.LocalTime
import java.time.ZonedDateTime
import java.util.concurrent.TimeUnit

/**
 * The morning check: reads picks.json and swipes.json from the library repo, and when the newest day is newer than
 * the last one told about and the job is done with it (or this is the morning's last try), posts its picks without
 * a swipe. Then schedules the next run
 * (see [Plan]): itself again in 30 minutes while no new day has come (until 3 h 30 min after the morning time), else
 * the next morning. The morning run also looks for a new version of the app (see [Updates]).
 */
class PicksWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val ctx = applicationContext
        val manual = inputData.getBoolean(KEY_MANUAL, false)
        val morning = morningTime(ctx)
        if (!manual) Updates.checkIfDue(ctx, Updates.WORKER_EVERY_MS)?.let { Updates.notifyIfDue(ctx, it) }   // (silent; once in 20 h)
        val conn = Library.load(ctx)
        if (conn == null) {
            if (manual) Notify.message(ctx, "No library yet", "Open Epsilon and connect your library in Settings; the picks come from it.")
            else schedule(ctx, Plan.nextMorning(ZonedDateTime.now(), morning))
            return@withContext Result.success()
        }
        val picks: GitHub.Reply
        val swipes: GitHub.Reply
        try {
            picks = GitHub.raw(conn, "picks.json")
            swipes = if (picks.code == 200) GitHub.raw(conn, "swipes.json") else GitHub.Reply(404, null)
        } catch (e: IOException) {
            Log.w(TAG, "picks: network", e)
            return@withContext again(ctx, manual, "Could not reach GitHub (${e.javaClass.simpleName}).")
        }
        when {
            picks.code == 200 && (swipes.code == 200 || swipes.code == 404) -> {}
            picks.code == 404 -> return@withContext done(ctx, manual, "No picks yet", "The library has no picks.json yet.")
            // (a 403 is read as the token's: GitHub's rate limit is far off at a few calls a day)
            picks.code == 401 || picks.code == 403 ->
                return@withContext done(ctx, manual, "GitHub did not accept the token",
                    "Connect the library again in Epsilon's Settings (error ${picks.code}).")
            else -> return@withContext again(ctx, manual, "GitHub answered ${if (picks.code != 200) picks.code else swipes.code}.")
        }
        val day = try {
            Picks.newest(picks.body.orEmpty(), if (swipes.code == 200) swipes.body else null)
        } catch (e: Exception) {
            Log.w(TAG, "picks: unreadable", e)
            return@withContext done(ctx, manual, "Picks unreadable", "picks.json could not be read: ${e.message}")
        }
        val state = ctx.getSharedPreferences(STATE, Context.MODE_PRIVATE)
        val last = state.getString(KEY_LAST_DAY, "").orEmpty()
        // a new day is told once the job is done with it (INSPIRE has most of its papers), or at the morning's last
        // try as it is; until then it counts as not come yet (the picks found by then may grow)
        val isNew = day != null && day.day > last &&
            (day.complete || manual || Plan.lastTry(ZonedDateTime.now(), morning))
        // no new day yet: GitHub's own schedule is late by hours some days, so the jobs are started from here
        // (a scheduled run: Monday to Friday, at most once in 25 minutes, failures only logged; "Check picks now": always)
        var asked: String? = null
        // (also while the new day is unfinished: each picks run adds what INSPIRE has brought since)
        val finished = isNew && day?.complete == true
        if (!finished && (manual || Plan.dispatchDue(ZonedDateTime.now(), state.getLong(KEY_DISPATCHED, 0)))) {
            state.edit { putLong(KEY_DISPATCHED, System.currentTimeMillis()) }
            asked = startJobs(conn)
        }
        if (day != null && (isNew || manual)) {
            if (day.count == 0 && manual) Notify.message(ctx, "No picks left to decide",
                "All of ${day.day}'s picks have a swipe." + (asked?.let { " $it" } ?: ""))
            Notify.morning(ctx, day)                     // the picks (if any undecided) and the famous names' papers
            if (manual && !isNew && day.count > 0 && asked != null) Notify.note(ctx, "No new picks yet", "The newest are ${day.day}'s. $asked")
            if (isNew && (day.complete || !manual)) state.edit { putString(KEY_LAST_DAY, day.day) }   // ("Check picks now" on an unfinished day: the morning still tells it)
        } else if (manual) {
            Notify.message(ctx, "No picks yet", "picks.json has no days yet." + (asked?.let { " $it" } ?: ""))
        }
        Log.i(TAG, "picks: newest ${day?.day} (complete ${day?.complete}), ${day?.count} undecided, ${day?.alerts?.size} alerts, last told $last, new $isNew, manual $manual")
        if (!manual) schedule(ctx, Plan.nextRun(ZonedDateTime.now(), isNew, morning))
        Result.success()
    }

    /**
     * Starts the library's picks and feed workflows; the sentence "Check picks now" adds to its message. A failure is
     * only logged (a scheduled run never tells of it).
     */
    private fun startJobs(conn: Library.Conn): String {
        var picksWhy: String? = null
        for (w in listOf("picks.yml", "feed.yml")) {
            val code = try { GitHub.dispatch(conn, w) } catch (e: IOException) { Log.w(TAG, "dispatch $w", e); -1 }
            if (code == 204) Log.i(TAG, "dispatch $w: started")
            else {
                Log.w(TAG, "dispatch $w: $code")
                if (w == "picks.yml") picksWhy = if (code < 0) "no answer" else "error $code"
            }
        }
        return if (picksWhy == null) ASKED else "Could not ask GitHub to make the newest picks ($picksWhy)."
    }

    /** A failure worth trying again soon (no answer, GitHub's 5xx): WorkManager's backoff, a few times. */
    private fun again(ctx: Context, manual: Boolean, why: String): Result {
        if (manual) {
            Notify.message(ctx, "Could not check the picks", why)
            return Result.success()
        }
        if (runAttemptCount < MAX_ATTEMPTS) return Result.retry()
        schedule(ctx, Plan.nextMorning(ZonedDateTime.now(), morningTime(ctx)))
        return Result.success()
    }

    /** Nothing to do until tomorrow (no picks.json, the token refused). */
    private fun done(ctx: Context, manual: Boolean, title: String, text: String): Result {
        if (manual) Notify.message(ctx, title, text)
        else schedule(ctx, Plan.nextMorning(ZonedDateTime.now(), morningTime(ctx)))
        return Result.success()
    }

    companion object {
        private const val TAG = "Epsilon"
        const val DAILY = "picks-daily"
        const val NOW = "picks-now"
        const val KEY_MANUAL = "manual"
        const val STATE = "state"
        const val KEY_LAST_DAY = "lastDay"
        private const val KEY_MORNING = "morningMinutes"
        private const val KEY_DISPATCHED = "dispatchedAt"
        private const val ASKED = "Asked GitHub to make the newest picks: the first come as soon as arXiv's list is " +
            "read, the rest as INSPIRE gets the day's papers (usually 8–9:30 in Amsterdam)."
        private const val MAX_ATTEMPTS = 6

        private fun request(delay: Duration, manual: Boolean) = OneTimeWorkRequestBuilder<PicksWorker>()
            .setInitialDelay(if (delay.isNegative) Duration.ZERO else delay)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.LINEAR, 15, TimeUnit.MINUTES)
            .setInputData(workDataOf(KEY_MANUAL to manual))
            .addTag("picks")
            .build()

        /** The next run, after the one now running (appended to its chain: the running one is not cancelled). */
        fun schedule(ctx: Context, at: ZonedDateTime) {
            WorkManager.getInstance(ctx).enqueueUniqueWork(
                DAILY, ExistingWorkPolicy.APPEND_OR_REPLACE, request(Duration.between(ZonedDateTime.now(), at), false))
        }

        /** The morning time chosen ("Morning time" shortcut), 08:30 until then. */
        fun morningTime(ctx: Context): LocalTime {
            val m = ctx.getSharedPreferences(STATE, Context.MODE_PRIVATE).getInt(KEY_MORNING, -1)
            return if (m in 0 until 24 * 60) LocalTime.of(m / 60, m % 60) else Plan.DEFAULT_MORNING
        }

        /** A new morning time: kept, and the daily run moved to its next occurrence (the waiting one replaced). */
        fun setMorningTime(ctx: Context, t: LocalTime) {
            ctx.getSharedPreferences(STATE, Context.MODE_PRIVATE).edit { putInt(KEY_MORNING, t.hour * 60 + t.minute) }
            val now = ZonedDateTime.now()
            WorkManager.getInstance(ctx).enqueueUniqueWork(
                DAILY, ExistingWorkPolicy.REPLACE, request(Duration.between(now, Plan.nextMorning(now, t)), false))
        }

        /** At launch, after an update or a reboot: the next morning, unless a run is already waiting. */
        fun ensureScheduled(ctx: Context) {
            val now = ZonedDateTime.now()
            WorkManager.getInstance(ctx).enqueueUniqueWork(
                DAILY, ExistingWorkPolicy.KEEP, request(Duration.between(now, Plan.nextMorning(now, morningTime(ctx))), false))
        }

        /** "Check picks now": one run at once, telling what it found even when nothing is new. */
        fun checkNow(ctx: Context) {
            WorkManager.getInstance(ctx).enqueueUniqueWork(NOW, ExistingWorkPolicy.REPLACE, request(Duration.ZERO, true))
        }
    }
}
