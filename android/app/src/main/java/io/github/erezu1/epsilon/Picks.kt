package io.github.erezu1.epsilon

import org.json.JSONObject
import java.text.Normalizer
import java.time.LocalDate
import java.time.format.TextStyle
import java.util.Locale

/**
 * One day of picks as the notifications tell it: the picks with no swipe yet, best first, and their titles; and the
 * day's alerts (papers by a really famous author) not swiped away ("no").
 */
data class DayPicks(
    val day: String,
    val undecided: List<String>,
    val titles: List<String>,
    val alerts: List<Alert> = emptyList(),
    val cards: List<Pick> = emptyList(),
    /** The job is done with the day (INSPIRE has 80% of its papers, or 16 hours have passed); before, picks are added as INSPIRE brings them. */
    val complete: Boolean = true,
    /** How many of the day's papers INSPIRE has, and how many there are (picks.json's `inspire`; null in older days). */
    val inspire: Pair<Int, Int>? = null
) {
    val count: Int get() = undecided.size
    val heading: String get() = if (count == 1) "1 pick for you" else "$count picks for you"

    /**
     * What there is to tell when [told] has been: the picks and the alerts not told yet, with a notification each, at
     * most [Pick.MAX_A_DAY] and [Alert.MAX_A_DAY] over the whole day, and the alerts past those together. A paper is
     * told once: not as a pick when its alert is (its "New paper by" notification already opens it), nor as an alert
     * when it was told as a pick. [alertsShown] false (the "Famous names" channel off): the picks only, every one.
     */
    fun news(told: Told, alertsShown: Boolean): News {
        val fresh = if (alertsShown) alerts.filter { it.id !in told } else emptyList()
        val own = fresh.take((Alert.MAX_A_DAY - told.alerts.size).coerceAtLeast(0))
        val past = fresh.drop(own.size)
        val alerted = told.alerts + own.map { it.id }
        val picks = cards.filter { it.id !in told.picks && it.id !in alerted }
            .take((Pick.MAX_A_DAY - told.picks.size).coerceAtLeast(0))
        // (the one notification for all past the cap: a new one among them has it say the new number)
        return News(picks, own, if (past.isEmpty()) past else alerts.filter { it in past || it.id in told.more })
    }
}

/** What one check tells: a notification for each of [picks] and [alerts], and one for [more] (the alerts past the cap). */
data class News(val picks: List<Pick> = emptyList(), val alerts: List<Alert> = emptyList(), val more: List<Alert> = emptyList()) {
    val isEmpty: Boolean get() = picks.isEmpty() && alerts.isEmpty() && more.isEmpty()
}

/**
 * What has been told of a day, by arXiv id: the picks and the alerts that had a notification of their own (kept apart
 * for their caps), and the alerts that were only counted in "N more papers by famous names".
 */
data class Told(val picks: Set<String> = emptySet(), val alerts: Set<String> = emptySet(), val more: Set<String> = emptySet()) {
    operator fun contains(id: String): Boolean = id in picks || id in alerts || id in more

    operator fun plus(n: News) =
        Told(picks + n.picks.map { it.id }, alerts + n.alerts.map { it.id }, more + n.more.map { it.id })

    /** As the device keeps it: one set of strings, "pick:2612.18540". */
    fun kept(): Set<String> =
        (picks.map { "pick:$it" } + alerts.map { "alert:$it" } + more.map { "more:$it" }).toSet()

    companion object {
        private fun read(kept: Set<String>): Told {
            fun of(kind: String) = kept.filter { it.startsWith("$kind:") }.map { it.substringAfter(':') }.toSet()
            return Told(of("pick"), of("alert"), of("more"))
        }

        /**
         * What has been told of [day], from what the device keeps: the last day told about and its list. A later day:
         * nothing yet. The same day without a list ([kept] null: version 1.5 told it, and kept only the day): all it
         * holds now.
         */
        fun of(day: DayPicks, lastDay: String, kept: Set<String>?): Told = when {
            day.day != lastDay -> Told()
            kept == null -> Told() + day.news(Told(), alertsShown = true)
            else -> read(kept)
        }
    }
}

