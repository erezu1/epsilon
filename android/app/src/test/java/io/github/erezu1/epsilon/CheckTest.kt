package io.github.erezu1.epsilon

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime

/** What the checks of a day tell (each paper once, the caps over the whole day) and keep, and what "Check picks now" says. */
class CheckTest {
    private val ams = ZoneId.of("Europe/Amsterdam")
    private fun at(s: String) = ZonedDateTime.of(LocalDateTime.parse(s), ams)

    /** picks.json's newest day, read as the worker does; [swiped]: the ids with a "no". */
    private fun day(day: String, picks: List<String>, complete: Boolean = false, alerts: List<String> = emptyList(),
                    inspire: String? = null, swiped: List<String> = emptyList()): DayPicks {
        fun q(l: List<String>) = l.joinToString(",") { "\"$it\"" }
        return Picks.newest("""{"days": [{"day": "$day", "complete": $complete, "picks": [${q(picks)}],
            "alerts": [${alerts.joinToString(",") { """{"id": "$it", "names": ["N of $it"]}""" }}]
            ${if (inspire == null) "" else ", \"inspire\": $inspire"}}]}""",
            "{" + swiped.joinToString(",") { """"$it": {"v": "no"}""" } + "}")!!
    }
    private fun ids(prefix: String, r: IntRange) = r.map { "$prefix.$it" }

    /** The device: what it keeps from check to check, as PicksWorker does. */
    private class Device(var lastDay: String = "", var kept: Set<String>? = null, var startedAt: Long = 0) {
        fun check(now: ZonedDateTime, day: DayPicks?, famous: Boolean = true, morning: LocalTime = Plan.DEFAULT_MORNING): Plan.Check {
            val c = Plan.check(now, morning, day, lastDay, kept, startedAt, famous)
            if (c.told != null) { lastDay = day!!.day; kept = c.told!!.kept() }
            if (c.job != null) startedAt = now.toInstant().toEpochMilli()
            return c
        }
    }
    private fun Plan.Check.picks() = news.picks.map { it.id }
    private fun Plan.Check.alerts() = news.alerts.map { it.id }

    @Test fun aDayWhosePicksComeInPieces() {
        val d = Device("2026-12-14", setOf("pick:old.1"))
        // Tuesday 15 Dec 2026, 08:30: still Monday's
        val monday = day("2026-12-14", listOf("old.1"), complete = true)
        var c = d.check(at("2026-12-15T08:30"), monday)
        assertTrue(c.news.isEmpty)
        assertEquals("feed.yml", c.job)
        assertEquals(at("2026-12-15T09:00"), c.next)
        // 09:00: Tuesday's, incomplete: its 6 picks at once
        val six = ids("a", 1..6)
        c = d.check(at("2026-12-15T09:00"), day("2026-12-15", six))
        assertEquals(six, c.picks())
        assertEquals("picks.yml", c.job)
        assertEquals(at("2026-12-15T09:30"), c.next)
        // 09:30: nothing new
        c = d.check(at("2026-12-15T09:30"), day("2026-12-15", six))
        assertTrue(c.news.isEmpty)
        // 15:30: 3 more, just those; two of the first decided meanwhile
        val nine = ids("a", 1..9)
        c = d.check(at("2026-12-15T15:30"), day("2026-12-15", nine, swiped = listOf("a.1", "a.2")))
        assertEquals(ids("a", 7..9), c.picks())
        assertEquals(at("2026-12-15T16:00"), c.next)
        // 18:30: complete, with one more: told, no job, the next morning
        c = d.check(at("2026-12-15T18:30"), day("2026-12-15", nine + "a.10", complete = true))
        assertEquals(listOf("a.10"), c.picks())
        assertNull(c.job)
        assertEquals(at("2026-12-16T08:30"), c.next)
        assertEquals("2026-12-15", d.lastDay)
        // Wednesday's: from the start again
        c = d.check(at("2026-12-16T08:30"), day("2026-12-16", ids("b", 1..10), complete = true))
        assertEquals(10, c.picks().size)
    }

    @Test fun aDayWithNoPicksYetIsToldWhenTheyCome() {
        val d = Device("2026-12-14", emptySet())
        assertTrue(d.check(at("2026-12-15T08:30"), day("2026-12-15", emptyList())).news.isEmpty)
        assertEquals(emptySet<String>(), d.kept)
        assertEquals(listOf("a.1"), d.check(at("2026-12-15T20:30"), day("2026-12-15", listOf("a.1"))).picks())
    }

