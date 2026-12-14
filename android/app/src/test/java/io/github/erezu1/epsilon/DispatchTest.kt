package io.github.erezu1.epsilon

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZonedDateTime

class DispatchTest {
    private val zone = ZoneId.of("Europe/Amsterdam")
    private fun at(s: String) = ZonedDateTime.of(LocalDateTime.parse(s), zone)
    private fun ms(s: String) = at(s).toInstant().toEpochMilli()

    @Test fun weekdaysOnce25Minutes() {
        // Monday 14 Dec 2026: never before, 10 minutes ago (no), 25 and 30 minutes ago (yes)
        assertTrue(Plan.dispatchDue(at("2026-12-14T08:30"), 0))
        assertFalse(Plan.dispatchDue(at("2026-12-14T09:00"), ms("2026-12-14T08:50")))
        assertTrue(Plan.dispatchDue(at("2026-12-14T09:00"), ms("2026-12-14T08:35")))
        assertTrue(Plan.dispatchDue(at("2026-12-14T09:00"), ms("2026-12-14T08:30")))
        // Friday yes; Saturday and Sunday never (local days)
        assertTrue(Plan.dispatchDue(at("2026-12-18T08:30"), 0))
        assertFalse(Plan.dispatchDue(at("2026-12-19T08:30"), 0))
        assertFalse(Plan.dispatchDue(at("2026-12-20T11:30"), ms("2026-12-18T08:30")))
        // a clock set back: the last time is "in the future", taken as long ago
        assertTrue(Plan.dispatchDue(at("2026-12-14T08:30"), ms("2026-12-14T10:00")))
    }
}
