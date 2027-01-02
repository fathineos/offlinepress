package app.offlinepress

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.encodeToString

/**
 * What was read, or starred (public/js/sync.js, shared()): kept here until the server has it. Signed in, it's the account's,
 * and the server says what changed on its other devices. Without an account reads are only counted, and stars wait here.
 */
class Marks private constructor(private val api: Api, private val store: Store, private val name: String, private val field: String, private val anyone: Boolean, private val on: (Item) -> Boolean) {
    private val sending = Mutex()
    private val turn = Mutex() // one change of these at a time
    private val toSend = name + "ToSend"; private val since = name + "Since"; private val whose = name + "User"

    private suspend fun waiting(): Map<String, Mark> = store.meta(toSend)?.let { runCatching { json.decodeFromString<Map<String, Mark>>(it) }.getOrNull() } ?: emptyMap()
    private suspend fun keep(marks: Map<String, Mark>) = store.setMeta(toSend, if (marks.isEmpty()) null else json.encodeToString(marks))

    /** Whose they are now: [user]'s, or the device's. In turn. */
    private suspend fun of(user: String?) {
        val now = user ?: DEVICE; val was = store.meta(whose); if (was == now) return
        // The first time, all that was marked here before goes too: when isn't known, so as of when it came.
        if (was == null) keep(store.items().filter(on).associate { it.id to Mark(true, it.article.fetchedAt.takeIf { at -> at > 0 } ?: now()) })
        // The device's become the account's. What an account marked is its own.
        else if (was != DEVICE) keep(emptyMap())
        store.setMeta(since, null); store.setMeta(whose, now)
    }

    suspend fun set(ids: Collection<String>, on: Boolean, user: String?) = turn.withLock {
        of(user); store.mark(field, ids, on)
        val mark = Mark(on, now()); keep(waiting() + ids.associateWith { mark })
    }

    suspend fun send(user: String?) = sending.withLock { quietly {
        turn.withLock { of(user) }
        if (user == null && !anyone) return@quietly
        do {
            val list = waiting().entries.take(500).associate { it.toPair() }
            if (user == null && list.isEmpty()) break
            val got = api.marks(name, field, user, store.meta(since)?.toLong() ?: 0, list)
            if (got?.user != user) break
            val left = turn.withLock {
                val wait = waiting().filter { (id, m) -> list[id] != m } // the rest, and those changed since
                val here = store.items().filter { i -> i.id !in wait && got?.of(name)?.get(i.id)?.let { (it != 0) != on(i) } == true }
                for ((mark, some) in here.groupBy { !on(it) }) store.mark(field, some.map { it.id }, mark)
                if (here.isNotEmpty()) store.changes.value++ // the lists show it
                keep(wait); if (got != null) store.setMeta(since, got.at.toString())
                wait.isNotEmpty()
            }
        } while (list.isNotEmpty() && left)
    } }

    /** Another server: none of these are its. */
    suspend fun forget() { for (k in listOf(toSend, since, whose)) store.setMeta(k, null) }

    /** Without a connection: next time. */
    private suspend fun quietly(block: suspend () -> Unit) { try { block() } catch (e: CancellationException) { throw e } catch (_: Exception) { } }

    companion object {
        private const val DEVICE = "device"
        fun reads(api: Api, store: Store) = Marks(api, store, "reads", "read", true) { it.read }
        fun stars(api: Api, store: Store) = Marks(api, store, "stars", "starred", false) { it.starred }
    }
}
