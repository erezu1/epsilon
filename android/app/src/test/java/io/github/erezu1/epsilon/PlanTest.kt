package io.github.erezu1.epsilon

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Duration
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime

/** When the checks run, the day they expect, and the job they start. */
class PlanTest {
    private val ams = ZoneId.of("Europe/Amsterdam")
    private val ny = ZoneId.of("America/New_York")
    private val la = ZoneId.of("America/Los_Angeles")
    private val tokyo = ZoneId.of("Asia/Tokyo")
    private fun at(s: String, zone: ZoneId = ams) = ZonedDateTime.of(LocalDateTime.parse(s), zone)
    private fun ms(s: String) = at(s).toInstant().toEpochMilli()
    private fun expected(s: String, zone: ZoneId) = Plan.expectedDay(at(s, zone)).toString()
    private val m830 = Plan.DEFAULT_MORNING

    // ---------------------------------------------------------------- the expected day

    @Test fun justBeforeAndAfterTheAnnouncement() {
        // Monday 14 Dec 2026, 20:30 in New York: Tuesday's list
        assertEquals("2026-12-14", expected("2026-12-14T20:29:59", ny))
        assertEquals("2026-12-15", expected("2026-12-14T20:30", ny))
        assertEquals("2026-12-15", expected("2026-12-15T20:29", ny))
        assertEquals("2026-12-16", expected("2026-12-15T20:31", ny))
        // the same moments in Amsterdam (02:30), Los Angeles (17:30) and Tokyo (10:30)
        assertEquals("2026-12-14", expected("2026-12-15T02:29", ams))
        assertEquals("2026-12-15", expected("2026-12-15T02:30", ams))
        assertEquals("2026-12-14", expected("2026-12-14T17:29", la))
        assertEquals("2026-12-15", expected("2026-12-14T17:30", la))
        assertEquals("2026-12-14", expected("2026-12-15T10:29", tokyo))
        assertEquals("2026-12-15", expected("2026-12-15T10:30", tokyo))
        // a morning check: the day's own in Amsterdam and New York, the day before's in Tokyo
        assertEquals("2026-12-15", expected("2026-12-15T08:30", ams))
        assertEquals("2026-12-15", expected("2026-12-15T08:30", ny))
        assertEquals("2026-12-14", expected("2026-12-15T08:30", tokyo))
    }

    @Test fun fridaysDayLastsTheWeekend() {
        assertEquals("2026-12-17", expected("2026-12-17T20:00", ny))          // Thursday evening, before
        assertEquals("2026-12-18", expected("2026-12-17T20:30", ny))          // Friday's
        assertEquals("2026-12-18", expected("2026-12-18T20:45", ny))          // (nothing is announced on Fridays)
        assertEquals("2026-12-18", expected("2026-12-19T21:00", ny))          // (nor on Saturdays)
        assertEquals("2026-12-18", expected("2026-12-20T20:29", ny))
        assertEquals("2026-12-21", expected("2026-12-20T20:30", ny))          // Sunday evening: Monday's
        assertEquals("2026-12-18", expected("2026-12-19T08:30", ams))
        assertEquals("2026-12-18", expected("2026-12-20T22:00", ams))
        assertEquals("2026-12-21", expected("2026-12-21T08:30", ams))
        assertEquals("2026-12-18", expected("2026-12-21T08:30", tokyo))       // (Monday morning there: 18:30 on Sunday in New York)
    }

    @Test fun daylightSaving() {
        // summer: 20:30 in New York is 02:30 in Amsterdam, 09:30 in Tokyo
        assertEquals("2026-07-14", expected("2026-07-15T02:29", ams))
        assertEquals("2026-07-15", expected("2026-07-15T02:30", ams))
        assertEquals("2026-07-14", expected("2026-07-15T09:29", tokyo))
        assertEquals("2026-07-15", expected("2026-07-15T09:30", tokyo))
        // New York an hour on already (from 8 March 2026), Amsterdam not yet (29 March): 01:30 there
        assertEquals("2026-03-10", expected("2026-03-11T01:29", ams))
        assertEquals("2026-03-11", expected("2026-03-11T01:30", ams))
        // Amsterdam an hour back already (25 October 2026), New York not yet (1 November): 01:30 again
        assertEquals("2026-10-27", expected("2026-10-28T01:29", ams))
        assertEquals("2026-10-28", expected("2026-10-28T01:30", ams))
        // the evenings of the two changes themselves (Sundays)
        assertEquals("2026-03-06", expected("2026-03-08T20:29", ny))
        assertEquals("2026-03-09", expected("2026-03-08T20:30", ny))
        assertEquals("2026-10-30", expected("2026-11-01T20:29", ny))
        assertEquals("2026-11-02", expected("2026-11-01T20:30", ny))
    }

