package app.offlinepress

import io.ktor.client.network.sockets.ConnectTimeoutException
import io.ktor.client.network.sockets.SocketTimeoutException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.io.IOException
import kotlin.concurrent.atomics.AtomicInt
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.concurrent.atomics.incrementAndFetch

/** How far a sync is. */
data class Progress(val phase: String, val done: Int = 0, val total: Int = 0, val bytes: Long = 0, val size: Long = 0, val title: String = "", val wait: Int? = null) {
    /** How much of this step is done, 0 to 1. */
    val part: Float? get() = when { phase == "queued" -> null; phase == "media" && size > 0 -> bytes.toFloat() / size; total > 0 -> done.toFloat() / total; else -> null }?.coerceIn(0f, 1f)
}
data class SyncResult(val added: Int = 0, val media: Int = 0, val mediaSkipped: Int = 0, val errors: List<String> = emptyList())

const val DAY = 86_400_000L

/**
 * Brings new articles, their pictures and episodes, and clears old ones, by the web app's rules
 * (public/js/sync.js). It only ever runs when asked: a button, or a source just added.
 */
class Sync(private val api: Api, private val store: Store, private val platform: Platform) {
    val progress = MutableStateFlow<Progress?>(null)

    /** [only]: just these sources (newly added); the clean-up and "last synced" wait for a full sync. */
    suspend fun run(only: Set<String>? = null): SyncResult = coroutineScope {
        progress.value = Progress("articles")
        var completed = false
        var beat: Job? = null
        try {
            waitTurn()
            beat = launch { while (true) { delay(15_000); runCatching { api.turn("beat") } } }
            sync(only).also { completed = true }
        } finally {
            beat?.cancel()
            if (!completed) progress.value = null // stopped: at once
            // Let the next device in, also when this sync was stopped.
            withContext(NonCancellable) { withTimeoutOrNull(if (completed) 2000 else 5000) { runCatching { api.turn(if (completed) "done" else "leave") } } }
            progress.value = null
        }
    }

    /** One device syncs at a time: wait in line. A server without a line: just go. */
    private suspend fun waitTurn() {
        while (true) {
            val t = try { api.turn("join") } catch (e: CancellationException) { throw e } catch (e: Exception) { return }
            if (t.state != "queued") return
            progress.value = Progress("queued", done = t.position, wait = t.waitSeconds)
            delay(4000)
        }
    }

    /** A connection that broke, as when the phone goes from Wi-Fi to mobile data: tried once more, if there still is one (and [may]). */
    private suspend fun <T> steady(may: suspend () -> Boolean = { true }, block: suspend () -> T): T = try { block() } catch (e: IOException) {
        if (e is SocketTimeoutException || e is ConnectTimeoutException) throw e // waited long enough
        delay(1500)
        if (platform.connection() == Connection.OFFLINE || !may()) throw e
        block()
    }