    @Test fun nothingBeforeTheMorningTime() {
        val d = Device("2026-12-14", emptySet())
        val tuesday = day("2026-12-15", listOf("a.1"), complete = true, alerts = listOf("f.1"))
        var c = d.check(at("2026-12-15T08:29:59"), tuesday)          // (a run held back from the evening before)
        assertTrue(c.news.isEmpty)
        assertNull(c.told)
        assertEquals(at("2026-12-15T08:30"), c.next)
        c = d.check(at("2026-12-15T08:30"), tuesday)
        assertEquals(listOf("a.1"), c.picks())
        assertEquals(listOf("f.1"), c.alerts())
    }

    @Test fun theWeekendIsOneCheck() {
        val friday = day("2026-12-18", listOf("a.1", "a.2"), complete = true)
        val d = Device("2026-12-18", setOf("pick:a.1"))
        val c = d.check(at("2026-12-19T08:30"), friday)
        assertEquals(listOf("a.2"), c.picks())                       // (one that came after Friday's last check)
        assertNull(c.job)
        assertEquals(at("2026-12-20T08:30"), c.next)
        // incomplete still on Saturday (no job ran in the night): the picks' job, and on
        val e = Device("2026-12-18", setOf("pick:a.1")).check(at("2026-12-19T08:30"), day("2026-12-18", listOf("a.1")))
        assertEquals("picks.yml", e.job)
        assertEquals(at("2026-12-19T09:00"), e.next)
    }

    @Test fun atMostTenPicksOverTheDay() {
        val d = Device()
        assertEquals(8, d.check(at("2026-12-15T08:30"), day("2026-12-15", ids("a", 1..8))).picks().size)
        // 5 more, and the first 4 decided: 2 of them still fit in the 10
        val c = d.check(at("2026-12-15T10:30"), day("2026-12-15", ids("a", 1..13), swiped = ids("a", 1..4)))
        assertEquals(listOf("a.9", "a.10"), c.picks())
        val last = d.check(at("2026-12-15T11:00"), day("2026-12-15", ids("a", 1..14), complete = true))
        assertTrue(last.news.isEmpty)
        assertEquals(at("2026-12-16T08:30"), last.next)              // (those past the 10 are not waited for)
    }

    @Test fun alertsOnceAndTheirCap() {
        val d = Device()
        var c = d.check(at("2026-12-15T08:30"), day("2026-12-15", listOf("a.1"), alerts = ids("f", 1..4)))
        assertEquals(ids("f", 1..4), c.alerts())
        // two more: one on its own, the sixth in "1 more paper"
        c = d.check(at("2026-12-15T09:00"), day("2026-12-15", listOf("a.1"), alerts = listOf("f.6") + ids("f", 1..5)))
        assertEquals(listOf("f.6"), c.alerts())
        assertEquals(listOf("f.5"), c.news.more.map { it.id })
        assertTrue(c.news.picks.isEmpty())
        // another: the same notification says 2 now; then nothing new
        val all = day("2026-12-15", listOf("a.1"), alerts = ids("f", 1..7))
        c = d.check(at("2026-12-15T09:30"), all)
        assertTrue(c.alerts().isEmpty())
        assertEquals(listOf("f.5", "f.7"), c.news.more.map { it.id })
        assertTrue(d.check(at("2026-12-15T10:00"), all).news.isEmpty)
    }

    @Test fun aPaperIsToldOnce() {
        // told as an alert, a pick later; told as a pick, an alert later
        val d = Device()
        var c = d.check(at("2026-12-15T08:30"), day("2026-12-15", listOf("a.1"), alerts = listOf("f.1")))
        assertEquals(listOf("a.1"), c.picks())
        assertEquals(listOf("f.1"), c.alerts())
        c = d.check(at("2026-12-15T09:00"), day("2026-12-15", listOf("a.1", "f.1"), alerts = listOf("f.1", "a.1")))
        assertTrue(c.news.isEmpty)
        // both at once: the alert only
        c = Device().check(at("2026-12-15T09:00"), day("2026-12-15", listOf("a.1", "f.1"), alerts = listOf("f.1")))
        assertEquals(listOf("a.1"), c.picks())
        assertEquals(listOf("f.1"), c.alerts())
    }

    @Test fun famousNamesOff() {
        val d = Device()
        val x = day("2026-12-15", listOf("a.1", "f.1"), alerts = listOf("f.1", "f.2"))
        var c = d.check(at("2026-12-15T08:30"), x, famous = false)
        assertEquals(listOf("a.1", "f.1"), c.picks())
        assertTrue(c.alerts().isEmpty())
        // turned on later that day: the one not told as a pick
        c = d.check(at("2026-12-15T09:00"), x, famous = true)
        assertEquals(listOf("f.2"), c.alerts())
        assertTrue(c.picks().isEmpty())
    }

