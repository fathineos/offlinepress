package app.offlinepress

import androidx.compose.runtime.mutableStateMapOf
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** How far an episode chosen from a show's list is. */
data class Pick(val state: State, val position: Int = 0, val got: Long = 0, val size: Long = 0, val error: String? = null) {
    enum class State { WAITING, PREPARING, DOWNLOADING, FAILED }
    val going get() = state == State.PREPARING || state == State.DOWNLOADING
    val part get() = if (state == State.DOWNLOADING && size > 0) (got.toFloat() / size).coerceIn(0f, 1f) else null
    val text get() = when (state) {
        State.WAITING -> t("Waiting for a connection")
        State.PREPARING -> if (position > 1) t("The server is getting it ({n} ahead)…", "n" to position - 1) else t("The server is getting it…")
        State.DOWNLOADING -> t("Downloading… {done}", "done" to mb(got) + (if (size > 0) " / " + mb(size) else ""))
        State.FAILED -> t("Download failed: {error}", "error" to error)
    }
}

/**
 * Episodes chosen from a show's whole list (public/js/sync.js). The server gets the older ones first.
 * They are remembered until they're here, so a closed app goes on with them when it opens again.
 */
class Picks(private val scope: CoroutineScope, private val api: Api, private val store: Store, private val sync: Sync, private val platform: Platform) {
    val states = mutableStateMapOf<String, Pick>()
    private val lock = Mutex()
    private var job: Job? = null
    private var downloading: Pair<String, Job>? = null

    private suspend fun wanted() = store.list("picks")
    private suspend fun change(block: (List<String>) -> List<String>) = lock.withLock { store.setList("picks", block(wanted())) }

    /** Asked for while on mobile data: they may use it. */
    private val anyway = HashSet<String>()
    /** On mobile data the others wait for Wi-Fi, if episodes are only for it. */
    private suspend fun may(id: String) = id in anyway || platform.connection() != Connection.CELLULAR || !store.settings().wifiOnly

    fun pick(ids: List<String>) = scope.launch {
        if (platform.connection() == Connection.CELLULAR) anyway += ids
        for (id in ids) if (states[id]?.going != true) states[id] = Pick(Pick.State.PREPARING)
        change { (it + ids).distinct() }
        go()
    }
    /** Those no longer wanted stop; the ones already here stay. */
    fun drop(ids: List<String>) = scope.launch {
        change { it - ids.toSet() }
        ids.forEach { states.remove(it) }
        downloading?.takeIf { it.first in ids }?.second?.cancel()
    }
    suspend fun stop() { job?.cancelAndJoin(); change { emptyList() }; states.clear() }

    /** Goes on with what was left, by itself: on mobile data only if episodes may use it. */
    suspend fun resume() {
        if (job?.isActive == true) return
        val left = wanted()
        if (platform.connection() == Connection.OFFLINE) left.forEach { states[it] = Pick(Pick.State.WAITING) }
        else if (left.isNotEmpty()) go()
    }

    private fun go() {
        if (job?.isActive == true) return
        job = scope.launch {
            while (true) {
                val (free, held) = wanted().partition { may(it) }
                held.forEach { states[it] = Pick(Pick.State.WAITING) }
                val ids = free.take(500)
                if (ids.isEmpty()) break
                for (id in ids) if (states[id]?.going != true) states[id] = Pick(Pick.State.PREPARING)
                val answer = try { api.prepare(ids) } catch (e: CancellationException) { throw e } catch (_: Exception) {
                    // Next time there's a connection, or the app opens.
                    wanted().forEach { states[it] = Pick(Pick.State.WAITING) }
                    break
                }
                var later = false
                for (id in ids) {
                    if (id !in wanted()) continue // dropped meanwhile
                    val a = answer[id]
                    if (a?.state == "preparing") { states[id] = Pick(Pick.State.PREPARING, a.position); later = true }
                    else if (a?.state == "ready" && a.article != null) { if (may(id)) bring(a.article) }
                    else failed(id, a?.error ?: t("not available any more"))
                }
                if (later) delay(5000)
            }
        }
    }
    private suspend fun failed(id: String, why: String) { states[id] = Pick(Pick.State.FAILED, error = why); change { it - id } }

    private suspend fun bring(a: Article) {
        val settings = store.settings()
        val was = store.item(a.id)?.fileDeleted == true // listed without its file, as a star brought back
        val new = store.addPicked(a)
        if (new) scope.launch { runCatching { api.saved(listOf(a.id)) } }
        states[a.id] = Pick(Pick.State.DOWNLOADING, size = a.media?.size(settings.quality) ?: 0)
        val file = scope.async(Dispatchers.Default) {
            if (settings.downloadImages) a.image?.let { runCatching { sync.picture(it) } }
            ensureActive()
            sync.episode(Item(a), settings, { may(a.id) }) { got, size -> states[a.id]?.let { states[a.id] = it.copy(got = got, size = size) } }
        }
        downloading = a.id to file
        try {
            file.await()
            change { it - a.id }; states.remove(a.id)
        } catch (e: CancellationException) {
            file.cancel()
            // Not wanted after all: it isn't left behind without its file.
            withContext(NonCancellable) { runCatching { file.join() }; if (new) { store.delete(listOf(a.id)); store.collectGarbage() } else if (was) store.setFileDeleted(a.id, true) }
            states.remove(a.id)
            currentCoroutineContext().ensureActive() // only this one was dropped: on to the next
        } catch (e: Exception) {
            delay(1000) // the phone says a moment later that the connection went
            if (platform.connection() == Connection.OFFLINE || !may(a.id)) states[a.id] = Pick(Pick.State.WAITING) else failed(a.id, e.message ?: "?")
        }
        finally { downloading = null }
    }
}
