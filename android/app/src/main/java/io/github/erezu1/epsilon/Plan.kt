package io.github.erezu1.epsilon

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