    private suspend fun sync(onlyThese: Set<String>?): SyncResult {
        var settings = store.settings()
        var only = onlyThese
        val errors = ArrayList<String>(); var missed = false // a source didn't answer

        // The catalog. A source that became another is swapped; one no longer offered is turned off.
        val answer = steady { api.sites() }
        store.saveCatalog(answer.sites)
        val offered = answer.sites.associateBy { it.id }
        val mine = settings.sites.map { answer.moved[it] ?: it }.distinct().filter { it in offered }
        only = only?.map { answer.moved[it] ?: it }?.toSet()
        if (only != null && only.containsAll(mine)) only = null // that's all of them: a full sync
        if (mine != settings.sites) { settings = settings.copy(sites = mine); store.saveSettings(settings) }
        val sites = mine.filter { only == null || it in only }.mapNotNull { offered[it] }

        // News: from where the last sync stopped. Shows: always their newest few.
        val oldest = now() - settings.keepDays * DAY
        var ask = sites.associate { it.id to if (it.isShow) 0L else maxOf(store.meta("cursor:${it.id}")?.toLong() ?: 0, oldest) }
        var added = 0
        var done = 0
        while (ask.isNotEmpty()) {
            progress.value = Progress("articles", done, sites.size)
            val answered = steady { api.batch(ask) }; val pages = answered.sites
            val again = HashMap<String, Long>()
            for ((id, page) in pages) {
                val site = offered[id] ?: continue
                if (page.error != null) { errors += "${site.name}: ${page.error}"; missed = true; done++; continue }
                val list = if (site.isShow) page.articles.sortedByDescending { it.publishedAt }.take(settings.keepOf(site.kind)) else page.articles
                val new = store.add(list, answered.read, answered.starred)
                added += new.size
                if (new.isNotEmpty()) runCatching { api.saved(new.map { it.id }) }.onFailure { if (it is CancellationException) throw it }
                if (site.isShow) { if (page.more && page.articles.isEmpty()) again[id] = 0 else done++ }
                else { store.setMeta("cursor:$id", page.cursor.toString()); if (page.more) /* also when its turn never came: the answer was full */ again[id] = page.cursor else done++ }
            }
            ask = again
        }

        // Off: they stay marked as without pictures, for a sync after it's on again.
        if (settings.downloadImages) {
            val from = sites.mapTo(HashSet()) { it.id }
            // A full one: also those of starred articles brought back, whose source may be off.
            val stars = if (only == null) store.items().filter { it.starred }.mapTo(HashSet()) { it.id } else emptySet()
            pictures(settings) { it.siteId in from || it.id in stars }
        }
        logos(answer.sites)

        var media = 0; var skipped = 0
        if (settings.downloadMedia) {
            val pending = store.items().filter { it.article.siteId in sites.map { s -> s.id } && it.article.media?.url != null && !it.fileDeleted && !store.has(it.article.media.url) }
            val waits = { settings.wifiOnly && platform.connection() == Connection.CELLULAR }
            for ((i, item) in pending.withIndex()) {
                // Asked before each one: Wi-Fi may be gone since the last.
                if (waits()) { skipped = pending.size - i; break }
                try {
                    episode(item, settings, { !waits() }) { got, total -> progress.value = Progress("media", i, pending.size, got, total, item.article.title) }
                    media++
                } catch (e: CancellationException) { throw e } catch (e: Exception) {
                    if (waits()) { skipped = pending.size - i; break }
                    if (platform.connection() == Connection.OFFLINE) throw e // no use in trying the others
                    errors += "${item.article.title}: ${e.message}"
                }
            }
        }

        if (only == null) {
            progress.value = Progress("cleanup")
            prune(settings)
            store.collectGarbage()
            val good = store.goodSync(); val now = now() // an episode that failed is tried again next time: still a good one
            store.setMeta("lastSync", now.toString()); store.setMeta("goodSync", (if (missed) good ?: 0 else now).toString())
        }
        return SyncResult(added, media, skipped, errors)
    }

    /** One episode's file, at the quality set. A download cut off goes on from there: at once, if there's a connection it [may] use. */
    suspend fun episode(item: Item, settings: Settings, may: suspend () -> Boolean = { true }, onBytes: (Long, Long) -> Unit = { _, _ -> }) {
        val m = item.article.media ?: return
        val url = m.url ?: return
        onBytes(0, m.size(settings.quality))
        // Asked for from two places (a sync, and by hand): the second one waits, and finds it here.
        files.withLock { busy.getOrPut(url) { Mutex() } }.withLock {
            if (!store.has(url)) steady(may) { api.download(withQuality(url, settings.quality), store.file(url), resume = true) { got, total -> onBytes(got, if (total > 0) total else m.size(settings.quality)) } }
        }
        store.changes.value++
    }

    private val files = Mutex()
    private val busy = HashMap<String, Mutex>()

    private fun withQuality(url: String, q: String) = if (q == "high") url else "$url?q=$q"
    private fun imageQuality(s: Settings) = if (s.lowImagesOnCellular && platform.connection() == Connection.CELLULAR) "low" else s.quality

