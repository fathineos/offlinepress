package app.offlinepress

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.encodeToString

/**
 * What was read, for the account's other devices (public/js/sync.js): kept here until the server has it, which
 * then says what changed on the others. Without an account nothing is kept or sent.
 */
class Reads(private val api: Api, private val store: Store) {
    private val sending = Mutex()
    private val turn = Mutex() // one change of these at a time

    private suspend fun waiting(): Map<String, ReadMark> = store.meta("readsToSend")?.let { runCatching { json.decodeFromString<Map<String, ReadMark>>(it) }.getOrNull() } ?: emptyMap()
    private suspend fun keep(marks: Map<String, ReadMark>) = store.setMeta("readsToSend", if (marks.isEmpty()) null else json.encodeToString(marks))

    suspend fun set(ids: Collection<String>, read: Boolean) = turn.withLock {
        store.setRead(ids, read)
        if (store.meta("readsUser") != null) { val mark = ReadMark(read, now()); keep(waiting() + ids.associateWith { mark }) }
    }

    suspend fun send(user: String?) { if (user != null) sending.withLock { quietly {
        turn.withLock {
            val was = store.meta("readsUser")
            if (was != user) {
                // The first time, all that was read here before goes too. What another account read is its own.
                val mark = ReadMark(true, now())
                keep(if (was == null) store.items().filter { it.read }.associate { it.id to mark } else emptyMap())
                store.setMeta("readsSince", null); store.setMeta("readsUser", user)
            }
        }
        do {
            val list = waiting().entries.take(500).associate { it.toPair() }
            val got = api.reads(store.meta("readsSince")?.toLong() ?: 0, list)
            if (got.user != user) break // someone else signed in meanwhile
            val left = turn.withLock {
                val wait = waiting().filter { (id, m) -> list[id] != m } // the rest, and those changed since
                val here = store.items().filter { i -> i.id !in wait && got.reads[i.id]?.let { (it != 0) != i.read } == true }
                for ((read, some) in here.groupBy { !it.read }) store.setRead(some.map { it.id }, read)
                if (here.isNotEmpty()) store.changes.value++ // the lists show it
                keep(wait); store.setMeta("readsSince", got.at.toString())
                wait.isNotEmpty()
            }
        } while (list.isNotEmpty() && left)
    } } }

    /** Another server: none of these are its. */
    suspend fun forget() { for (k in listOf("readsToSend", "readsSince", "readsUser")) store.setMeta(k, null) }

    /** Without a connection: next time. */
    private suspend fun quietly(block: suspend () -> Unit) { try { block() } catch (e: CancellationException) { throw e } catch (_: Exception) { } }
}
