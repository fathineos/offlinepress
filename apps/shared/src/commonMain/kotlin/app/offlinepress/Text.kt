package app.offlinepress

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/** The app's own text: written in English in the code, in Greek from the web app's dictionary (Greek.kt, made by apps/strings.mjs). */
var language by mutableStateOf("en")

fun t(text: String, vararg vars: Pair<String, Any?>): String {
    var s = if (language == "el") GREEK[text] ?: text else text
    for ((k, v) in vars) s = s.replace("{$k}", v.toString())
    return s
}
fun tn(n: Int, one: String, many: String, vararg vars: Pair<String, Any?>) = t(if (n == 1) one else many, "n" to n, *vars)

fun ago(ms: Long): String {
    val m = (now() - ms) / 60_000
    return when {
        m < 1 -> t("just now")
        m < 60 -> tn(m.toInt(), "{n} minute ago", "{n} minutes ago")
        m < 24 * 60 -> tn((m / 60).toInt(), "{n} hour ago", "{n} hours ago")
        else -> tn((m / 1440).toInt(), "{n} day ago", "{n} days ago")
    }
}
fun clock(seconds: Double): String {
    val s = seconds.toInt().coerceAtLeast(0)
    val mm = (s / 60 % 60).toString().padStart(if (s >= 3600) 2 else 1, '0')
    return (if (s >= 3600) "${s / 3600}:" else "") + mm + ":" + (s % 60).toString().padStart(2, '0')
}
fun mb(bytes: Long): String {
    val tenths = bytes * 10 / 1048576
    return (if (tenths in 1..99) "${tenths / 10}.${tenths % 10}" else "${(tenths + 5) / 10}") + " MB"
}
/** "3 min", "♪ 42:00" or "▶ 19:37". */
fun lengthOf(a: Article) = a.media?.let { (if (it.isVideo) "▶ " else "♪ ") + clock(it.duration ?: 0.0) } ?: t("{n} min", "n" to a.minutes)

/** Capitals; Greek ones have no accents. */
fun capitals(text: String) = (if (text.any { it in 'Ͱ'..'Ͽ' }) stripAccents(text) else text).uppercase()

fun fold(text: String) = stripAccents(text).lowercase().replace('ς', 'σ')

private val LATIN = mapOf('α' to "a", 'β' to "v", 'γ' to "g", 'δ' to "d", 'ε' to "e", 'ζ' to "z", 'η' to "i", 'θ' to "th", 'ι' to "i", 'κ' to "k", 'λ' to "l", 'μ' to "m",
    'ν' to "n", 'ξ' to "x", 'ο' to "o", 'π' to "p", 'ρ' to "r", 'σ' to "s", 'τ' to "t", 'υ' to "y", 'φ' to "f", 'χ' to "ch", 'ψ' to "ps", 'ω' to "o")
/** So that a Greek name is also found when typed in Latin letters. */
fun latin(text: String) = fold(text).map { LATIN[it] ?: it.toString() }.joinToString("")
