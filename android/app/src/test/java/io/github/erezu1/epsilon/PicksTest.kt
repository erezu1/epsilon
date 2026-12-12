package io.github.erezu1.epsilon

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.File
import java.time.ZoneId
import java.time.ZonedDateTime

class PicksTest {

    private val picks = """
    {"updated": "2026-12-12T09:14:03+00:00",
     "days": [
      {"day": "2026-12-10", "picks": ["old.1"], "items": {"old.1": {"title": "Old"}}},
      {"day": "2026-12-11", "complete": true,
       "picks": ["2612.17034", "2612.15638", "2612.16036", "2612.15870"],
       "items": {
         "2612.17034": {"title": "Unflowing spectral flow in AdS${'$'}_3${'$'}"},
         "2612.15638": {"title": "A decided one"},
         "2612.16036": {"title": "Strings in AdS${'$'}_3${'$'} beyond the\n  tensionless point"},
         "2612.15870": {"title": "Color Singlets at Finite ${'$'}N${'$'}: The Shape of Phase Space"}}}
     ]}
    """

    @Test fun newestDayAndItsUndecidedPicks() {
        val swipes = """{"2612.15638": {"v": "no", "at": "2026-12-12T08:01:00Z", "day": "2026-12-11"}}"""
        val d = Picks.newest(picks, swipes)!!
        assertEquals("2026-12-11", d.day)
        assertEquals(listOf("2612.17034", "2612.16036", "2612.15870"), d.undecided)
        assertEquals("3 picks for you", d.heading)
        assertEquals("Unflowing spectral flow in AdS₃", d.titles[0])
        assertEquals("Strings in AdS₃ beyond the tensionless point", d.titles[1])
        assertEquals("Color Singlets at Finite N: The Shape of Phase Space", d.titles[2])
    }

    @Test fun everySwipeCountsAndOneIsSingular() {
        val swipes = """{"2612.17034": {"v": "add"}, "2612.15638": {"v": "later"}, "2612.16036": {"v": "no"}}"""
        val d = Picks.newest(picks, swipes)!!
        assertEquals(listOf("2612.15870"), d.undecided)
        assertEquals("1 pick for you", d.heading)
        assertEquals(4, Picks.newest(picks, null)!!.count)          // no swipes.json (404)
        assertNull(Picks.newest("""{"days": []}""", null))
    }

    @Test fun texInTitles() {
        val cases = mapOf(
            "${'$'}T\\bar T${'$'} deformations" to "TT̄ deformations",
            "${'$'}\\mathcal{N}=4${'$'} SYM at large ${'$'}N${'$'}" to "N=4 SYM at large N",
            "Schr\\\"odinger and Poincar\\'{e}" to "Schrödinger and Poincaré",
            "${'$'}\\text{AdS}_5\\times S^5${'$'} and ${'$'}\\mathrm{AdS}_{3}${'$'}" to "AdS₅×S⁵ and AdS₃",
            "${'$'}\\mathcal{O}(\\alpha'^2)${'$'} corrections" to "O(α′²) corrections",
            "${'$'}\\frac{1}{2}${'$'}-BPS states" to "1/2-BPS states",
            "${'$'}T^{\\mu\\nu}${'$'} and ${'$'}\\log N${'$'}" to "T^(μν) and log N",
            "${'$'}q${'$'}-deformed ${'$'}\\mathfrak{su}(2)${'$'} --- a note" to "q-deformed su(2) — a note",
            "Cost 50\\% less in ${'$'}\\mathbb{R}^{1,3}${'$'}" to "Cost 50% less in ℝ^(1,3)",
        )
        for ((tex, plain) in cases) assertEquals(tex, plain, Picks.plainTitle(tex))
    }

    private val zone = ZoneId.of("America/New_York")
    private fun at(s: String) = ZonedDateTime.of(java.time.LocalDateTime.parse(s), zone)

    @Test fun schedule() {
        // no new day yet: every 30 minutes until 12:00, then the next morning
        assertEquals(at("2026-12-14T09:00"), Plan.nextRun(at("2026-12-14T08:30"), false))
        assertEquals(at("2026-12-14T12:00"), Plan.nextRun(at("2026-12-14T11:30"), false))
        assertEquals(at("2026-12-15T08:30"), Plan.nextRun(at("2026-12-14T11:45"), false))
        assertEquals(at("2026-12-15T08:30"), Plan.nextRun(at("2026-12-14T14:00"), false))
        // a new day found: the next morning
        assertEquals(at("2026-12-15T08:30"), Plan.nextRun(at("2026-12-14T08:31"), true))
        // early (a run held back from the day before): this morning's 08:30
        assertEquals(at("2026-12-14T08:30"), Plan.nextRun(at("2026-12-14T02:00"), true))
        assertEquals(at("2026-12-14T08:30"), Plan.nextMorning(at("2026-12-14T08:29")))
        assertEquals(at("2026-12-15T08:30"), Plan.nextMorning(at("2026-12-14T08:30")))
    }

    /** With -Ppicks=<picks.json> [-Pswipes=<swipes.json>]: what the morning note would say for these files. */
    @Test fun realFiles() {
        val p = System.getProperty("picks") ?: return
        val s = System.getProperty("swipes")?.let { File(it).readText() }
        val d = Picks.newest(File(p).readText(), s)
        println("---- the notification for $p" + (if (s != null) " with ${System.getProperty("swipes")}" else ""))
        if (d == null) { println("no days"); return }
        println("day: ${d.day}; picks without a swipe: ${d.count} (${d.undecided.joinToString()})")
        println("title: ${d.heading}")
        println("text:  ${d.titles.firstOrNull()}")
        println("expanded:")
        d.titles.take(Notify.MAX_LINES).forEach { println("  $it") }
        if (d.count > Notify.MAX_LINES) println("  +${d.count - Notify.MAX_LINES} more")
        println("----")
    }
}
