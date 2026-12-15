package io.github.erezu1.epsilon

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Each pick its own notification, opening Explore at its paper (Picks.exploreAt, app.js showAsked). */
class PickNotificationsTest {

    private val picks = """
    {"days": [
      {"day": "2026-12-14", "complete": true,
       "picks": ["2612.18540", "2612.17481", "2612.18886"],
       "papers": {
         "2612.18540": {"score": 56.5, "why": [["overlap", "27 references in common"], ["people", "Thomas G. Mertens · you cite them"]]},
         "2612.17481": {"score": 44, "why": []},
         "2612.18886": {"score": 40, "why": [["notable", "David A. Kosower · 22k citations"]]}},
       "items": {
         "2612.18540": {"title": "A unique gravitational dressing for quantum JT gravity",
                        "authors": ["Victor Franken", "Thomas G. Mertens", "Thomas Tappeiner", "Bruno de S. L. Torres"]},
         "2612.17481": {"title": "Exact Correspondences", "authors": ["Ahmed Ali"]},
         "2612.18886": {"title": "Two loops", "authors": ["David A. Kosower", "B"]}},
       "alerts": [{"id": "2612.18886", "names": ["David A. Kosower"]}]}
    ]}
    """

    /** The picks with a notification of their own when nothing has been told yet. */
    private fun own(d: DayPicks, alertsShown: Boolean = true) = d.news(Told(), alertsShown).picks

    @Test fun eachPickWithItsReasons() {
        val d = Picks.newest(picks, null)!!
        assertEquals(listOf("2612.18540", "2612.17481", "2612.18886"), d.cards.map { it.id })
        val first = d.cards[0]
        assertEquals("A unique gravitational dressing for quantum JT gravity", first.title)
        assertEquals("27 references in common", first.line)
        assertEquals("Victor Franken, Thomas G. Mertens, Thomas Tappeiner, Bruno de S. L. Torres\n" +
            "27 references in common\nThomas G. Mertens · you cite them", first.details)
        assertEquals("Ahmed Ali", d.cards[1].line)                 // (no reason: the authors)
    }

    @Test fun aPickWithAnAlertIsTheAlertsOnly() {
        val d = Picks.newest(picks, null)!!
        assertEquals(listOf("2612.18540", "2612.17481"), own(d).map { it.id })
        assertEquals(3, own(d, alertsShown = false).size)   // ("Famous names" off: the pick's own)
    }

    @Test fun swipedPicksHaveNone() {
        val d = Picks.newest(picks, """{"2612.18540": {"v": "add"}}""")!!
        assertEquals(listOf("2612.17481"), own(d).map { it.id })
    }

    @Test fun atMostTenAndStableIds() {
        val ids = (10..22).map { "2612.100$it" }
        val many = """{"days": [{"day": "2026-12-15", "picks": [${ids.joinToString(",") { "\"$it\"" }}]}]}"""
        val d = Picks.newest(many, null)!!
        assertEquals(13, d.count)
        assertEquals(ids.take(Pick.MAX_A_DAY), own(d).map { it.id })
        assertEquals("arXiv:2612.10010", d.cards[0].title)
        assertEquals(Pick.notificationId("2612.18540"), Pick.notificationId("2612.18540"))
        assertNotEquals(Pick.notificationId("2612.18540"), Alert.notificationId("2612.18540"))
        assertTrue(Pick.notificationId("2612.18540") !in 0..99)
    }

    @Test fun theAddressOfAPaper() {
        assertEquals("?v=new&a=2612.18540", Picks.exploreAt("2612.18540"))
        assertEquals("?v=new&a=hep-th%2F0601001", Picks.exploreAt("hep-th/0601001"))
        assertNull(Picks.exploreAt("x'); alert(1); ('"))
        assertNull(Picks.exploreAt(""))
    }

    /** With -Ppicks=<picks.json> [-Pswipes=<swipes.json>]: the picks' notifications these files would give. */
    @Test fun realFiles() {
        val p = System.getProperty("picks") ?: return
        val s = System.getProperty("swipes")?.let { File(it).readText() }
        val d = Picks.newest(File(p).readText(), s) ?: return
        println("---- picks of ${d.day} (Famous names on)")
        for (c in own(d)) {
            println("  [Daily picks, id ${c.notificationId}] ${c.title}")
            println("    text: ${c.line}")
            println("    tap: ${Picks.exploreAt(c.id)}")
        }
        println("----")
    }
}
