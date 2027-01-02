package app.offlinepress

import androidx.compose.runtime.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** The sources another device of the account has on, and the starred articles missing here, brought back (public/js/app.js). */
class Restore(private val app: App) {
    data class Found(val lists: List<Restorable>, val stars: List<String>)
    /** Null: nothing to restore, or not known without a connection. Settings shows its part only with something. */
    var found by mutableStateOf<Found?>(null); private set
    var open by mutableStateOf(false); private set
    var busy by mutableStateOf(false); private set
    /** The list looked at, and whether all its sources are shown. */
    var list by mutableStateOf<Restorable?>(null)
    var names by mutableStateOf(true)
    private var openIt = false // from the offer: Settings shows it open

    /** Lists that differ from what is on here, each once, and stars missing here. */
    private suspend fun look(): Found? {
        if (app.user == null || app.server == null || offline()) return null
        val got = try { app.api.restorable() } catch (e: CancellationException) { throw e } catch (_: Exception) { return null }
        val here = app.store.items().mapTo(HashSet()) { it.id }; val on = app.settings.sites.toSet()
        val lists = got.lists.filter { it.sites.toSet() != on }.distinctBy { it.sites.toSet() }; val stars = got.stars.filter { it !in here }
        return if (lists.isEmpty() && stars.isEmpty()) null else Found(lists, stars)
    }
    private fun offline() = app.platform.connection() == Connection.OFFLINE

    /** Is there something now? Not while it's being looked at. */
    suspend fun check() {
        val got = look(); if (open || busy) return
        found = got; if (got != null && openIt) show(got)
        openIt = false
    }
    /** Settings was opened. */
    suspend fun entered() { open = false; check() }
    private fun show(got: Found) { found = got; list = got.lists.firstOrNull(); names = true; open = true }
    fun toggle() {
        if (open) { open = false; return }
        if (busy) return
        busy = true
        app.scope.launch {
            try { val got = look(); if (got != null) show(got) else if (offline()) app.say(t("Restoring needs a connection.")) else found = null } finally { busy = false }
        }
    }

    /** [more] are turned on and [off] turned off, and [stars] come back. */
    fun run(more: List<String>, off: List<String>, stars: List<String>) {
        if (busy) return
        if (offline()) { app.say(t("Restoring needs a connection.")); return }
        busy = true
        app.scope.launch {
            var got = 0 to 0; var lost = false
            try {
                app.swap(more, off)
                if (stars.isNotEmpty()) {
                    val say = { n: Int -> t("Bringing back starred articles… {n} of {total}", "n" to n, "total" to stars.size) }
                    app.waits[BAR] = say(0)
                    try { got = app.sync.restoreStars(stars) { n -> app.scope.launch { if (BAR in app.waits) app.waits[BAR] = say(n) } } }
                    catch (e: CancellationException) { throw e } catch (_: Exception) { lost = true }
                }
            } finally { app.waits.remove(BAR); busy = false; open = false }
            val said = listOfNotNull(if (more.isNotEmpty()) tn(more.size, "Turned on {n} source", "Turned on {n} sources") else null, if (off.isNotEmpty()) tn(off.size, "Turned off {n} source", "Turned off {n} sources") else null,
                if (got.first > 0) tn(got.first, "{n} starred article is back", "{n} starred articles are back") else null, if (got.second > 0) tn(got.second, "{n} starred article is no longer on the server", "{n} starred articles are no longer on the server") else null,
                if (lost) t("The starred articles didn’t all come.") else null)
            if (said.isNotEmpty()) app.say(said.joinToString(" · "), if (lost) t("Try again") else null, true) { app.scope.launch {
                val here = app.store.items().mapTo(HashSet()) { it.id }; run(emptyList(), emptyList(), stars.filter { it !in here })
            } }
            if (more.isNotEmpty()) app.bring(more) // as when they are added by hand
            check()
        }
    }

    /** Signed in on a device with no sources: another's can come here. Offered until they close it or go on. */
    suspend fun offer() {
        val user = app.user?.id ?: return
        if (app.settings.sites.isNotEmpty() || app.store.meta("restoreOffered") == user) return
        val got = look()
        if (got == null || got.lists.isEmpty() || app.settings.sites.isNotEmpty() || open || busy) return
        val closed = { app.scope.launch { app.store.setMeta("restoreOffered", user) }; Unit }
        app.say(t("You have sources on another device."), t("Restore"), true, closed) {
            closed(); openIt = true
            if (app.stack.last() == Screen.Options) app.scope.launch { check() } else app.go(Screen.Options)
        }
    }

    private val telling = Mutex()
    /**
     * The sources on here, told when they change so the account can restore them on another device: signed in only, and not
     * when there are none (what it had stays). Again once a day, so the server knows they're still in use.
     */
    suspend fun tell() = telling.withLock {
        val user = app.user?.id ?: return@withLock; val sites = app.settings.sites
        if (sites.isEmpty() || app.server == null || offline()) return@withLock
        val now = user + " " + sites.sorted().joinToString(","); val last = app.store.meta("sitesSent")
        if (last?.substringAfter(' ') == now && now() - (last.substringBefore(' ').toLongOrNull() ?: 0) < DAY) return@withLock
        try { app.api.mySources(user, sites); app.store.setMeta("sitesSent", "${now()} $now") } catch (e: CancellationException) { throw e } catch (_: Exception) { /* next time */ }
    }
    /** Another server: none of these are its. */
    suspend fun forget() { found = null; open = false; openIt = false; for (k in listOf("sitesSent", "restoreOffered")) app.store.setMeta(k, null) }
    private companion object { const val BAR = "restoring" }
}