    // ---------------------------------------------------------------- the next run

    @Test fun every30MinutesUntil22() {
        assertEquals(at("2026-12-14T09:00"), Plan.nextRun(at("2026-12-14T08:30"), false))
        assertEquals(at("2026-12-14T12:15"), Plan.nextRun(at("2026-12-14T11:45"), false))
        assertEquals(at("2026-12-14T22:00"), Plan.nextRun(at("2026-12-14T21:30"), false))
        assertEquals(at("2026-12-15T08:30"), Plan.nextRun(at("2026-12-14T21:31"), false))
        assertEquals(at("2026-12-15T08:30"), Plan.nextRun(at("2026-12-14T23:10"), false))
        // finished: the next morning
        assertEquals(at("2026-12-15T08:30"), Plan.nextRun(at("2026-12-14T08:31"), true))
        // early (a run held back from the day before): this morning's 08:30
        assertEquals(at("2026-12-14T08:30"), Plan.nextRun(at("2026-12-14T02:00"), true))
        assertEquals(at("2026-12-14T08:30"), Plan.nextRun(at("2026-12-14T02:00"), false))
        assertEquals(at("2026-12-14T08:30"), Plan.nextMorning(at("2026-12-14T08:29")))
        assertEquals(at("2026-12-15T08:30"), Plan.nextMorning(at("2026-12-14T08:30")))
    }

    @Test fun customMorningTime() {
        val t = LocalTime.of(7, 45)
        // later than now today: today; earlier: tomorrow
        assertEquals(at("2026-12-14T07:45"), Plan.nextMorning(at("2026-12-14T06:00"), t))
        assertEquals(at("2026-12-15T07:45"), Plan.nextMorning(at("2026-12-14T07:45"), t))
        assertEquals(at("2026-12-15T07:45"), Plan.nextMorning(at("2026-12-14T09:10"), t))
        assertEquals(LocalTime.of(11, 15), Plan.windowEnd(t))
        assertEquals(LocalTime.of(12, 0), Plan.windowEnd(m830))
        assertEquals(at("2026-12-14T08:15"), Plan.nextRun(at("2026-12-14T07:45"), false, t))
        assertEquals(at("2026-12-14T21:50"), Plan.nextRun(at("2026-12-14T21:20"), false, t))
        assertEquals(at("2026-12-15T07:45"), Plan.nextRun(at("2026-12-14T21:40"), false, t))
        assertEquals(at("2026-12-15T07:45"), Plan.nextRun(at("2026-12-14T07:46"), true, t))
        // chosen at 10:00: 07:45 has passed, the day goes on; 11:00 is still to come
        assertEquals(at("2026-12-14T10:30"), Plan.nextRun(at("2026-12-14T10:00"), false, t))
        assertEquals(at("2026-12-14T11:00"), Plan.nextRun(at("2026-12-14T10:00"), false, LocalTime.of(11, 0)))
    }

    @Test fun aLateMorningsWindowEndsBeforeMidnight() {
        val t = LocalTime.of(22, 0)
        assertEquals(LocalTime.of(23, 59), Plan.windowEnd(t))
        assertEquals(at("2026-12-14T23:50"), Plan.nextRun(at("2026-12-14T23:20"), false, t))
        assertEquals(at("2026-12-15T22:00"), Plan.nextRun(at("2026-12-14T23:30"), false, t))
        assertEquals(at("2026-12-14T22:00"), Plan.nextRun(at("2026-12-14T15:00"), false, t))
        assertEquals(LocalTime.of(23, 59), Plan.windowEnd(LocalTime.of(20, 30)))
        assertEquals(LocalTime.of(23, 29), Plan.windowEnd(LocalTime.of(19, 59)))
        // 19:00: its window's end, 22:30, is past 22:00
        assertEquals(at("2026-12-14T22:30"), Plan.nextRun(at("2026-12-14T22:00"), false, LocalTime.of(19, 0)))
        assertEquals(at("2026-12-15T19:00"), Plan.nextRun(at("2026-12-14T22:01"), false, LocalTime.of(19, 0)))
    }

