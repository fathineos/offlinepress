package app.offlinepress

import io.ktor.client.HttpClient
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.plugins.timeout
import io.ktor.client.request.*
import io.ktor.client.statement.*
import io.ktor.http.*
import io.ktor.utils.io.readAvailable
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import okio.*

class HttpError(val status: Int) : Exception("HTTP $status")

/** The server's API (see "API" in the README). [base]: its address, ending in "/". */
class Api(engine: io.ktor.client.engine.HttpClientEngineFactory<*>, private val store: Store, /** How long a line may say nothing, in ms. */ patience: Long = 45_000) {
    private val http = HttpClient(engine) {
        expectSuccess = false
        followRedirects = true
        install(HttpTimeout) { connectTimeoutMillis = 15_000; requestTimeoutMillis = 60_000; socketTimeoutMillis = patience }
    }
    var base: String = ""

    fun url(path: String) = if (path.startsWith("http://") || path.startsWith("https://")) path else base + path.trimStart('/')

    private suspend fun HttpRequestBuilder.common(path: String, device: Boolean) {
        url(this@Api.url(path))
        header(HttpHeaders.UserAgent, "OfflinePress-app")
        if (path.startsWith("http")) return // another server: neither who nor what this is
        if (device) header("x-op-device", store.deviceId())
        store.meta("session")?.let { header(HttpHeaders.Cookie, "op_session=$it") }
    }

    private suspend fun HttpResponse.text(): String {
        headers.getAll(HttpHeaders.SetCookie)?.firstOrNull { it.startsWith("op_session=") }?.let {
            store.setMeta("session", it.substringAfter('=').substringBefore(';').ifEmpty { null })
        }
        val body = bodyAsText()
        if (status.value !in 200..299) throw HttpError(status.value)
        return body
    }

    private suspend fun get(path: String, device: Boolean = true) = http.get { common(path, device) }.text()
    private suspend fun post(path: String, body: JsonElement, device: Boolean = true) = http.post {
        common(path, device); contentType(ContentType.Application.Json); setBody(body.toString())
    }.text()

    /** Is there an OfflinePress server at [address]? Its catalog, or an error. */
    suspend fun tryServer(address: String): SitesAnswer = json.decodeFromString(http.get { url(address + "api/sites") }.also { if (it.status.value != 200) throw HttpError(it.status.value) }.bodyAsText())

    /** A page that isn't the server's: it isn't told who or what this is. */
    suspend fun page(address: String): String = http.get { url(address); header(HttpHeaders.UserAgent, "OfflinePress-app") }.also { if (it.status.value != 200) throw HttpError(it.status.value) }.bodyAsText()

    suspend fun sites(): SitesAnswer = json.decodeFromString(get("api/sites"))

    suspend fun batch(cursors: Map<String, Long>): BatchAnswer =
        json.decodeFromString(post("api/articles/batch", buildJsonObject { putJsonObject("sites") { cursors.forEach { (k, v) -> put(k, v) } } }))

    suspend fun turn(op: String): TurnAnswer = json.decodeFromString(post("api/sync", buildJsonObject { put("op", op) }))

    suspend fun saved(ids: List<String>) { post("api/downloads", buildJsonObject { putJsonArray("ids") { ids.forEach { add(it) } } }) }

    suspend fun search(q: String): SearchAnswer = json.decodeFromString(get("api/search?q=" + q.encodeURLParameter(), device = false))

    /** The sources about it, and their latest. */
    suspend fun about(topic: String): SearchAnswer = json.decodeFromString(get("api/search?topic=" + topic.encodeURLParameter(), device = false))
    suspend fun article(id: String): Article = json.decodeFromString<ArticleAnswer>(get("api/article?id=$id", device = false)).article
    suspend fun episode(id: String): Article = json.decodeFromString<ArticleAnswer>(get("api/episode?id=$id", device = false)).article

    /** Asks the server to try the whole of a limited-access article. */
    suspend fun whole(id: String): WholeAnswer = json.decodeFromString(http.post {
        common("api/article/full?id=$id", false); timeout { requestTimeoutMillis = 180_000; socketTimeoutMillis = 180_000 }
    }.text())

    /** About how much a sync of each source brings with these settings, in bytes. */
    suspend fun storage(s: Settings, sites: List<String>): StorageAnswer = json.decodeFromString(post("api/storage", buildJsonObject {
        putJsonArray("sites") { sites.forEach { add(it) } }
        put("quality", s.quality); put("images", s.downloadImages); put("inlineImageDays", s.inlineImageDays); put("keepDays", s.keepDays); put("keepEpisodes", s.keepEpisodes); put("keepVideos", s.keepVideos)
    }, device = false))

    /** Signed in, the answer has the account's votes from all its devices; else null. */
    suspend fun vote(votes: Map<String, Vote>): VotesAnswer? = post("api/votes", buildJsonObject {
        putJsonArray("votes") { votes.forEach { (id, v) -> addJsonObject { put("id", id); put("vote", v.vote); put("ago", if (v.at > 0) maxOf(0, now() - v.at) else 0) } } }
    }).takeIf { it.isNotBlank() }?.let { json.decodeFromString(it) }
    /**
     * [name], "reads" or "stars": what was marked here; the answer: what changed on the account's devices since [since].
     * [user]: whose they are; null: not signed in, reads only to be counted, and no answer.
     */
    suspend fun marks(name: String, field: String, user: String?, since: Long, marks: Map<String, Mark>): MarksAnswer? = post("api/$name", buildJsonObject {
        put("user", user); put("since", since)
        putJsonArray(name) { marks.forEach { (id, m) -> addJsonObject { put("id", id); put(field, m.on); put("ago", maxOf(0, now() - m.at)) } } }
    }).ifEmpty { null }?.let { json.decodeFromString(it) }

