package io.github.erezu1.epsilon

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class AlertsTest {

    private val picks = """
    {"days": [
      {"day": "2026-12-11",
       "picks": ["2612.17034"],
       "alerts": [{"id": "2612.16365", "names": ["Lance J. Dixon"]},
                  {"id": "2612.11111", "names": ["Cumrun Vafa", "Juan Maldacena"]},
                  {"id": "2612.22222", "names": ["Edward Witten", "Nathan Seiberg", "Ashoke Sen"]},
                  {"id": "2612.33333", "names": ["Andrew Strominger"]}],
       "items": {
         "2612.17034": {"title": "Unflowing spectral flow in AdS${'$'}_3${'$'}", "authors": ["A. B."]},
         "2612.16365": {"title": "The Seven-Loop Six-Gluon NMHV Amplitude in Planar ${'$'}{\\cal N}=4${'$'} Super-Yang-Mills Theory",
                        "authors": ["Lance J. Dixon", "Falko Dulat"]},
         "2612.11111": {"title": "Swampland ${'$'}\\to${'$'} islands", "authors": ["Cumrun Vafa", "Juan Maldacena", "C", "D", "E", "F", "G", "H", "I", "J"]},
         "2612.22222": {"title": "Three", "authors": ["Edward Witten", "Nathan Seiberg", "Ashoke Sen"]},
         "2612.33333": {"title": "Celestial", "authors": ["Andrew Strominger"]}}},
      {"day": "2026-12-10", "picks": [], "items": {}}
    ]}
    """

    @Test fun alertsOfTheNewestDay() {
        val d = Picks.newest(picks, null)!!
        assertEquals(listOf("2612.16365", "2612.11111", "2612.22222", "2612.33333"), d.alerts.map { it.id })
        val dixon = d.alerts[0]
        assertEquals("New paper by Lance J. Dixon", dixon.heading)
        assertEquals("The Seven-Loop Six-Gluon NMHV Amplitude in Planar N=4 Super-Yang-Mills Theory", dixon.title)
        assertEquals("Lance J. Dixon, Falko Dulat", dixon.authorsLine)
        assertEquals("Swampland → islands", d.alerts[1].title)
        assertEquals("Cumrun Vafa, Juan Maldacena, C, D, E, F, G, H and 2 others", d.alerts[1].authorsLine)
    }

    @Test fun namesJoined() {
        assertEquals("Lance J. Dixon", Picks.joinNames(listOf("Lance J. Dixon")))
        assertEquals("Cumrun Vafa and Juan Maldacena", Picks.joinNames(listOf("Cumrun Vafa", "Juan Maldacena")))
        assertEquals("Edward Witten, Nathan Seiberg and others", Picks.joinNames(listOf("Edward Witten", "Nathan Seiberg", "Ashoke Sen")))
        val d = Picks.newest(picks, null)!!
        assertEquals("New paper by Cumrun Vafa and Juan Maldacena", d.alerts[1].heading)
        assertEquals("New paper by Edward Witten, Nathan Seiberg and others", d.alerts[2].heading)
    }

    @Test fun aNoSwipeSkipsItOthersDoNot() {
        val swipes = """{"2612.16365": {"v": "no"}, "2612.11111": {"v": "add"}, "2612.22222": {"v": "later"}}"""
        val d = Picks.newest(picks, swipes)!!
        assertEquals(listOf("2612.11111", "2612.22222", "2612.33333"), d.alerts.map { it.id })
    }

    @Test fun absentAlertsAreNone() {
        assertTrue(Picks.days(picks, null)[1].alerts.isEmpty())
        assertTrue(Picks.newest("""{"days": [{"day": "2026-12-12", "picks": ["x"], "items": {}}]}""", null)!!.alerts.isEmpty())
    }

    @Test fun stableIdsAndTheCapOfFive() {
        assertEquals(Alert.notificationId("2612.16365"), Alert.notificationId("2612.16365"))
        assertNotEquals(Alert.notificationId("2612.16365"), Alert.notificationId("2612.16366"))
        assertTrue(Alert.notificationId("2612.16365") !in 0..99)
        val six = (1..6).map { Alert("id$it", listOf("N$it"), "T$it", emptyList()) }
        val n = DayPicks("2026-12-11", emptyList(), emptyList(), six).news(Told(), alertsShown = true)
        assertEquals(six.take(5), n.alerts)
        assertEquals(six.drop(5), n.more)
        assertEquals("1 more paper by famous names", Alert.moreHeading(1))
        assertEquals("3 more papers by famous names", Alert.moreHeading(3))
    }

    /** With -Ppicks=<picks.json> [-Pswipes=<swipes.json>]: the famous names' notifications these files would give. */
    @Test fun realFiles() {
        val p = System.getProperty("picks") ?: return
        val s = System.getProperty("swipes")?.let { File(it).readText() }
        val days = Picks.days(File(p).readText(), s)
        println("---- famous names in $p")
        for (d in days) if (d.alerts.isNotEmpty() || d === days.first()) {
            println((if (d === days.first()) "newest day (posted by a morning run or Check picks now): " else "day ") + d.day +
                ": ${d.alerts.size} alert(s)")
            val n = d.news(Told(), alertsShown = true)
            for (a in n.alerts) {
                println("  [Famous names, id ${a.notificationId}] ${a.heading}")
                println("    text: ${a.title}")
                println("    expanded: ${a.title} / ${a.authorsLine}")
            }
            if (n.more.isNotEmpty()) println("  [Famous names] ${Alert.moreHeading(n.more.size)}")
        }
        println("----")
    }
}
