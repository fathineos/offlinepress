package app.offlinepress

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

val json = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true; encodeDefaults = true }

/** "GR" → "🇬🇷" */
fun flag(land: String) = land.map { l -> "\uD83C" + ('\uDDE6' + (l - 'A')) }.joinToString("")

/** A source, as GET /api/sites lists it. */
/** A topic, with its names from the server: a new one needs no new app. */
@Serializable data class Topic(val id: String, val en: String = "", val el: String = "") {
    fun tag(language: String) = "#" + ((if (language == "el") el else en).ifEmpty { en }.ifEmpty { id })
    private val names get() = listOf(en, el).filter { it.isNotEmpty() }.map(::latin)
    fun starts(typed: String) = names.any { it.startsWith(typed) }
    fun isNamed(typed: String) = typed in names
}
/** What these are about, by the one most are, each with how many. */
fun topicsOf(sites: List<Site>): List<Pair<Topic, Int>> = sites.flatMap { it.topics }.groupBy { it.id }.values.map { it.first() to it.size }.sortedByDescending { it.second }
/** The topic that is what was typed, "#science"; null when it's something else. */
fun topicTyped(text: String, sites: List<Site>): Topic? = text.trim().takeIf { it.length > 1 && it[0] == '#' }?.let { w -> topicsOf(sites).firstOrNull { it.first.isNamed(latin(w.drop(1))) }?.first }
/** Those that start with what was typed, with or without its #. */
fun topicsLike(text: String, sites: List<Site>): List<Pair<Topic, Int>> {
    val tag = text.trim().startsWith("#"); val w = latin(text.trim().removePrefix("#"))
    return if (w.length < (if (tag) 1 else 3)) emptyList() else topicsOf(sites).filter { it.first.starts(w) }
}
/** The sources about what was typed, a topic or the start of some. */
fun aboutIt(text: String, sites: List<Site>): Set<String> {
    val ids = (topicTyped(text, sites)?.let { listOf(it.id) } ?: topicsLike(text, sites).map { it.first.id }).toSet()
    return sites.filter { s -> s.topics.any { it.id in ids } }.mapTo(HashSet()) { it.id }
}

@Serializable
data class Site(
    val id: String, val name: String, val short: String? = null, val description: String? = null,
    val country: String? = null, val url: String = "", val lang: String? = null, val keepDays: Int? = null,
    val kind: String = "news", val articles: Int = 0, val listed: Int = 0, val logo: String? = null,
    val custom: Boolean = false, val limited: Boolean = false, val importing: Boolean = false, val lastError: String? = null,
    /** What it's about, as the admin chose. */ val topics: List<Topic> = emptyList(),
) {
    val isShow get() = kind == "podcast" || kind == "video"
    val label get() = short ?: name
    /** "GR", when known. */
    val land get() = country?.uppercase()?.takeIf { it.length == 2 && it.all { l -> l in 'A'..'Z' } }
    /** "🇬🇷 The name": its country's flag first, when known. */
    val flagged get() = (land?.let { flag(it) + " " } ?: "") + name
    /** "example.com" */
    val host get() = url.substringAfter("://").substringBefore('/').removePrefix("www.")
}

@Serializable
data class Media(
    val url: String? = null, val type: String = "", val bytes: Long? = null,
    /** Null for a quality the server hasn't made yet. */ val sizes: Map<String, Long?>? = null,
    val duration: Double? = null, val streamUrl: String? = null,
) {
    val isVideo get() = type.startsWith("video")
    fun size(quality: String): Long = sizes?.get(quality)?.takeIf { quality != "high" } ?: bytes ?: 0
}

/** An article or episode as the server sends it. */
@Serializable
data class Article(
    val id: String, val siteId: String, val title: String = "", val slug: String? = null, val url: String? = null,
    val byline: String? = null, val excerpt: String? = null, val content: String? = null, val image: String? = null,
    val lang: String? = null, val wordCount: Int? = null, val publishedAt: Long = 0, val fetchedAt: Long = 0, val media: Media? = null,
    /** A starred episode brought back, that the server only lists: it gets it first, when asked for. */ val later: Boolean = false,
) {
    val kind get() = when { media == null -> "news"; media.isVideo -> "video"; else -> "podcast" }
    val minutes get() = maxOf(1, ((wordCount ?: 0) + 100) / 200)
}

/** What this device knows about a stored article. */
data class Item(
    val article: Article, val read: Boolean = false, val starred: Boolean = false, val finished: Boolean = false,
    /** Its file was deleted once finished: syncs don't bring it again. */
    val fileDeleted: Boolean = false, val position: Double = 0.0,
    /** Chosen from its show's list: it stays until removed by hand. */
    val picked: Boolean = false,
    /** From a source with limited access: its whole text is here, and when it was last tried. */
    val whole: Boolean = false, val wholeTried: Long = 0,
) { val id get() = article.id }

