package app.offlinepress

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.encodeToString

/**
 * What was read (public/js/sync.js): kept here until the server has it. Signed in, it's the account's, and the server
 * says what changed on its other devices. Without an account it's only counted.
 */
class Reads(private val api: Api, private val store: Store) {
    private val sending = Mutex()
    private val turn = Mutex() // one change of these at a time

    private suspend fun waiting(): Map<String, ReadMark> = store.meta("readsToSend")?.let { runCatching { json.decodeFromString<Map<String, ReadMark>>(it) }.getOrNull() } ?: emptyMap()
    private suspend fun keep(marks: Map<String, ReadMark>) = store.setMeta("readsToSend", if (marks.isEmpty()) null else json.encodeToString(marks))

    /** Whose the reads are now: [user]'s, or the device's. In turn. */
    private suspend fun of(user: String?) {
        val now = user ?: DEVICE; val was = store.meta("readsUser"); if (was == now) return
        // The first time, all that was read here before goes too: when isn't known, so as of when it came.
        if (was == null) keep(store.items().filter { it.read }.associate { it.id to ReadMark(true, it.article.fetchedAt.takeIf { at -> at > 0 } ?: now()) })
        // The device's become the account's. What an account read is its own.
        else if (was != DEVICE) keep(emptyMap())
        store.setMeta("readsSince", null); store.setMeta("readsUser", now)
    }

    suspend fun set(ids: Collection<String>, read: Boolean, user: String?) = turn.withLock {
        of(user); store.setRead(ids, read)
        val mark = ReadMark(read, now()); keep(waiting() + ids.associateWith { mark })
    }

    suspend fun send(user: String?) = sending.withLock { quietly {
        turn.withLock { of(user) }
        do {
            val list = waiting().entries.take(500).associate { it.toPair() }
            if (user == null && list.isEmpty()) break
            val got = api.reads(user, store.meta("readsSince")?.toLong() ?: 0, list)
            if (got?.user != user) break
            val left = turn.withLock {
                val wait = waiting().filter { (id, m) -> list[id] != m } // the rest, and those changed since
                val here = store.items().filter { i -> i.id !in wait && got?.reads?.get(i.id)?.let { (it != 0) != i.read } == true }
                for ((read, some) in here.groupBy { !it.read }) store.setRead(some.map { it.id }, read)
                if (here.isNotEmpty()) store.changes.value++ // the lists show it
                keep(wait); if (got != null) store.setMeta("readsSince", got.at.toString())
                wait.isNotEmpty()
            }
        } while (list.isNotEmpty() && left)
    } }
    private companion object { const val DEVICE = "device" }

    /** Another server: none of these are its. */
    suspend fun forget() { for (k in listOf("readsToSend", "readsSince", "readsUser")) store.setMeta(k, null) }

    /** Without a connection: next time. */
    private suspend fun quietly(block: suspend () -> Unit) { try { block() } catch (e: CancellationException) { throw e } catch (_: Exception) { } }
}