    /** The sources that are on here, for the account's other devices. */
    suspend fun mySources(user: String, sites: List<String>, kind: String = "android") { post("api/my-sources", buildJsonObject { put("user", user); put("kind", kind); putJsonArray("sites") { sites.forEach { add(it) } } }) }
    suspend fun restorable(): RestoreAnswer = json.decodeFromString(get("api/restore"))
    /** Articles the account starred, whole; 25 at a time. */
    suspend fun starred(ids: List<String>): StarredAnswer = json.decodeFromString(post("api/stars/articles", buildJsonObject { putJsonArray("ids") { ids.forEach { add(it) } } }))
    suspend fun recommended(): List<Recommended> = json.decodeFromString<RecommendedAnswer>(get("api/recommended", device = false)).items

    /** Every episode a show has; `listing` while the server is still reading them. */
    suspend fun episodes(site: String): EpisodesAnswer = json.decodeFromString(get("api/episodes?site=" + site.encodeURLParameter(), device = false))
    /** Asks for these episodes: the ready ones come whole, the server gets the others first. */
    suspend fun prepare(ids: List<String>): Map<String, Prepared> = json.decodeFromString<PrepareAnswer>(post("api/episodes/prepare", buildJsonObject { putJsonArray("ids") { ids.forEach { add(it) } } })).states

    suspend fun addSource(link: String, ignoreRobots: Boolean): AddAnswer {
        val r = http.post {
            common("api/sources", true); contentType(ContentType.Application.Json)
            timeout { requestTimeoutMillis = 180_000; socketTimeoutMillis = 180_000 } // it looks for the feed meanwhile
            setBody(buildJsonObject { put("url", link); if (ignoreRobots) put("ignoreRobots", true) }.toString())
        }
        return json.decodeFromString(r.bodyAsText())
    }
    suspend fun removeSource(id: String) { http.delete { common("api/sources/$id", true) }.text() }
    suspend fun cancelRequest(id: String) { http.delete { common("api/sources/requests/$id", true) }.text() }

    suspend fun me(): MeAnswer = json.decodeFromString(get("api/me"))
    suspend fun idea(idea: Idea, app: String?) { post("api/ideas", buildJsonObject { put("id", idea.id); put("text", idea.text); app?.let { put("app", it) } }) }
    suspend fun login(email: String, lang: String) = answer("api/login", buildJsonObject { put("email", email); put("lang", lang) })
    suspend fun verify(id: String, code: String) = answer("api/login/verify", buildJsonObject { put("id", id); put("code", code) })
    suspend fun logout() { post("api/logout", buildJsonObject { }); store.setMeta("session", null) }

    /** Sign-in answers say what went wrong in their body, whatever their status. */
    private suspend fun answer(path: String, body: JsonElement): LoginAnswer {
        val r = http.post { common(path, true); contentType(ContentType.Application.Json); setBody(body.toString()) }
        val text = try { r.text() } catch (e: HttpError) { r.bodyAsText() }
        return json.decodeFromString(text)
    }

    /**
     * Download [path] to [to]. It is written beside it first, so half a file never passes for a whole
     * one; with [resume], a download cut off goes on from where it stopped. Returns the bytes received now.
     */
    suspend fun download(path: String, to: Path, resume: Boolean = false, onBytes: (got: Long, total: Long) -> Unit = { _, _ -> }): Long = withContext(Dispatchers.IO) {
        val fs = FileSystem.SYSTEM
        val part = to.parent!! / (to.name + "." + path.substringAfter("?q=", "high") + ".part")
        fs.createDirectories(to.parent!!)
        if (!resume) fs.delete(part)
        val have = fs.metadataOrNull(part)?.size ?: 0
        http.prepareGet {
            common(path, true)
            timeout { requestTimeoutMillis = 6 * 3600_000L }
            if (have > 0) header(HttpHeaders.Range, "bytes=$have-")
        }.execute { r ->
            if (r.status.value == 416) { fs.delete(part); throw HttpError(416) }
            if (r.status.value !in 200..299) throw HttpError(r.status.value)
            val from = if (r.status.value == 206) have else 0L
            val total = r.contentLength()?.let { it + from } ?: 0
            var got = from
            val sink = (if (from > 0) fs.appendingSink(part) else fs.sink(part)).buffer()
            try {
                val body = r.bodyAsChannel(); val buf = ByteArray(64 * 1024)
                while (true) {
                    val n = body.readAvailable(buf, 0, buf.size)
                    if (n < 0) break
                    sink.write(buf, 0, n); got += n; onBytes(got, total)
                }
            } finally { sink.close() }
            if (total > 0 && got != total) throw IOException("incomplete: $got of $total")
            fs.atomicMove(part, to)
            got - from
        }
    }
}