    @Test fun comingFromVersion15() {
        // 1.5 told the day and kept no list: what it holds at the first check counts as told, what comes later does not
        val d = Device("2026-12-15", kept = null)
        val x = day("2026-12-15", listOf("a.1", "a.2", "f.1"), alerts = listOf("f.1", "f.2"))
        assertTrue(d.check(at("2026-12-15T15:00"), x).news.isEmpty)
        assertEquals(setOf("pick:a.1", "pick:a.2", "alert:f.1", "alert:f.2"), d.kept)
        val c = d.check(at("2026-12-15T15:30"), day("2026-12-15", listOf("a.1", "a.2", "f.1", "a.3"), alerts = listOf("f.1", "f.2", "f.3")))
        assertEquals(listOf("a.3"), c.picks())
        assertEquals(listOf("f.3"), c.alerts())
        // a day it had not told: all of it
        assertEquals(2, Device("2026-12-14", kept = null).check(at("2026-12-15T15:00"), x).picks().size)
        // more than the caps: no more than them
        val many = day("2026-12-15", ids("a", 1..13), alerts = ids("f", 1..7))
        assertTrue(Device("2026-12-15", kept = null).check(at("2026-12-15T15:00"), many).news.isEmpty)
    }

    @Test fun anOlderDayThanTheLastIsNotTold() {
        val d = Device("2026-12-15", setOf("pick:a.1"))
        val c = d.check(at("2026-12-15T09:00"), day("2026-12-14", listOf("old.1"), complete = true))
        assertTrue(c.news.isEmpty)
        assertEquals("2026-12-15", d.lastDay)
        assertEquals(setOf("pick:a.1"), d.kept)
    }

    @Test fun whatIsKeptReadsBack() {
        val t = Told(setOf("2612.18540", "hep-th/0601001"), setOf("2612.1"), setOf("2612.2"))
        val x = day("2026-12-15", emptyList())
        assertEquals(t, Told.of(x, "2026-12-15", t.kept()))
        assertEquals(Told(), Told.of(x, "2026-12-14", t.kept()))
    }

    // ---------------------------------------------------------------- "Check picks now"

    @Test fun theNoteOfAManualCheck() {
        val tuesday = LocalDate.of(2026, 12, 15)
        val asked = "Asked GitHub."
        fun note(d: DayPicks?, asked: String? = null) = Picks.checkedNote(d, tuesday, asked)
        assertNull(note(day("2026-12-15", listOf("a.1"), complete = true)))
        assertEquals(Note("More picks may come", "INSPIRE has 62 of 111 of the day's papers so far. Asked GitHub."),
            note(day("2026-12-15", listOf("a.1"), inspire = "[62, 111]"), asked))
        assertEquals(Note("More picks may come", "INSPIRE does not have all of the day's papers yet. Asked GitHub."),
            note(day("2026-12-15", listOf("a.1")), asked))
        // the expected day missing: that only, whether the newest is complete or not
        for (complete in listOf(true, false)) assertEquals(Note("Tuesday's picks are not ready yet", "Asked GitHub."),
            note(day("2026-12-14", listOf("a.1"), complete, inspire = "[62, 111]"), asked))
        // none left to decide
        assertEquals(Note("No picks left to decide", "All of 2026-12-15's picks have a swipe."),
            note(day("2026-12-15", listOf("a.1"), complete = true, swiped = listOf("a.1"))))
        assertEquals(Note("More picks may come", "No picks left to decide. INSPIRE has 62 of 111 of the day's papers so far. Asked GitHub."),
            note(day("2026-12-15", listOf("a.1"), inspire = "[62, 111]", swiped = listOf("a.1")), asked))
        assertEquals(Note("Tuesday's picks are not ready yet", "No picks left to decide. Asked GitHub."),
            note(day("2026-12-14", emptyList(), complete = true), asked))
        assertEquals(Note("No picks yet", "picks.json has no days yet. Asked GitHub."), note(null, asked))
    }

    @Test fun completeIsRead() {
        val j = """{"days": [{"day": "2026-12-16", "complete": false, "picks": ["a.1"]}, {"day": "2026-12-15", "complete": true, "picks": []}]}"""
        assertEquals(listOf(false, true), Picks.days(j, null).map { it.complete })
        assertFalse(Picks.newest("""{"days": [{"day": "2026-12-16", "picks": []}]}""", null)!!.complete)   // (absent: not done)
    }

    @Test fun inspireIsRead() {
        assertEquals(62 to 111, day("2026-12-15", emptyList(), inspire = "[62, 111]").inspire)
        assertNull(day("2026-12-11", emptyList()).inspire)
        assertNull(day("2026-12-11", emptyList(), inspire = "[]").inspire)
    }
}