/** A pick with no swipe yet, as its own notification tells it: its title, authors and the reasons it was picked. */
data class Pick(val id: String, val title: String, val authors: List<String>, val why: List<String>) {
    /** The notification's line: the strongest reason, else the authors. */
    val line: String get() = why.firstOrNull() ?: authorsLine

    /** Expanded: the authors (up to eight), then every reason, one a line. */
    val details: String get() = (listOf(authorsLine) + why).filter { it.isNotEmpty() }.joinToString("\n")

    val authorsLine: String get() =
        if (authors.size <= Alert.MAX_AUTHORS) authors.joinToString(", ")
        else authors.take(Alert.MAX_AUTHORS).joinToString(", ") + " and ${authors.size - Alert.MAX_AUTHORS} others"

    /** Its own notification, the same on every run (a rerun replaces it rather than adding one). */
    val notificationId: Int get() = notificationId(id)

    companion object {
        /** Picks a day with a notification each, over all its checks; the rest are in Explore's deck (the summary opens it). */
        const val MAX_A_DAY = 10

        fun notificationId(arxivId: String): Int {
            val h = ("pick:" + arxivId).hashCode()
            return if (h in 0..99) h + 100 else h           // (1 to 99: the app's other notifications)
        }
    }
}

/** A paper by a really famous author (picks.json's day `alerts`), with its card's title and authors. */
data class Alert(val id: String, val names: List<String>, val title: String, val authors: List<String>) {
    /** "New paper by A", "New paper by A and B", "New paper by A, B and others". */
    val heading: String get() = "New paper by " + Picks.joinNames(names)

    /** The authors on one line: all of them up to eight, else the first eight and how many more. */
    val authorsLine: String get() =
        if (authors.size <= MAX_AUTHORS) authors.joinToString(", ")
        else authors.take(MAX_AUTHORS).joinToString(", ") + " and ${authors.size - MAX_AUTHORS} others"

    /** Its own notification, the same on every run (a rerun replaces it rather than adding one). */
    val notificationId: Int get() = notificationId(id)

    companion object {
        const val MAX_AUTHORS = 8
        /** Alerts a day with a notification each, over all its checks; past these, one "N more papers by famous names". */
        const val MAX_A_DAY = 5

        fun notificationId(arxivId: String): Int {
            val h = ("alert:" + arxivId).hashCode()
            return if (h in 0..99) h + 100 else h           // (1 to 99: the app's other notifications)
        }

        /** The heading of the one notification for the [n] alerts past [MAX_A_DAY]. */
        fun moreHeading(n: Int): String = if (n == 1) "1 more paper by famous names" else "$n more papers by famous names"
    }
}

/** A plain message of the app's own, beside the papers' notifications. */
data class Note(val title: String, val text: String)

/**
 * picks.json and swipes.json read as docs/picks-design.md describes them (no Android in here, so the
 * plain unit tests run it as the worker does).
 */
object Picks {

    /** The newest day of picks.json, with its picks that have no swipe and its alerts; null when it has no day. */
    fun newest(picksJson: String, swipesJson: String?): DayPicks? = days(picksJson, swipesJson).firstOrNull()

    /** Every day of picks.json, newest first, read as [newest] reads one. */
    fun days(picksJson: String, swipesJson: String?): List<DayPicks> {
        val days = JSONObject(picksJson).optJSONArray("days") ?: return emptyList()
        val swipes = swipes(swipesJson)
        val out = ArrayList<DayPicks>()
        for (i in 0 until days.length()) {
            val d = days.optJSONObject(i) ?: continue
            if (d.optString("day").isNotEmpty()) out.add(read(d, swipes))
        }
        return out.sortedByDescending { it.day }       // newest first by design; the latest date wins anyway
    }

