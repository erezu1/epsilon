package io.github.erezu1.epsilon

import java.time.DayOfWeek
import java.time.Duration
import java.time.LocalTime
import java.time.ZonedDateTime

/**
 * When the morning check runs (no Android in here, for the unit tests): each day at the morning time (08:30 unless
 * chosen otherwise); while picks.json has no new day yet (GitHub's job runs late some mornings), again every 30
 * minutes until 3 h 30 min after it (08:30 -> 12:00; never past midnight); then the next morning.
 */
object Plan {
    val DEFAULT_MORNING: LocalTime = LocalTime.of(8, 30)
    val WINDOW: Duration = Duration.ofMinutes(210)
    val EVERY: Duration = Duration.ofMinutes(30)

    /** The last retry time for a morning time: 3 h 30 min after it, or 23:59 when that would pass midnight. */
    fun windowEnd(morning: LocalTime): LocalTime {
        val end = morning.toSecondOfDay() / 60 + WINDOW.toMinutes()
        return if (end >= 24 * 60) LocalTime.of(23, 59) else LocalTime.of((end / 60).toInt(), (end % 60).toInt())
    }

    /** The next morning time after [now]: today's if it is later, else tomorrow's. */
    fun nextMorning(now: ZonedDateTime, morning: LocalTime = DEFAULT_MORNING): ZonedDateTime {
        val today = now.toLocalDate().atTime(morning).atZone(now.zone)
        return if (now.isBefore(today)) today else now.toLocalDate().plusDays(1).atTime(morning).atZone(now.zone)
    }

    /** Not more often than this does a scheduled run start the library's jobs. */
    val DISPATCH_EVERY: Duration = Duration.ofMinutes(25)

    /**
     * Whether a scheduled run that found no new day starts the library's picks and feed jobs itself (GitHub's own
     * schedule runs late by hours, or not at all): on a local Monday to Friday, and at most once in 25 minutes
     * ([lastAtMs]: the last time, 0 for never; a clock set back counts as long ago).
     */
    fun dispatchDue(now: ZonedDateTime, lastAtMs: Long): Boolean {
        if (now.dayOfWeek == DayOfWeek.SATURDAY || now.dayOfWeek == DayOfWeek.SUNDAY) return false
        val ms = now.toInstant().toEpochMilli()
        return lastAtMs <= 0 || ms < lastAtMs || ms - lastAtMs >= DISPATCH_EVERY.toMillis()
    }

    /**
     * Whether a run at [now] is the morning's last (the next would be past the window, or the morning is over): a new
     * day the job is not done with yet (INSPIRE still coming) is told then, as it is, rather than not at all.
     */
    fun lastTry(now: ZonedDateTime, morning: LocalTime = DEFAULT_MORNING): Boolean {
        if (now.toLocalTime().isBefore(morning)) return false
        val end = now.toLocalDate().atTime(windowEnd(morning)).atZone(now.zone)
        return now.plus(EVERY).isAfter(end)
    }

    /** The run after one at [now] that found a new day ([foundNew]) or not. */
    fun nextRun(now: ZonedDateTime, foundNew: Boolean, morning: LocalTime = DEFAULT_MORNING): ZonedDateTime {
        if (!foundNew && !now.toLocalTime().isBefore(morning)) {
            val again = now.plus(EVERY)
            val end = now.toLocalDate().atTime(windowEnd(morning)).atZone(now.zone)
            if (!again.isAfter(end)) return again
        }
        return nextMorning(now, morning)
    }
}
