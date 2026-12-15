package io.github.erezu1.epsilon

import java.time.DayOfWeek
import java.time.Duration
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime

/**
 * When the picks are checked and what a check does (no Android in here, for the unit tests): each day at the morning
 * time (08:30 unless chosen otherwise), then again every 30 minutes while the picks of arXiv's last announcement are
 * not all in (picks are added as INSPIRE brings the day's papers), until 22:00; once they are, the next morning.
 */
object Plan {
    val DEFAULT_MORNING: LocalTime = LocalTime.of(8, 30)
    val WINDOW: Duration = Duration.ofMinutes(210)
    val EVERY: Duration = Duration.ofMinutes(30)

    /** No check after this while a day is unfinished (unless the morning's window ends later). */
    val DAY_END: LocalTime = LocalTime.of(22, 0)

    /** The end of the morning's window: 3 h 30 min after the morning time, or 23:59 when that would pass midnight. */
    fun windowEnd(morning: LocalTime): LocalTime {
        val end = morning.toSecondOfDay() / 60 + WINDOW.toMinutes()
        return if (end >= 24 * 60) LocalTime.of(23, 59) else LocalTime.of((end / 60).toInt(), (end % 60).toInt())
    }

    /** The next morning time after [now]: today's if it is later, else tomorrow's. */
    fun nextMorning(now: ZonedDateTime, morning: LocalTime = DEFAULT_MORNING): ZonedDateTime {
        val today = now.toLocalDate().atTime(morning).atZone(now.zone)
        return if (now.isBefore(today)) today else now.toLocalDate().plusDays(1).atTime(morning).atZone(now.zone)
    }

    /**
     * The run after one at [now]: 30 minutes later while the day is not [finished] (from the morning time until 22:00, or
     * the window's end if later), else the next morning.
     */
    fun nextRun(now: ZonedDateTime, finished: Boolean, morning: LocalTime = DEFAULT_MORNING): ZonedDateTime {
        if (!finished && !now.toLocalTime().isBefore(morning)) {
            val again = now.plus(EVERY)
            val end = now.toLocalDate().atTime(maxOf(DAY_END, windowEnd(morning))).atZone(now.zone)
            if (!again.isAfter(end)) return again
        }
        return nextMorning(now, morning)
    }

    // ------------------------------------------------------------------ the day to expect

    private val ARXIV: ZoneId = ZoneId.of("America/New_York")

    /** arXiv announces at 20:00 US Eastern, Sunday to Thursday; half an hour for its pages to follow. */
    private val ANNOUNCED: LocalTime = LocalTime.of(20, 30)

    /**
     * The day arXiv's last announcement at or before [now] lists: the next calendar day there (as epsilon_library.py's
     * last_announcement). From Friday's (on Thursday evening) to Monday's (on Sunday evening) it stays Friday.
     */
    fun expectedDay(now: ZonedDateTime): LocalDate {
        val there = now.withZoneSameInstant(ARXIV)
        var d = there.toLocalDate()
        if (there.toLocalTime().isBefore(ANNOUNCED)) d = d.minusDays(1)
        while (d.dayOfWeek == DayOfWeek.FRIDAY || d.dayOfWeek == DayOfWeek.SATURDAY) d = d.minusDays(1)
        return d.plusDays(1)
    }

    // ------------------------------------------------------------------ the library's jobs

    /** The workflow that reads arXiv's list (the picks' run follows it by itself), and the picks' own. */
    const val FEED = "feed.yml"
    const val PICKS = "picks.yml"

    /**
     * The one workflow to start for picks.json's newest day (GitHub's own schedule runs late by hours, or not at all):
     * the feed's when the [expected] day is missing, the picks' when it is there but incomplete, none when it is done.
     */
    fun job(day: DayPicks?, expected: LocalDate): String? = when {
        day == null || day.day < expected.toString() -> FEED
        !day.complete -> PICKS
        else -> null
    }

    /**
     * Whether a scheduled check starts [job] itself: at most once in 25 minutes until the morning's window ends; after
     * it, once in 2 hours when the day is missing (a holiday, most likely), in 55 minutes when it is incomplete
     * ([lastAtMs]: the last time, 0 for never; a clock set back counts as long ago).
     */
    fun jobDue(job: String, now: ZonedDateTime, lastAtMs: Long, morning: LocalTime = DEFAULT_MORNING): Boolean {
        val every = when {
            !now.toLocalTime().isAfter(windowEnd(morning)) -> Duration.ofMinutes(25)
            job == FEED -> Duration.ofHours(2)
            else -> Duration.ofMinutes(55)
        }
        val ms = now.toInstant().toEpochMilli()
        return lastAtMs <= 0 || ms < lastAtMs || ms - lastAtMs >= every.toMillis()
    }

    // ------------------------------------------------------------------ one scheduled check

    /** What a scheduled check does: its notifications, what is told of the day then (null: nothing to keep), the job to start, the next run. */
    class Check(val news: News, val told: Told?, val job: String?, val next: ZonedDateTime)

    /**
     * A scheduled check at [now] that read picks.json's newest [day]: from the morning time on, it tells at once what the
     * day holds that has not been told ([lastDay] and [kept]: see [Told.of]), complete or not. The day is finished once it
     * is the expected one (or later) and complete: what it holds has just been told then.
     */
    fun check(
        now: ZonedDateTime, morning: LocalTime, day: DayPicks?, lastDay: String, kept: Set<String>?, lastAtMs: Long,
        alertsShown: Boolean
    ): Check {
        var news = News()
        var told: Told? = null
        if (day != null && day.day >= lastDay && !now.toLocalTime().isBefore(morning)) {
            val before = Told.of(day, lastDay, kept)
            news = day.news(before, alertsShown)
            told = before + news
        }
        val job = job(day, expectedDay(now))
        return Check(news, told, job?.takeIf { jobDue(it, now, lastAtMs, morning) }, nextRun(now, finished = job == null, morning))
    }
}