    private fun read(d: JSONObject, swipes: Map<String, String>): DayPicks {
        val picks = d.optJSONArray("picks")
        val items = d.optJSONObject("items")
        val undecided = ArrayList<String>()
        if (picks != null) for (i in 0 until picks.length()) {
            val id = picks.optString(i)
            if (id.isNotEmpty() && id !in swipes && id !in undecided) undecided.add(id)
        }
        val titles = undecided.map { id ->
            plainTitle(items?.optJSONObject(id)?.optString("title").orEmpty()).ifEmpty { "arXiv:$id" }
        }
        val papers = d.optJSONObject("papers")
        val cards = undecided.mapIndexed { i, id ->
            val why = papers?.optJSONObject(id)?.optJSONArray("why")
            val reasons = if (why == null) emptyList() else (0 until why.length()).mapNotNull { j ->
                why.optJSONArray(j)?.optString(1)?.trim()?.takeIf { it.isNotEmpty() }   // ([kind, text])
            }
            Pick(id, titles[i], strings(items?.optJSONObject(id)?.optJSONArray("authors")), reasons)
        }
        val alerts = ArrayList<Alert>()
        val list = d.optJSONArray("alerts")             // (absent: none)
        if (list != null) for (i in 0 until list.length()) {
            val a = list.optJSONObject(i) ?: continue
            val id = a.optString("id")
            if (id.isEmpty() || swipes[id] == "no" || alerts.any { it.id == id }) continue
            val names = strings(a.optJSONArray("names"))
            val card = items?.optJSONObject(id)
            val title = plainTitle(card?.optString("title").orEmpty()).ifEmpty { "arXiv:$id" }
            val authors = strings(card?.optJSONArray("authors")).ifEmpty { names }
            alerts.add(Alert(id, names.ifEmpty { authors.take(1) }, title, authors))
        }
        val inspire = d.optJSONArray("inspire")?.let { it.optInt(0, -1) to it.optInt(1, -1) }   // ([have, total])
            ?.takeIf { it.first >= 0 && it.second > 0 }
        return DayPicks(d.optString("day"), undecided, titles, alerts, cards, d.optBoolean("complete", false), inspire)
    }

    /**
     * What "Check picks now" says beside the [day]'s picks it shows: that the [expected] day's are not there yet, that
     * more may come, or that none are left to decide; null when the picks say it all. [asked]: the sentence on the job
     * it started, null when there was none to start.
     */
    fun checkedNote(day: DayPicks?, expected: LocalDate, asked: String?): Note? {
        fun text(vararg s: String?) = s.filterNotNull().joinToString(" ")
        if (day == null) return Note("No picks yet", text("picks.json has no days yet.", asked))
        val none = if (day.count == 0) "No picks left to decide." else null
        return when (Plan.job(day, expected)) {
            Plan.FEED -> Note(expected.dayOfWeek.getDisplayName(TextStyle.FULL, Locale.US) + "'s picks are not ready yet",
                text(none, asked))
            Plan.PICKS -> Note("More picks may come", text(none,
                day.inspire?.let { (have, total) -> "INSPIRE has $have of $total of the day's papers so far." }
                    ?: "INSPIRE does not have all of the day's papers yet.", asked))
            else -> if (none == null) null else Note("No picks left to decide", "All of ${day.day}'s picks have a swipe.")
        }
    }

    private fun strings(a: org.json.JSONArray?): List<String> {
        if (a == null) return emptyList()
        return (0 until a.length()).map { a.optString(it).trim() }.filter { it.isNotEmpty() }
    }

    /**
     * The web app's address for Explore at a paper, its abstract open (app.js showAsked: ?v=new&a=<arXiv id>), after
     * its base; null for an id the page would not take.
     */
    fun exploreAt(id: String): String? =
        if (PAPER_ID.matches(id)) "?v=new&a=" + java.net.URLEncoder.encode(id, "UTF-8") else null

    /** An arXiv id as the page takes it (app.js askedId): new style, or old style with its archive. */
    val PAPER_ID = Regex("""[\w./-]{4,40}""")

    /** One name; "A and B"; "A, B and others". */
    fun joinNames(names: List<String>): String = when (names.size) {
        0 -> "a famous name"
        1 -> names[0]
        2 -> names[0] + " and " + names[1]
        else -> names[0] + ", " + names[1] + " and others"
    }

    /** What swipes.json decided, by id (add, no or later); nothing without the file. */
    fun swipes(swipesJson: String?): Map<String, String> {
        if (swipesJson.isNullOrBlank()) return emptyMap()
        val o = JSONObject(swipesJson)
        val out = HashMap<String, String>()
        for (k in o.keys()) {
            val v = o.optJSONObject(k)?.optString("v").orEmpty()
            if (v.isNotEmpty()) out[k] = v
        }
        return out
    }