@Serializable
data class Settings(
    val sites: List<String> = emptyList(),
    val wifiOnly: Boolean = true, val downloadMedia: Boolean = true, val lowImagesOnCellular: Boolean = true,
    val keepDays: Int = 7, val keepEpisodes: Int = 2, val keepVideos: Int = 2, val deleteFinished: Boolean = true,
    val quality: String = "medium", val inlineImageDays: Int = 2, /** Off: syncs bring no pictures; an article's load when asked for. */ val downloadImages: Boolean = true,
    /** Hours between syncs by itself; 0: only by hand. */ val syncEvery: Int = 0,
    val fontScale: Float = 1f, val theme: String = "auto", val language: String = "auto",
    /** No numbers on the home page. */ val stressFree: Boolean = false,
) { fun keepOf(kind: String) = if (kind == "video") keepVideos else keepEpisodes }

@Serializable data class SitesAnswer(val sites: List<Site> = emptyList(), val moved: Map<String, String> = emptyMap())
@Serializable data class BatchPage(val articles: List<Article> = emptyList(), val more: Boolean = false, val cursor: Long = 0, val error: String? = null)
@Serializable data class BatchAnswer(val sites: Map<String, BatchPage> = emptyMap(), /** Those read, or starred, on another device of the account. */ val read: Set<String> = emptySet(), val starred: Set<String> = emptySet())
@Serializable data class TurnAnswer(val state: String = "", val position: Int = 0, val waitSeconds: Int? = null)
@Serializable data class SearchAnswer(val sites: List<String> = emptyList(), val articles: List<Article> = emptyList(), val episodes: List<Article> = emptyList())
@Serializable data class ArticleAnswer(val article: Article)
@Serializable data class User(val id: String, val admin: Boolean = false)
@Serializable data class MeAnswer(val signIn: Boolean = false, val user: User? = null, val requests: List<Request> = emptyList(), val sourceMax: Int? = null, val backup: BackupTrouble? = null, /** It takes suggestions for the app. */ val ideas: Boolean = false)
/** A suggestion being written. The server knows by the [id] one it has already. */
@Serializable data class Idea(val id: String, val text: String)
/** For the admin: when the last backup failed ([at]) and why, or with neither, that none has worked since [good]. */
@Serializable data class BackupTrouble(val at: Long? = null, val error: String = "", val good: Long? = null)
/** A link someone asked for, that the server couldn't add by itself: "pending", "added" or "declined". */
@Serializable data class Request(val id: String, val input: String = "", val status: String = "", @SerialName("source_id") val source: String? = null, val name: String? = null, val note: String? = null)
/** What became of a link: the source it is now, or an error (and the request that waits for the admin). */
@Serializable data class AddAnswer(val source: String? = null, val name: String = "", val builtin: Boolean = false, val limited: Boolean = false, val error: String? = null, val request: String? = null, val max: Int = 0)

/** 1 for 👍, -1 for 👎, 0 taken back (until the server knows). */
@Serializable data class Vote(val vote: Int, val at: Long = 0, val sent: Boolean = false)
/** Read or not, starred or not, since [at]. */
@Serializable data class Mark(@SerialName("read") val on: Boolean, val at: Long)
@Serializable data class MarksAnswer(val user: String, val at: Long, val reads: Map<String, Int> = emptyMap(), val stars: Map<String, Int> = emptyMap()) { fun of(name: String) = if (name == "stars") stars else reads }
/** What the account can bring back here: the sources its other devices have on ([Restorable.gone]: how many aren't offered any more), and all it starred. */
@Serializable data class RestoreAnswer(val lists: List<Restorable> = emptyList(), val stars: List<String> = emptyList())
@Serializable data class Restorable(val kind: String = "web", val at: Long = 0, val sites: List<String> = emptyList(), val gone: Int = 0)
@Serializable data class StarredAnswer(val articles: List<Article> = emptyList(), val gone: List<String> = emptyList())
@Serializable data class VotesAnswer(val user: String, val votes: Map<String, Int> = emptyMap())
@Serializable data class Recommended(val id: String, val up: Int = 0, val down: Int = 0)
@Serializable data class RecommendedAnswer(val items: List<Recommended> = emptyList())

/** The whole of a limited-access article: "full" (with it), "blocked", "later" (a limit) or "no". */
@Serializable data class WholeAnswer(val state: String = "", val article: Article? = null)

/** An episode in a show's whole list. */
@Serializable data class Episode(val id: String, val title: String = "", val publishedAt: Long? = null, val duration: Double? = null, val bytes: Long? = null, val stored: Boolean = false)
@Serializable data class EpisodesAnswer(val episodes: List<Episode> = emptyList(), val listing: Boolean = false)
/** "ready" (with the article), "preparing", "failed" or "unknown". */
@Serializable data class Prepared(val state: String = "", val position: Int = 0, val article: Article? = null, val error: String? = null)
@Serializable data class PrepareAnswer(val states: Map<String, Prepared> = emptyMap())
@Serializable data class StorageAnswer(val sizes: Map<String, Long> = emptyMap())
@Serializable data class LoginAnswer(val ok: Boolean = false, val id: String? = null, val error: String? = null, val retryAfter: Int? = null, val triesLeft: Int? = null)
/** A code is on its way to this address. */
@Serializable data class PendingLogin(val id: String, val email: String, val at: Long)