    // ---------------------------------------------------------------- the job

    private fun day(day: String, complete: Boolean) = DayPicks(day, emptyList(), emptyList(), complete = complete)

    @Test fun oneJobForWhatIsMissing() {
        val tuesday = Plan.expectedDay(at("2026-12-15T08:30"))
        assertEquals("feed.yml", Plan.job(null, tuesday))
        assertEquals("feed.yml", Plan.job(day("2026-12-14", true), tuesday))
        assertEquals("feed.yml", Plan.job(day("2026-12-14", false), tuesday))
        assertEquals("picks.yml", Plan.job(day("2026-12-15", false), tuesday))
        assertNull(Plan.job(day("2026-12-15", true), tuesday))
        assertNull(Plan.job(day("2026-12-16", true), tuesday))               // (the job saw a newer one: no less done)
    }

    private fun due(job: String, now: String, last: String?, morning: LocalTime = m830) =
        Plan.jobDue(job, at(now), if (last == null) 0 else ms(last), morning)

    @Test fun onceIn25MinutesInTheWindow() {
        for (job in listOf(Plan.FEED, Plan.PICKS)) {
            assertTrue(due(job, "2026-12-14T08:30", null))
            assertFalse(due(job, "2026-12-14T09:00", "2026-12-14T08:36"))
            assertTrue(due(job, "2026-12-14T09:00", "2026-12-14T08:35"))
            assertTrue(due(job, "2026-12-14T12:00", "2026-12-14T11:30"))
            assertTrue(due(job, "2026-12-14T08:30", "2026-12-14T10:00"))     // (a clock set back: as long ago)
            assertTrue(due(job, "2026-12-19T08:30", "2026-12-18T08:30"))     // (no weekdays' rule: the expected day is)
        }
    }

    @Test fun seldomerAfterIt() {
        assertFalse(due(Plan.FEED, "2026-12-14T12:01", "2026-12-14T11:30"))
        assertFalse(due(Plan.FEED, "2026-12-14T13:29", "2026-12-14T11:30"))
        assertTrue(due(Plan.FEED, "2026-12-14T13:30", "2026-12-14T11:30"))
        assertFalse(due(Plan.PICKS, "2026-12-14T12:24", "2026-12-14T11:30"))
        assertTrue(due(Plan.PICKS, "2026-12-14T12:25", "2026-12-14T11:30"))
        assertFalse(due(Plan.PICKS, "2026-12-14T11:20", "2026-12-14T10:50", LocalTime.of(7, 45)))   // (its window: 11:15)
    }

    @Test fun aHolidayCostsFewRuns() {
        // the expected day never comes: the checks go on until 22:00, the feed's job every 30 minutes to 12:00, then every 2 hours
        var now = at("2026-12-25T08:30")
        var last = 0L
        val started = ArrayList<String>()
        var checks = 0
        while (now.dayOfMonth == 25) {
            val c = Plan.check(now, m830, day("2026-12-24", true), "2026-12-24", emptySet(), last, true)
            checks++
            assertTrue(c.news.isEmpty)
            if (c.job != null) { started.add("${now.toLocalTime()} ${c.job}"); last = now.toInstant().toEpochMilli() }
            now = c.next
        }
        assertEquals(28, checks)
        assertEquals(listOf("08:30", "09:00", "09:30", "10:00", "10:30", "11:00", "11:30", "12:00", "14:00", "16:00", "18:00",
            "20:00", "22:00").map { "$it feed.yml" }, started)
        assertEquals(at("2026-12-26T08:30"), now)
        assertEquals(Duration.ofMinutes(30), Plan.EVERY)
    }
}