    /** The ids swipes.json has a decision for (add, no or later); none without the file. */
    fun swipedIds(swipesJson: String?): Set<String> = swipes(swipesJson).keys

    // ------------------------------------------------------------------ TeX in a title, as plain text

    /** A title with its TeX ($...$, accents, dashes) turned into plain text, on one line. */
    fun plainTitle(tex: String): String {
        val out = StringBuilder()
        // text and math alternate at each $ (or \( and \)) not escaped
        val parts = Regex("""(?<!\\)\$\$?|\\\(|\\\)""").split(tex)
        parts.forEachIndexed { i, s -> out.append(if (i % 2 == 0) TexReader(s, math = false).read() else TexReader(s, math = true).read()) }
        val flat = out.toString().replace(Regex("""\s+"""), " ").trim()
        return Normalizer.normalize(flat, Normalizer.Form.NFC)
    }

    private val GREEK = mapOf(
        "alpha" to "α", "beta" to "β", "gamma" to "γ", "delta" to "δ", "epsilon" to "ϵ", "varepsilon" to "ε",
        "zeta" to "ζ", "eta" to "η", "theta" to "θ", "vartheta" to "ϑ", "iota" to "ι", "kappa" to "κ",
        "lambda" to "λ", "mu" to "μ", "nu" to "ν", "xi" to "ξ", "pi" to "π", "varpi" to "ϖ", "rho" to "ρ",
        "varrho" to "ϱ", "sigma" to "σ", "varsigma" to "ς", "tau" to "τ", "upsilon" to "υ", "phi" to "ϕ",
        "varphi" to "φ", "chi" to "χ", "psi" to "ψ", "omega" to "ω",
        "Gamma" to "Γ", "Delta" to "Δ", "Theta" to "Θ", "Lambda" to "Λ", "Xi" to "Ξ", "Pi" to "Π",
        "Sigma" to "Σ", "Upsilon" to "Υ", "Phi" to "Φ", "Psi" to "Ψ", "Omega" to "Ω"
    )
    private val SYMBOL = mapOf(
        "to" to "→", "rightarrow" to "→", "longrightarrow" to "⟶", "leftarrow" to "←", "gets" to "←",
        "leftrightarrow" to "↔", "Rightarrow" to "⇒", "Leftrightarrow" to "⇔", "mapsto" to "↦",
        "infty" to "∞", "times" to "×", "cdot" to "·", "pm" to "±", "mp" to "∓", "leq" to "≤", "le" to "≤",
        "geq" to "≥", "ge" to "≥", "neq" to "≠", "ne" to "≠", "ll" to "≪", "gg" to "≫", "sim" to "∼",
        "simeq" to "≃", "approx" to "≈", "equiv" to "≡", "cong" to "≅", "propto" to "∝", "partial" to "∂",
        "nabla" to "∇", "hbar" to "ℏ", "ell" to "ℓ", "in" to "∈", "subset" to "⊂", "cup" to "∪", "cap" to "∩",
        "otimes" to "⊗", "oplus" to "⊕", "dagger" to "†", "langle" to "⟨", "rangle" to "⟩", "ldots" to "…",
        "dots" to "…", "cdots" to "⋯", "prime" to "′", "star" to "⋆", "ast" to "∗", "circ" to "∘",
        "wedge" to "∧", "int" to "∫", "oint" to "∮", "sum" to "∑", "prod" to "∏", "emptyset" to "∅",
        "Re" to "Re", "Im" to "Im", "vert" to "|", "Vert" to "‖", "|" to "‖", "{" to "{", "}" to "}",
        "&" to "&", "%" to "%", "_" to "_", "#" to "#", "$" to "$", "," to " ", ";" to " ", ":" to " ",
        " " to " ", "quad" to " ", "qquad" to " ", "!" to "", "lbrace" to "{", "rbrace" to "}",
        "textendash" to "–", "textemdash" to "—", "LaTeX" to "LaTeX", "TeX" to "TeX"
    )
    private val SIZING = setOf("left", "right", "big", "Big", "bigg", "Bigg", "bigl", "bigr", "Bigl", "Bigr",
        "biggl", "biggr", "displaystyle", "textstyle", "scriptstyle", "limits", "nolimits", "rm", "it", "bf",
        "sf", "cal", "em", "noindent", "relax", "protect")
    private val FONT = setOf("mathcal", "mathrm", "mathbf", "mathit", "mathsf", "mathtt", "mathfrak", "mathscr",
        "boldsymbol", "bm", "text", "textrm", "textit", "textbf", "textsf", "texttt", "textsc", "textup", "emph",
        "mbox", "hbox", "operatorname", "mathnormal", "textnormal", "underline", "mathring")
    private val ACCENT = mapOf(
        "bar" to "̄", "overline" to "̄", "tilde" to "̃", "widetilde" to "̃",
        "hat" to "̂", "widehat" to "̂", "dot" to "̇", "ddot" to "̈", "vec" to "⃗",
        "check" to "̌", "breve" to "̆", "acute" to "́", "grave" to "̀",
        // text-mode accents: \'e, \"o, \^a, \`e, \~n, \=a, \.z, \u{g}, \v{c}, \H{o}, \c{c}
        "'" to "́", "\"" to "̈", "^" to "̂", "`" to "̀", "~" to "̃", "=" to "̄",
        "." to "̇", "u" to "̆", "v" to "̌", "H" to "̋", "c" to "̧", "r" to "̊"
    )
    private val BLACKBOARD = mapOf('R' to "ℝ", 'C' to "ℂ", 'Z' to "ℤ", 'N' to "ℕ", 'Q' to "ℚ", 'P' to "ℙ", 'H' to "ℍ")
    private val SUP = mapOf(
        '0' to '⁰', '1' to '¹', '2' to '²', '3' to '³', '4' to '⁴', '5' to '⁵', '6' to '⁶', '7' to '⁷',
        '8' to '⁸', '9' to '⁹', '+' to '⁺', '-' to '⁻', '=' to '⁼', '(' to '⁽', ')' to '⁾', 'n' to 'ⁿ',
        'i' to 'ⁱ', 'a' to 'ᵃ', 'b' to 'ᵇ', 'c' to 'ᶜ', 'd' to 'ᵈ', 'e' to 'ᵉ', 'f' to 'ᶠ', 'g' to 'ᵍ',
        'h' to 'ʰ', 'j' to 'ʲ', 'k' to 'ᵏ', 'l' to 'ˡ', 'm' to 'ᵐ', 'o' to 'ᵒ', 'p' to 'ᵖ', 'r' to 'ʳ',
        's' to 'ˢ', 't' to 'ᵗ', 'u' to 'ᵘ', 'v' to 'ᵛ', 'w' to 'ʷ', 'x' to 'ˣ', 'y' to 'ʸ', 'z' to 'ᶻ',
        'A' to 'ᴬ', 'B' to 'ᴮ', 'D' to 'ᴰ', 'E' to 'ᴱ', 'G' to 'ᴳ', 'H' to 'ᴴ', 'I' to 'ᴵ', 'J' to 'ᴶ',
        'K' to 'ᴷ', 'L' to 'ᴸ', 'M' to 'ᴹ', 'N' to 'ᴺ', 'O' to 'ᴼ', 'P' to 'ᴾ', 'R' to 'ᴿ', 'T' to 'ᵀ',
        'U' to 'ᵁ', 'V' to 'ⱽ', 'W' to 'ᵂ', '′' to '′', '∗' to '*', '*' to '*'
    )
    private val SUB = mapOf(
        '0' to '₀', '1' to '₁', '2' to '₂', '3' to '₃', '4' to '₄', '5' to '₅', '6' to '₆', '7' to '₇',
        '8' to '₈', '9' to '₉', '+' to '₊', '-' to '₋', '=' to '₌', '(' to '₍', ')' to '₎', 'a' to 'ₐ',
        'e' to 'ₑ', 'o' to 'ₒ', 'x' to 'ₓ', 'h' to 'ₕ', 'k' to 'ₖ', 'l' to 'ₗ', 'm' to 'ₘ', 'n' to 'ₙ',
        'p' to 'ₚ', 's' to 'ₛ', 't' to 'ₜ', 'i' to 'ᵢ', 'j' to 'ⱼ', 'r' to 'ᵣ', 'u' to 'ᵤ', 'v' to 'ᵥ'
    )

