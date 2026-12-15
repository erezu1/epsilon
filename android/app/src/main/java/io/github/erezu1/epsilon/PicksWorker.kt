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
 * The check of the day's picks: reads picks.json and swipes.json from the library repo and, from the morning time on,
 * tells at once what the newest day holds that has not been told yet (its picks without a swipe, its famous names'
 * papers). While the day arXiv last announced is missing or incomplete it starts the library's job for it and runs again
 * in 30 minutes, until 22:00; else the next morning (see [Plan]). It also looks for a new version of the app (see
 * [Updates]). "Check picks now" shows all the newest day's picks, told or not, and changes nothing of this.
 */
class PicksWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {

    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val ctx = applicationContext
        val manual = inputData.getBoolean(KEY_MANUAL, false)
        if (!manual) Updates.checkIfDue(ctx, Updates.WORKER_EVERY_MS)?.let { Updates.notifyIfDue(ctx, it) }   // (silent; once in 20 h)
        val conn = Library.load(ctx)
        if (conn == null) {
            return@withContext done(ctx, manual, "No library yet", "Open Epsilon and connect your library in Settings; the picks come from it.")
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
            // (a 403 is read as the token's: GitHub's rate limit is far off at a few calls an hour)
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
        if (manual) showAll(ctx, conn, day) else tellNew(ctx, conn, day)
        Result.success()
    }

    /** A scheduled check: what [Plan.check] says, done; then the next run. */
    private fun tellNew(ctx: Context, conn: Library.Conn, day: DayPicks?) {
        val now = ZonedDateTime.now()
        val state = ctx.getSharedPreferences(STATE, Context.MODE_PRIVATE)
        val c = Plan.check(now, morningTime(ctx), day, state.getString(KEY_LAST_DAY, "").orEmpty(),
            state.getStringSet(KEY_TOLD, null), state.getLong(KEY_DISPATCHED, 0), Notify.famousOn(ctx))
        if (day != null && c.told != null) {
            if (!c.news.isEmpty) {
                Notify.tell(ctx, day, c.news, c.told)
                Notify.note(ctx, null)                   // (an earlier "More picks may come": they have)
            }
            state.edit { putString(KEY_LAST_DAY, day.day); putStringSet(KEY_TOLD, c.told.kept()) }
        }
        if (c.job != null) startJob(ctx, conn, c.job, now)
        Log.i(TAG, "picks: newest ${day?.day} (complete ${day?.complete}), expected ${Plan.expectedDay(now)}, told " +
            "${c.news.picks.size} picks and ${c.news.alerts.size + c.news.more.size} alerts, job ${c.job}, next ${c.next}")
        schedule(ctx, c.next)
    }

    /**
     * "Check picks now": all the newest day's picks without a swipe and its alerts, told before or not (and what is told
     * stays as it was: the scheduled checks go on as if this one had not been), the job for what is missing, and a note
     * on it.
     */
    private fun showAll(ctx: Context, conn: Library.Conn, day: DayPicks?) {
        val now = ZonedDateTime.now()
        val expected = Plan.expectedDay(now)
        val asked = Plan.job(day, expected)?.let { startJob(ctx, conn, it, now) }
        if (day != null) {
            val all = day.news(Told(), Notify.famousOn(ctx))
            Notify.tell(ctx, day, all, Told() + all)
        }
        Notify.note(ctx, Picks.checkedNote(day, expected, asked))
        Log.i(TAG, "picks, asked for: newest ${day?.day} (complete ${day?.complete}), expected $expected, " +
            "${day?.count} undecided, ${day?.alerts?.size} alerts")
    }

    /**
     * Starts one of the library's workflows; the sentence "Check picks now" adds to its note. A failure is only logged (a
     * scheduled check never tells of it), and the next check may try again: only a start counts for [Plan.jobDue].
     */
    private fun startJob(ctx: Context, conn: Library.Conn, workflow: String, now: ZonedDateTime): String {
        val code = try { GitHub.dispatch(conn, workflow) } catch (e: IOException) { Log.w(TAG, "dispatch $workflow", e); -1 }
        if (code != 204) {
            Log.w(TAG, "dispatch $workflow: $code")
            return "Could not ask GitHub to make the newest picks (${if (code < 0) "no answer" else "error $code"})."
        }
        Log.i(TAG, "dispatch $workflow: started")
        ctx.getSharedPreferences(STATE, Context.MODE_PRIVATE).edit { putLong(KEY_DISPATCHED, now.toInstant().toEpochMilli()) }
        return ASKED
    }

    /**
     * A failure worth trying again soon (no answer, GitHub's 5xx): WorkManager's backoff, twice; then the next run as
     * while a day is unfinished.
     */
    private fun again(ctx: Context, manual: Boolean, why: String): Result {
        if (manual) {
            Notify.note(ctx, Note("Could not check the picks", why))
            return Result.success()
        }
        if (runAttemptCount < MAX_RETRIES) return Result.retry()
        schedule(ctx, Plan.nextRun(ZonedDateTime.now(), finished = false, morningTime(ctx)))
        return Result.success()
    }

    /** Nothing to do until tomorrow (no library, no picks.json, the token refused). */
    private fun done(ctx: Context, manual: Boolean, title: String, text: String): Result {
        if (manual) Notify.note(ctx, Note(title, text))
        else schedule(ctx, Plan.nextMorning(ZonedDateTime.now(), morningTime(ctx)))
        return Result.success()
    }

    companion object {
        private const val TAG = "Epsilon"
        const val DAILY = "picks-daily"
        const val NOW = "picks-now"
        const val KEY_MANUAL = "manual"
        const val STATE = "state"
        private const val KEY_LAST_DAY = "lastDay"
        private const val KEY_TOLD = "told"                  // (of lastDay: see Told.kept)
        private const val KEY_MORNING = "morningMinutes"
        private const val KEY_DISPATCHED = "dispatchedAt"
        private const val ASKED = "Asked GitHub to make the newest picks: the first come as soon as arXiv's list is " +
            "read, the rest as INSPIRE gets the day's papers (usually 8–9:30 in Amsterdam)."
        private const val MAX_RETRIES = 2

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

        /**
         * A new morning time: kept, and the waiting run moved to it; when today's has passed, one in 30 minutes goes on
         * with the day (it may be unfinished).
         */
        fun setMorningTime(ctx: Context, t: LocalTime) {
            ctx.getSharedPreferences(STATE, Context.MODE_PRIVATE).edit { putInt(KEY_MORNING, t.hour * 60 + t.minute) }
            val now = ZonedDateTime.now()
            WorkManager.getInstance(ctx).enqueueUniqueWork(
                DAILY, ExistingWorkPolicy.REPLACE, request(Duration.between(now, Plan.nextRun(now, finished = false, t)), false))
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
