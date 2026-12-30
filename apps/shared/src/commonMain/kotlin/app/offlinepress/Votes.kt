package app.offlinepress

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.encodeToString

/**
 * 👍 and 👎 (public/js/sync.js): kept here and sent when there's a connection. Signed in, they are the
 * account's, from all its devices. And what others gave a 👍 lately: the Recommended chip.
 */
class Votes(private val api: Api, private val store: Store) {
    var mine by mutableStateOf<Map<String, Vote>>(emptyMap()); private set
    var recommended by mutableStateOf<Map<String, Recommended>>(emptyMap()); private set
    private val sending = Mutex()

    suspend fun load() {
        mine = store.meta("votes")?.let { runCatching { json.decodeFromString<Map<String, Vote>>(it) }.getOrNull() } ?: emptyMap()
        recommended = store.recommended().associateBy { it.id }
    }
    private suspend fun keep(votes: Map<String, Vote>) { mine = votes; store.setMeta("votes", json.encodeToString(votes)) }

    fun of(id: String) = mine[id]?.vote ?: 0
    suspend fun vote(id: String, vote: Int) = keep(mine + (id to Vote(vote, now())))

    suspend fun send(signedIn: Boolean) = sending.withLock {
        val list = mine.filterValues { !it.sent }
        if (list.isEmpty() && !signedIn) return@withLock
        quietly {
            val account = api.vote(list)
            val before = said()
            // One may have changed meanwhile: only what was sent counts as sent.
            var next = mine.mapNotNull { (id, v) -> if (list[id]?.vote != v.vote) id to v else if (v.vote == 0) null else id to v.copy(sent = true) }.toMap()
            if (account != null) {
                // Another account was signed in here before: its votes are its own.
                val was = store.meta("votesUser")
                if (was != null && was != account.user) next = next.filter { (id, v) -> !v.sent || id in account.votes }
                store.setMeta("votesUser", account.user)
                for ((id, v) in account.votes) if (next[id]?.sent != false) next = if (v != 0) next + (id to Vote(v, next[id]?.at ?: 0, true)) else next - id
            }
            keep(next)
            if (list.isNotEmpty() || said() != before) refresh()
        }
    }
    private fun said() = mine.mapValues { it.value.vote }.filterValues { it != 0 }

    suspend fun refresh() = quietly {
        val list = api.recommended()
        store.setMeta("recommended", json.encodeToString(list)); recommended = list.associateBy { it.id }
    }
    /** Another server: none of these are its. */
    suspend fun forget() { for (k in listOf("votes", "votesUser", "recommended")) store.setMeta(k, null); load() }

    /** Without a connection: next time. */
    private suspend fun quietly(block: suspend () -> Unit) { try { block() } catch (e: CancellationException) { throw e } catch (_: Exception) { } }
}