    /** A small reader of TeX: groups, commands with their arguments, scripts; spaces kept only in text. */
    private class TexReader(val s: String, val math: Boolean) {
        var i = 0

        fun read(): String {
            val b = StringBuilder()
            while (i < s.length) b.append(next(math))
            return b.toString()
        }

        /** One piece: a group, a command with its arguments, a script, or a character. */
        fun next(m: Boolean): String {
            val c = s[i]
            when {
                c == '{' -> return group(m)
                c == '}' -> { i++; return "" }
                c == '\\' -> return command(m)
                m && (c == '^' || c == '_') -> {
                    i++
                    val arg = argument(m)
                    return script(arg, if (c == '^') SUP else SUB, c)
                }
                m && c.isWhitespace() -> { i++; return "" }
                m && c == '\'' -> { i++; return "′" }
                m && c == '~' -> { i++; return " " }
                !m && c == '~' -> { i++; return " " }
                !m && s.startsWith("---", i) -> { i += 3; return "—" }
                !m && s.startsWith("--", i) -> { i += 2; return "–" }
                !m && s.startsWith("``", i) -> { i += 2; return "“" }
                !m && s.startsWith("''", i) -> { i += 2; return "”" }
                else -> { i++; return c.toString() }
            }
        }

        /** {...} read as a whole (its braces dropped). */
        fun group(m: Boolean): String {
            i++                                          // {
            val b = StringBuilder()
            while (i < s.length && s[i] != '}') b.append(next(m))
            if (i < s.length) i++                        // }
            return b.toString()
        }

