package io.github.erezu1.epsilon

import java.time.Duration
import java.time.LocalTime
import java.time.ZonedDateTime

/**
 * When the morning check runs (no Android in here, for the unit tests): each day at 08:30; while picks.json has no
 * new day yet (GitHub's job runs late some mornings), again every 30 minutes until 12:00; then the next 08:30.
 */
object Plan {
    val MORNING: LocalTime = LocalTime.of(8, 30)
    val UNTIL: LocalTime = LocalTime.of(12, 0)
    val EVERY: Duration = Duration.ofMinutes(30)

    /** The next 08:30 after [now]: today's if it is earlier, else tomorrow's. */
    fun nextMorning(now: ZonedDateTime): ZonedDateTime {
        val today = now.toLocalDate().atTime(MORNING).atZone(now.zone)
        return if (now.isBefore(today)) today else now.toLocalDate().plusDays(1).atTime(MORNING).atZone(now.zone)
    }

    /** The run after one at [now] that found a new day ([foundNew]) or not. */
    fun nextRun(now: ZonedDateTime, foundNew: Boolean): ZonedDateTime {
        if (!foundNew && !now.toLocalTime().isBefore(MORNING)) {
            val again = now.plus(EVERY)
            val noon = now.toLocalDate().atTime(UNTIL).atZone(now.zone)
            if (!again.isAfter(noon)) return again
        }
        return nextMorning(now)
    }
}
