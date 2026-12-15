package io.github.erezu1.epsilon

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime

/** A day the job is not done with (picks.json "complete": false) is told at the morning's last try, or once done. */
class UnfinishedDayTest {

    private val ams = ZoneId.of("Europe/Amsterdam")
    private fun at(h: Int, m: Int) = ZonedDateTime.of(2026, 12, 16, h, m, 0, 0, ams)

    @Test fun completeIsRead() {
        val j = """{"days": [{"day": "2026-12-16", "complete": false, "picks": ["a.1"]}, {"day": "2026-12-15", "complete": true, "picks": []}]}"""
        val days = Picks.days(j, null)
        assertFalse(days[0].complete)
        assertTrue(days[1].complete)
        assertFalse(Picks.newest("""{"days": [{"day": "2026-12-16", "picks": []}]}""", null)!!.complete)   // (absent: not done)
    }

    @Test fun theMorningsLastTry() {
        // 08:30, every 30 minutes until 12:00: the 11:30 run is the last (12:00 is the window's end, 12:00 + 30 is past it)
        assertFalse(Plan.lastTry(at(8, 30)))
        assertFalse(Plan.lastTry(at(11, 0)))
        assertTrue(Plan.lastTry(at(11, 31)))
        assertTrue(Plan.lastTry(at(12, 0)))
        assertTrue(Plan.lastTry(at(18, 0)))                       // (a run late in the day: told, not kept back)
        assertFalse(Plan.lastTry(at(7, 0)))                       // (before the morning: its own run comes)
        assertTrue(Plan.lastTry(at(6, 45), LocalTime.of(3, 0)))   // (a 03:00 morning: its window ended at 06:30)
        assertEquals(LocalTime.of(12, 0), Plan.windowEnd(Plan.DEFAULT_MORNING))
    }
}