        /** A command's argument: a group or the next single piece (spaces before it skipped). */
        fun argument(m: Boolean): String {
            while (i < s.length && s[i].isWhitespace()) i++
            if (i >= s.length) return ""
            return if (s[i] == '{') group(m) else next(m)
        }

        fun command(m: Boolean): String {
            i++                                          // \
            if (i >= s.length) return ""
            val name = if (s[i].isLetter()) {
                val start = i
                while (i < s.length && s[i].isLetter()) i++
                s.substring(start, i)
            } else s[i++].toString()
            // in math, \, \; \: \! \{ \| are spacing and symbols, not the text accents of the same characters
            if (m && name.length == 1 && !name[0].isLetter()) return SYMBOL[name] ?: name
            ACCENT[name]?.let { mark ->
                val arg = argument(m)
                // the mark goes over the first character (\bar{T} -> T̄; \bar{AB} -> ĀB is close enough)
                return if (arg.isEmpty()) "" else arg.substring(0, 1) + mark + arg.substring(1)
            }
            if (name in FONT) return argument(m && !(name.startsWith("text") || name == "mbox" || name == "hbox"))
            if (name == "mathbb") return argument(m).map { BLACKBOARD[it] ?: it.toString() }.joinToString("")
            if (name == "frac" || name == "dfrac" || name == "tfrac") {
                val a = argument(m)
                val b = argument(m)
                return wrap(a) + "/" + wrap(b)
            }
            if (name == "sqrt") {
                val a = argument(m)
                return "√" + if (a.length > 1) "($a)" else a
            }
            if (name in SIZING) return ""
            GREEK[name]?.let { return it }
            SYMBOL[name]?.let { return it }
            if (name.length == 1 && !name[0].isLetter()) return name      // \& \% \_ and the like
            // unknown: its name (\log, \sin, \SU); in math a space after it when a word follows ("log N")
            if (m) {
                var j = i
                while (j < s.length && s[j].isWhitespace()) j++
                if (j < s.length && s[j].isLetterOrDigit()) return "$name "
            }
            return name
        }

        fun wrap(x: String) = if (x.length > 1 && x.any { it in "+-−±/ " }) "($x)" else x

        fun script(arg: String, table: Map<Char, Char>, mark: Char): String {
            if (arg.isEmpty()) return ""
            if (arg.all { table.containsKey(it) }) return arg.map { table[it] }.joinToString("")
            return "$mark" + (if (arg.length > 1) "($arg)" else arg)
        }
    }
}