    /** Pictures of recent articles, and the main one of older ones; also those a stopped sync left behind. */
    @OptIn(ExperimentalAtomicApi::class)
    private suspend fun pictures(settings: Settings, quiet: Boolean = false, of: (Article) -> Boolean) = coroutineScope {
        val recent = now() - settings.inlineImageDays * DAY
        val articles = store.withoutPictures().filter(of)
        val wanted = articles.flatMap { if (settings.inlineImageDays == 0 || it.publishedAt >= recent) picturesOf(it) else listOfNotNull(it.image) }
            .distinct().filter { !store.has(it) }
        val done = AtomicInt(0)
        val atOnce = Semaphore(12)
        val here = MutableStateFlow<Set<String>>(emptySet()); val lost = MutableStateFlow<IOException?>(null)
        wanted.map { path ->
            launch {
                atOnce.withPermit {
                    if (lost.value != null) return@launch
                    try { steady { api.download(withQuality(path, imageQuality(settings)), store.file(path)) } }
                    catch (_: HttpError) { /* the server hasn't got it: that doesn't stop the rest */ }
                    catch (e: IOException) { lost.value = e; return@launch }
                    here.update { it + path }
                    if (!quiet) progress.value = Progress("images", done.incrementAndFetch(), wanted.size)
                }
            }
        }.joinAll()
        // Connection lost: the articles that miss some are left for the next sync.
        val missing = if (lost.value == null) emptySet() else wanted.toSet() - here.value
        store.picturesDone(articles.filter { a -> missing.isEmpty() || picturesOf(a).none { it in missing } }.map { it.id })
        if (wanted.isNotEmpty()) store.changes.value++
        lost.value?.let { throw it }
    }

    /**
     * Starred articles brought back, as read, with their pictures. Episodes come without their file: it's downloaded when
     * asked for. What was saved before a lost connection stays. How many came, and how many the server hasn't got any more.
     */
    suspend fun restoreStars(ids: List<String>, onProgress: (Int) -> Unit = {}): Pair<Int, Int> {
        val all = ids.toSet(); val settings = store.settings(); var added = 0; var gone = 0; var done = 0
        for (some in ids.chunked(25)) {
            val got = steady { api.starred(some) }
            val new = store.add(got.articles, all, all, noFiles = true).mapTo(HashSet()) { it.id }
            added += new.size; gone += got.gone.size
            // Those that don't come now: the next sync.
            if (settings.downloadImages && new.isNotEmpty()) try { pictures(settings, quiet = true) { it.id in new } } catch (_: IOException) { }
            done += some.size; onProgress(done)
        }
        return added to gone
    }

    /** A picture inside an older article, when it's opened with a connection. */
    suspend fun picture(path: String) { if (!store.has(path)) api.download(withQuality(path, imageQuality(store.settings())), store.file(path)) }

    /** Goes up with every source's icon that comes. */
    val logosCame = MutableStateFlow(0)
    private val fetchingLogos = Mutex()
    /** The sources' icons not here yet; an icon's address changes when the picture does. One that fails is asked for the next time. */
    suspend fun logos(sites: List<Site>) {
        if (!fetchingLogos.tryLock()) return // under way
        try {
            val atOnce = Semaphore(6)
            coroutineScope {
                for (logo in sites.mapNotNull { it.logo }) launch {
                    atOnce.withPermit {
                        val key = "logo:" + logo.substringBefore('?')
                        if (store.has(logo) && store.meta(key) == logo) return@withPermit
                        try { api.download(logo, store.file(logo)); store.setMeta(key, logo); logosCame.update { it + 1 } } catch (e: CancellationException) { throw e } catch (_: Exception) { }
                    }
                }
            }
        } finally { fetchingLogos.unlock() }
    }

    /** What's past its time goes, and what belongs to sources turned off. Starred ones stay. */
    suspend fun prune(settings: Settings): Int {
        val sites = store.catalog().associateBy { it.id }
        val items = store.items().filter { !it.starred && !it.picked }
        val kept = store.recommended().mapTo(HashSet()) { it.id } // they stay while they're recommended
        val old = items.filter { i ->
            val a = i.article
            a.siteId !in settings.sites || (a.media == null && a.id !in kept && a.fetchedAt < now() - maxOf(settings.keepDays, sites[a.siteId]?.keepDays ?: 0) * DAY)
        }
        val extra = items.filter { it.article.media != null }.groupBy { it.article.siteId }.flatMap { (_, l) ->
            l.sortedByDescending { it.article.publishedAt }.drop(settings.keepOf(l.first().article.kind)).filter { it.id !in kept }
        }
        val gone = (old + extra).mapTo(HashSet()) { it.id }
        store.delete(gone)
        return gone.size
    }

    /** Files of episodes played to the end. The episode stays listed. */
    suspend fun deleteFinished(except: String?): Int {
        val gone = store.items().filter { it.finished && !it.fileDeleted && !it.starred && it.id != except && it.article.media?.url != null }
        for (i in gone) { store.setFileDeleted(i.id, true); store.deleteFile(i.article.media!!.url!!) }
        return gone.size
    }
}
