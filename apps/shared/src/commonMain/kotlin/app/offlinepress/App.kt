package app.offlinepress

import androidx.compose.runtime.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.serialization.encodeToString

sealed interface Screen {
    data object Home : Screen
    data class Read(val id: String) : Screen
    data object Search : Screen
    data object Options : Screen
    /** Every source there is, to add. */
    data object Sources : Screen
    /** Every episode of a podcast or video channel. */
    data class Show(val id: String) : Screen
    /** The web app's admin area, for the admin. */
    data object Admin : Screen
}

/** [kind]: one of KINDS, [ON] or [OWN]; none: all. */
data class Picking(val text: String = "", val kind: String = "", val land: String = "", val topic: String = "") { companion object { const val ON = "on"; const val OWN = "own" } }

/** The pop-up bar at the bottom. One that [stays] waits for its ×. */
data class Note(val text: String, val action: String? = null, val stays: Boolean = false, val closed: () -> Unit = {}, /** Only on this page: it goes when the page is left. */ val page: Screen? = null, val run: () -> Unit = {})

data class Fetching(val got: Long, val size: Long, val hidden: Boolean = false) {
    val text get() = t("Downloading… {done}", "done" to mb(got) + (if (size > 0) " / " + mb(size) else ""))
    val part get() = if (size > 0) (got.toFloat() / size).coerceIn(0f, 1f) else null
}

/** The app's state and what it can do; the screens only draw it. One for as long as the app runs. */
internal const val HOUR = 3600_000L
/** How long a suggestion may be, as on the server (server/ideas.js). */
const val IDEA_MAX = 500

class App(val platform: Platform) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    val store = Store(platform.dataDir)
    val api = Api(platform.engine, store)
    val sync = Sync(api, store, platform)
    val votes = Votes(api, store)
    private val reads = Marks.reads(api, store)
    private val stars = Marks.stars(api, store)
    /** The account's sources and stars, back here. */
    val restore = Restore(this)
    /** The account's, both ways: votes, what was read and starred; and the sources on here. */
    private suspend fun sendMine() { sent = now(); reads.send(user?.id); stars.send(user?.id); votes.send(user != null); restore.tell() }
    private var sent = 0L
    val picks = Picks(scope, api, store, sync, platform)
    val player get() = platform.player

    var ready by mutableStateOf(false); private set
    var server by mutableStateOf<String?>(null); private set
    var settings by mutableStateOf(Settings()); private set
    var catalog by mutableStateOf<List<Site>>(emptyList()); private set
    var items by mutableStateOf<List<Item>>(emptyList()); private set
    /** Goes up when files may have come or gone, also when the articles are the same. */
    var files by mutableStateOf(0); private set
    /** Goes up as the sources' icons come, for those on the screen to be drawn again. */
    var logos by mutableStateOf(0); private set
    var lastSync by mutableStateOf<Long?>(null); private set
    /** The last one where every source answered. */
    var goodSync by mutableStateOf<Long?>(null); private set
    var progress by mutableStateOf<Progress?>(null); private set
    var note by mutableStateOf<Note?>(null)
    var user by mutableStateOf<User?>(null); private set
    var email by mutableStateOf<String?>(null); private set
    /** Links they asked for that wait for the admin, or were answered. */
    var requests by mutableStateOf<List<Request>>(emptyList()); private set
    var sourceMax by mutableStateOf(10); private set
    /** The server takes suggestions for the app; the one being written, and whether it's on its way. */
    var takesIdeas by mutableStateOf(false); private set
    var idea by mutableStateOf<Idea?>(null); private set
    var ideaGoes by mutableStateOf(false); private set
    /** What each source takes on this device, and about how much a sync of it needs, in bytes. */
    var takes by mutableStateOf<Map<String, Long>>(emptyMap()); private set
    var needs by mutableStateOf<Map<String, Long>>(emptyMap()); private set
    /** Pop-up bars for what is being waited for, by kind. */
    val waits = mutableStateMapOf<String, String>()
    var pendingLogin by mutableStateOf<PendingLogin?>(null); private set

    /** What the sources page is narrowed to, kept while a show's episodes are looked at. */
    var picking by mutableStateOf(Picking())
    val stack = mutableStateListOf<Screen>(Screen.Home)
    // Home's chip and source, kept while an article is open.
    var chip by mutableStateOf("unread")
    var source by mutableStateOf<String?>(null)
    var withRead by mutableStateOf(false)
    /** The video over the whole screen. */
    var fullscreen by mutableStateOf(false)

    val updates by lazy { Updates(this) }

    /** [ready], also with no screen: a snapshotFlow only hears of changes while there is one. */
    private val opened = CompletableDeferred<Unit>()

    init {
        scope.launch {
            settings = store.settings(); languageFromSystem()
            val seen = store.changes.value; catalog = store.catalog(); items = store.items()
            lastSync = store.meta("lastSync")?.toLong(); goodSync = store.goodSync()
            email = store.meta("email"); votes.load()
            store.meta("account")?.let { runCatching { json.decodeFromString<MeAnswer>(it) }.getOrNull() }?.let(::know)
            idea = store.meta("idea")?.let { runCatching { json.decodeFromString<Idea>(it) }.getOrNull() }
            pendingLogin = store.meta("login")?.let { runCatching { json.decodeFromString<PendingLogin>(it) }.getOrNull() }?.takeIf { now() - it.at < 2 * 3600_000 }
            server = store.meta("server")?.also { api.base = it }
            ready = true; opened.complete(Unit)
            planSync()
            scope.launch { updates.load() }
            if (server != null) { refresh(); picks.resume() }
            platform.whenOnline { scope.launch { if (server != null) { fetchLogos(); sendMine(); picks.resume(); restore.check() } } }
            store.changes.collectLatest {
                if (it == seen) return@collectLatest // read above
                delay(50); listed++; reading = true
                try { items = store.items() } finally { reading = false }
                files++
            }
        }
        scope.launch {
            sync.progress.collectLatest { progress = it }
        }
        scope.launch { sync.logosCame.collect { logos = it } }
        // The app is kept going, with a notification, by a sync or an episode downloaded by hand.
        scope.launch {
            snapshotFlow { progress?.takeIf { !bySelf }?.let { describe(it) to it.part } ?: (fetching.values.firstOrNull()?.let { it.text to it.part }) ?: picks.states.values.filter { it.going }.let { l -> (l.find { it.part != null } ?: l.firstOrNull())?.let { it.text to it.part } } }.collect { platform.syncing(it?.first, it?.second) }
        }
        // Where an episode stopped; finished at its end, or in its last bit, where the credits are.
        scope.launch {
            var saved = 0.0
            player.state.collect { p ->
                val id = p.id ?: return@collect
                if (p.duration <= 0 || (p.playing && !p.ended && kotlin.math.abs(p.position - saved) < 5)) return@collect
                saved = p.position
                val finished = p.ended || p.duration - p.position < minOf(60.0, p.duration * 0.05)
                positions[id] = if (p.ended) 0.0 else p.position
                store.setPosition(id, positions[id]!!, finished)
            }
        }
    }

    /** Where episodes stopped since the list was read. */
    private val positions = mutableStateMapOf<String, Double>()
    fun positionOf(i: Item) = positions[i.id] ?: i.position

    fun site(id: String) = catalog.find { it.id == id }
    fun siteName(id: String) = site(id)?.name ?: id
    fun applyLanguage() { language = if (settings.language == "auto") (if (platform.language == "el") "el" else "en") else settings.language }
    /** Android has a language setting for each app: the two are one. */
    fun languageFromSystem() { platform.chosenLanguage?.let { if (it != settings.language) settings = settings.copy(language = it) }; applyLanguage() }
    fun say(text: String, action: String? = null, stays: Boolean = false, closed: () -> Unit = {}, run: () -> Unit = {}) { note = Note(text, action, stays, closed, run = run) }

    /* ---- going around ---- */

    fun home() { fullscreen = false; while (stack.size > 1) stack.removeAt(stack.lastIndex) }
    /** What the app was opened for, from its icon's shortcuts. */
    fun open(what: String) = scope.launch {
        snapshotFlow { ready }.first { it }
        if (server == null) return@launch
        home()
        when (what) {
            "sync" -> syncNow()
            "search" -> go(Screen.Search)
            "starred" -> { chip = "starred"; source = null }
        }
    }
    /** Where they are, for Android to keep when it closes the app to save memory. */
    fun place() = listOf(chip, source ?: "", if (withRead) "1" else "") + stack.drop(1).map { when (it) { is Screen.Read -> "read " + it.id; is Screen.Show -> "show " + it.id; Screen.Search -> "search"; Screen.Options -> "options"; Screen.Sources -> "sources"; Screen.Admin -> "admin"; Screen.Home -> "" } }
    private var placed = false
    /** Back there, once, when the app is opened again from nothing. */
    fun returnTo(place: List<String>) {
        if (placed) return
        placed = true
        if (place.size < 3 || stack.size > 1) return
        chip = place[0]; source = place[1].ifEmpty { null }; withRead = place[2] == "1"
        for (p in place.drop(3)) when (p.substringBefore(' ')) { "read" -> stack.add(Screen.Read(p.substringAfter(' '))); "show" -> stack.add(Screen.Show(p.substringAfter(' '))); "search" -> stack.add(Screen.Search); "options" -> stack.add(Screen.Options); "sources" -> stack.add(Screen.Sources); "admin" -> stack.add(Screen.Admin) }
    }
    fun go(s: Screen) { if (stack.last() != s) { if (s == Screen.Sources) picking = Picking(); stack.add(s); opened(s) } }
    /** Opening an article marks it read, as on the web; ✓ marks it unread again. */
    private fun opened(s: Screen) { if (s is Screen.Read && items.any { it.id == s.id && !it.read }) setRead(listOf(s.id), true) }
    fun back() {
        if (stack.size > 1) stack.removeAt(stack.lastIndex)
        if (settings.deleteFinished) scope.launch { sync.deleteFinished(player.state.value.id.takeIf { player.state.value.playing }) }
    }

    /* ---- the server ---- */

    /** Null when it worked, else what to say. */
    suspend fun connect(typed: String): String? {
        val address = typed.trim().let { if ("://" in it) it else "https://$it" }.substringBefore('#').substringBefore('?').trimEnd('/') + "/"
        return try {
            val answer = api.tryServer(address)
            store.setMeta("server", address); store.saveCatalog(answer.sites)
            api.base = address; catalog = answer.sites; server = address
            stack.clear(); stack.add(Screen.Home); stack.add(Screen.Sources) // what to read, first
            refresh(); null
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            if (platform.connection() == Connection.OFFLINE) t("You are offline") else t("No OfflinePress server answers at this address.")
        }
    }

    /** The catalog and who is signed in. */
    fun refresh() = scope.launch {
        quietly { readCatalog() }
        fetchLogos()
        refreshed = now()
        quietly { val me = api.me(); know(me); store.setMeta("account", json.encodeToString(me.copy(backup = null))); takeAnswered(); warnOfBackup(me.backup) }
        sendMine(); restore.offer()
    }
    /** The sources' icons: at once, not only with a sync, as Settings shows them before the first one. */
    private fun fetchLogos() = scope.launch { quietly { sync.logos(catalog) } }
    private var refreshed = 0L
    /** On the screen again: after an hour or more all of it, after a minute what the other devices read. */
    fun cameBack() { updates.cameBack(); if (server == null) return; if (now() - refreshed > HOUR) refresh() else if (now() - sent > 60_000) scope.launch { sendMine() } }
    /** The page the admin area opens at: "backup", or its first. */
    var adminTab = ""; private set
    fun openAdmin(tab: String = "") { adminTab = tab; go(Screen.Admin) }
    private var warned: String? = null
    /** The admin hears of it wherever they are; closed, not again until the next one fails, or another day goes by without any. */
    private suspend fun warnOfBackup(b: BackupTrouble?) {
        if (b == null) return
        val days = ((now() - (b.good ?: 0)) / (24 * HOUR)).toInt()
        val what = b.at?.toString() ?: "late $days"
        if (warned == what || store.meta("backupWarned") == what) return
        warned = what
        val good = b.good?.let { platform.date(it, language, false) }
        val closed = { scope.launch { store.setMeta("backupWarned", what) }; Unit }
        say(if (b.at == null) t("No backup for {n} days. The last one: {time}.", "n" to days, "time" to good)
            else listOfNotNull(t("The backup failed ({time}): {error}", "time" to platform.date(b.at, language, false), "error" to b.error), good?.let { t("The last good one: {time}.", "time" to it) }).joinToString("\n"),
            t("Show"), true, closed) { closed(); openAdmin("backup") }
    }
    private suspend fun quietly(block: suspend () -> Unit) { try { block() } catch (e: CancellationException) { throw e } catch (_: Exception) { } }
    private fun know(a: MeAnswer) { user = a.user; requests = if (a.user == null) emptyList() else a.requests; a.sourceMax?.let { sourceMax = it }; takesIdeas = a.ideas }
    private suspend fun keepAccount() = store.setMeta("account", json.encodeToString(MeAnswer(true, user, requests, sourceMax, ideas = takesIdeas)))
    private var catalogAsk = 0
    private suspend fun readCatalog() {
        val mine = ++catalogAsk; val a = api.sites()
        // Not over a later answer, or a source removed meanwhile.
        if (progress == null && mine == catalogAsk) { store.saveCatalog(a.sites); catalog = a.sites }
    }

    /** Links they asked for that the admin has since added: turned on here once, and said until they close it or download. */
    private suspend fun takeAnswered() {
        val taken = store.list("requestsTaken")
        val fresh = requests.filter { it.status == "added" && it.source != null && it.id !in taken }
        if (fresh.isNotEmpty()) {
            settings = settings.copy(sites = (settings.sites + fresh.map { it.source!! }).distinct()); store.saveSettings(settings)
            store.setList("requestsTaken", taken + fresh.map { it.id }); store.setList("requestsToTell", store.list("requestsToTell") + fresh.map { it.id })
            readCatalog()
        }
        val tell = store.list("requestsToTell")
        val told = requests.filter { it.id in tell && it.status == "added" }
        if (told.isEmpty()) return
        val done = { scope.launch { store.setList("requestsToTell", emptyList()) }; Unit }
        val on = told.mapNotNull { it.source }.filter { it in settings.sites }
        say(told.joinToString("\n") { r ->
            t("You asked for {link}. Added: {name}.", "link" to r.input.substringAfter("://").removePrefix("www.").trimEnd('/').let { if (it.length > 60) it.take(59) + "…" else it }, "name" to (r.name ?: siteName(r.source!!))) + (r.note?.let { "\n" + it } ?: "")
        }, if (on.isEmpty()) null else t("Download"), true, done) { done(); bringSoon(on) }
    }

    /* ---- syncing: only when asked, or every so many hours if they chose that ---- */

    private var job: Job? = null
    private val waiting = mutableStateSetOf<String>()
    /** What the sync under way is for; null: all. */
    private var only by mutableStateOf<Set<String>?>(null)
    /** This source is syncing, or waits to. Ends together with the sync button at the top. */
    fun isSyncing(id: String) = id in waiting || progress != null && (only?.contains(id) ?: true)
    /** Its own sync button: at once, or when the sync under way ends. */
    fun syncOne(id: String) {
        if (job?.isActive == true) waiting += id else startSync(setOf(id))
    }

    fun stopSync() { waiting.clear(); job?.cancel() }
    /** The notification's Stop: whatever is downloading. */
    fun stopAll() { stopSync(); fetches.values.forEach { it.cancel() }; scope.launch { picks.stop() } }
    fun syncNow() {
        val last = job
        if (last?.isActive != true) startSync(null)
        // Its button has stopped but it is still writing down how it went: this one comes right after.
        else if (progress == null) scope.launch { last.join(); if (job === last) startSync(null) }
    }
    fun toggleSync() { if (job?.isActive == true && progress != null) stopSync() else syncNow() }
    private fun ended(text: String, action: String? = null, stays: Boolean = false, run: () -> Unit = {}) { say(text, action, stays, run = run); platform.synced(text) }

    private var bySelf by mutableStateOf(false)
    /** Stopped by the phone, not by them. */
    private var cut = false
    /** When the next one by itself is due, not sooner than [wait] from now. Never before the first by hand. */
    private fun planSync(wait: Long = 60_000) = platform.syncAt(lastSync?.takeIf { server != null && settings.syncEvery > 0 }?.let { maxOf(it + settings.syncEvery * HOUR, now() + wait) })
    /** Its time has come. Quiet: no messages, no notification; "Synced … ago" tells. Ends when the sync does. */
    suspend fun syncBySelf() {
        opened.await()
        if (job?.isActive == true) { job?.join(); return } // it plans the next one
        val due = server != null && settings.syncEvery > 0 && lastSync?.let { it + settings.syncEvery * HOUR <= now() + 60_000 } == true
        if (!due) { planSync(); return }
        if (settings.sites.isEmpty() || platform.connection() == Connection.OFFLINE) { planSync(HOUR); return }
        planSync(HOUR) // now, in case Android ends the app midway
        startSync(null, true); job?.join()
    }
    /** The phone wants its time back: what came stays, the rest comes with the next one. */
    fun cutSync() { if (bySelf && job?.isActive == true) { cut = true; job?.cancel() } }

    private fun startSync(only: Set<String>?, alone: Boolean = false) {
        if (settings.sites.isEmpty()) { go(Screen.Sources); return }
        if (platform.connection() == Connection.OFFLINE) { say(t("You are offline. Saved articles are still readable.")); return }
        progress = Progress("articles") // at once: the buttons turn from the press
        this.only = only; bySelf = alone; cut = false
        val ended = { text: String, action: String?, stays: Boolean, run: () -> Unit -> if (!alone) ended(text, action, stays, run) }
        scope.launch { sendMine(); votes.refresh() } // of its own: the sync's end doesn't wait for it
        job = scope.launch {
            try {
                val r = withContext(Dispatchers.Default) { sync.run(only) }
                lastSync = store.meta("lastSync")?.toLong(); goodSync = store.goodSync()
                val brought = only?.let { val here = store.items().mapTo(HashSet()) { it.article.siteId }; only.filter { it in here } }
                val names = brought?.map(::siteName)
                when {
                    r.errors.isNotEmpty() && r.added == 0 && r.media == 0 -> ended(t("Sync failed: {error}", "error" to r.errors.first()), null, false) {}
                    only != null && names!!.isEmpty() -> ended(if (only.size == 1) t("{name} has nothing to download yet", "name" to siteName(only.first())) else t("Nothing to download from them yet"), null, true) {}
                    names != null -> ended(if (names.size == 1) t("{name} is synced", "name" to names[0]) else t("{n} sources are synced", "n" to names.size), t("Show"), true) {
                        chip = "unread"; source = brought.singleOrNull(); home()
                    }
                    r.added > 0 || r.media > 0 -> ended(t("{what} saved for offline", "what" to listOfNotNull(
                        if (r.added > 0) tn(r.added, "{n} article", "{n} articles") else null, if (r.media > 0) tn(r.media, "{n} episode", "{n} episodes") else null).joinToString(t(" and "))), null, false) {}
                    else -> ended(t("Already up to date"), null, false) {}
                }
            } catch (e: CancellationException) { if (!cut) say(t("Sync stopped")); throw e }
            catch (e: Exception) { ended(t("Sync failed: {error}", "error" to (if (platform.connection() == Connection.OFFLINE) t("You are offline") else e.message ?: "?")), null, false) {} }
            finally {
                bySelf = false; if (cut) waiting.clear()
                planSync(HOUR) // sooner only if this one failed
                settings = store.settings(); catalog = store.catalog()
            }
            startWaiting()
        }
        val mine = job
        mine?.invokeOnCompletion { if (job === mine && sync.progress.value == null) progress = null } // also if it was stopped before it began
    }
    /** Sources added, or their button pressed, during a sync that has now ended. */
    private fun startWaiting() {
        val next = waiting.filter { it in settings.sites }.toSet(); waiting.clear()
        if (next.isNotEmpty()) startSync(next)
    }

    /* ---- sources and settings ---- */

    fun save(s: Settings) { val every = settings.syncEvery; if (s.language != settings.language) platform.chooseLanguage(s.language); settings = s; if (every != s.syncEvery) planSync(); applyLanguage(); scope.launch { store.saveSettings(s) } }

    private var soon: Job? = null
    /** Sources just added: only they are synced. */
    private fun bringSoon(ids: List<String>) {
        val (later, now) = ids.partition { site(it)?.importing == true }
        waiting += now; importing += later
        if (later.isNotEmpty()) watchImports()
        // A moment, so that several ticked one after the other come together.
        soon?.cancel()
        soon = scope.launch {
            delay(1200)
            if (job?.isActive != true) startWaiting()
        }
    }
    /** Sources the server still reads for the first time: downloaded when it has. */
    private val importing = LinkedHashSet<String>()
    private var watching: Job? = null
    private fun watchImports() {
        if (watching?.isActive == true) return
        watching = scope.launch {
            while (importing.isNotEmpty()) {
                delay(15_000)
                quietly { readCatalog() }
                val ready = importing.filter { site(it)?.importing != true }
                if (ready.isNotEmpty()) { importing -= ready.toSet(); bringSoon(ready.filter { site(it) != null }) }
            }
        }
    }

    /** Has something to read, or is on. */
    fun offered(x: Site) = x.articles > 0 || x.listed > 0 || x.importing || x.id in settings.sites

    private var telling: Job? = null
    /** Several ticked one after the other: told once. */
    private fun tellSoon() { telling?.cancel(); telling = scope.launch { delay(1000); restore.tell() } }

    /** What another device has, here: [off] go as when turned off by hand; [more] are on, and brought by [bring]. */
    suspend fun swap(more: List<String>, off: List<String>) {
        if (off.isNotEmpty()) turn(off, false, quiet = true).join()
        if (more.isNotEmpty()) { settings = settings.copy(sites = (settings.sites + more).distinct()); store.saveSettings(settings); tellSoon() }
    }
    fun bring(ids: List<String>) = bringSoon(ids.filter { it in settings.sites })

    fun turn(ids: List<String>, on: Boolean, quiet: Boolean = false): Job {
        val s = if (on) (settings.sites + ids).distinct() else settings.sites - ids.toSet()
        settings = settings.copy(sites = s); tellSoon()
        return scope.launch {
            store.saveSettings(settings)
            if (on) bringSoon(ids) else {
                waiting -= ids.toSet(); importing -= ids.toSet()
                if (job?.isActive == true) job?.cancelAndJoin()
                val gone = store.items().filter { it.article.siteId in ids && !it.starred && !it.picked }
                store.delete(gone.map { it.id })
                ids.forEach { store.setMeta("cursor:$it", null) }
                store.collectGarbage()
                if (source in ids) source = null
                if (job?.isActive != true) startWaiting() // those that waited for the sync this one stopped
                if (gone.isNotEmpty() && !quiet) say(tn(gone.size, "Removed {n} article from {source}", "Removed {n} articles from {source}", "source" to siteName(ids.first())))
            }
        }
    }
    /** What the sources take and need, for the settings page. Without a connection: the last known. */
    suspend fun measure() { takes = store.bytesOfSites() }
    suspend fun askNeeds() = quietly {
        needs = api.storage(settings, catalog.filter { settings.downloadMedia || !it.isShow }.map { it.id }).sizes
    }
    /** What is on this device: articles, and episodes with their file. */
    fun here(a: Article) = a.kind == "news" || a.media?.url?.let(store::has) == true
    /** "26 articles" and "Uses 12 MB", a line each; for a source that's off only what it needs. [mine]: how many of its are here. */
    fun about(x: Site, mine: Int): List<String> = listOfNotNull(when { x.id !in settings.sites -> null
        x.kind == "video" -> tn(mine, "{n} video", "{n} videos")
        x.isShow -> tn(mine, "{n} episode", "{n} episodes")
        else -> tn(mine, "{n} article", "{n} articles") }, sizeOf(x.id))
    /** "Uses 12 MB" for a source on this device, "Needs ~30 MB" for one that isn't. */
    private fun sizeOf(id: String): String? {
        val used = takes[id]?.takeIf { it > 0 && id in settings.sites }; val need = needs[id]?.takeIf { it > 0 }
        return if (used != null) t("Uses {size}", "size" to mb(maxOf(used, 104_858))) else if (need != null) t("Needs ~{size}", "size" to mb(maxOf(need, 1_048_576))) else null
    }

    /* ---- sources of one's own ---- */

    /** What to say under the link's field. [anyway]: it can be added all the same; [done]: the link was taken. */
    data class Said(val text: String, val bad: Boolean = true, val anyway: Boolean = false, val done: Boolean = false)
    val ownSources get() = catalog.filter { it.custom }
    /** The links that wait count too: each may become a source. */
    val sourcesFull get() = ownSources.size + requests.count { it.status == "pending" } >= sourceMax

    suspend fun addSource(link: String, anyway: Boolean = false): Said {
        if (platform.connection() == Connection.OFFLINE) return Said(t("Adding a source needs a connection."))
        val r = try { api.addSource(link.trim(), anyway) } catch (e: CancellationException) { throw e } catch (_: Exception) { return Said(t("Something went wrong. Please try again.")) }
        val id = r.source
        if (id != null) {
            quietly { readCatalog() }
            turn(listOf(id), true)
            say(when {
                r.builtin -> t("{name} is already here: turned it on", "name" to r.name)
                r.limited -> t("Added {name}, with limited access: the site blocks its full articles, so you get titles and the start of each", "name" to r.name)
                else -> t("Added {name} · downloading its latest", "name" to r.name)
            })
            return Said("", done = true)
        }
        if (r.request != null) {
            if (requests.none { it.id == r.request }) requests = listOf(Request(r.request, link.trim(), "pending")) + requests
            keepAccount()
            return Said(whyNotAdded(r) + " " + t("It needs a check by hand: we’ve asked for it, and it will be added here if it can be."), bad = false, done = true)
        }
        if (r.error == "signin") refresh()
        return Said(whyNotAdded(r), anyway = r.error == "robots")
    }
    private fun whyNotAdded(r: AddAnswer) = when (r.error) {
        "url" -> t("That does not look like a web address.")
        "private" -> t("That address is not on the internet.")
        "unreachable" -> t("That address did not open. Check it and try again.")
        "notfound" -> t("There is no page at that address.")
        "blocked" -> t("That site blocks automated readers like this one.")
        "robots" -> t("This site asks apps like this one not to read it.")
        "nofeed" -> t("No feed found there. Try the site’s home page, or its RSS link.")
        "empty" -> t("That feed has nothing in it yet.")
        "unreadable" -> t("The articles there could not be read.")
        "spotify" -> t("Spotify does not share podcast feeds. Try the podcast’s own site or its Apple Podcasts link.")
        "ytvideo" -> t("That is a single video. Paste the link of the channel or the playlist.")
        "wait" -> t("Too many tries. Please try again in an hour.")
        "signin" -> t("Please sign in again.")
        "off" -> t("This server can’t add sources.")
        "limit" -> t("You can add up to {n} sources. Remove one to add another.", "n" to r.max)
        "limit-video" -> tn(r.max, "You can add {n} video source. Remove it to add another.", "You can add up to {n} video sources. Remove one to add another.")
        "limit-audio" -> tn(r.max, "You can add {n} podcast. Remove it to add another.", "You can add up to {n} podcasts. Remove one to add another.")
        else -> t("Something went wrong. Please try again.")
    }
    suspend fun removeSource(s: Site) {
        try { api.removeSource(s.id) } catch (e: CancellationException) { throw e } catch (_: Exception) {
            say(if (platform.connection() == Connection.OFFLINE) t("Removing a source needs a connection.") else t("Could not remove it. Please try again.")); return
        }
        if (s.id in settings.sites) turn(listOf(s.id), false, quiet = true)
        catalogAsk++ // an answer under way still has it
        catalog = catalog.filter { it.id != s.id }; store.saveCatalog(catalog)
        say(t("Removed {name}", "name" to s.name))
    }
    suspend fun cancelRequest(r: Request) {
        try { api.cancelRequest(r.id); requests = requests.filter { it.id != r.id }; keepAccount() } catch (e: CancellationException) { throw e } catch (_: Exception) {
            val off = platform.connection() == Connection.OFFLINE
            say(if (r.status == "pending") (if (off) t("Cancelling needs a connection.") else t("Could not cancel it. Please try again."))
                else if (off) t("Dismissing needs a connection.") else t("Could not dismiss it. Please try again."))
        }
    }

    fun pruneNow() = scope.launch { sync.prune(settings); store.collectGarbage() }
    fun finishedNow() = scope.launch {
        val n = sync.deleteFinished(player.state.value.id)
        if (n > 0) say(tn(n, "Deleted {n} finished episode", "Deleted {n} finished episodes"))
    }
    fun clearDownloads() = scope.launch {
        waiting.clear(); job?.cancelAndJoin(); stopFetches(); picks.stop(); player.stop(); store.clear(); positions.clear(); lastSync = null; goodSync = null; planSync()
        say(t("Offline data deleted"))
    }
    /** Another server: everything of the old one goes. */
    fun leaveServer() = scope.launch {
        waiting.clear(); job?.cancelAndJoin(); importing.clear(); stopFetches(); picks.stop(); player.stop(); store.clear(); positions.clear(); votes.forget(); reads.forget(); stars.forget(); restore.forget()
        for (k in listOf("account", "requestsTaken", "requestsToTell", "server", "session", "email", "login", "catalog", "idea")) store.setMeta(k, null)
        save(settings.copy(sites = emptyList()))
        user = null; requests = emptyList(); needs = emptyMap(); takes = emptyMap(); email = null; pendingLogin = null; takesIdeas = false; idea = null; catalog = emptyList(); lastSync = null; goodSync = null
        stack.clear(); stack.add(Screen.Home); server = null; planSync()
    }

    /* ---- articles ---- */

    private var listed = 0; private var reading = false
    /** Shown at once, then stored. The list is read again only if it was being read meanwhile, perhaps from before this. */
    private fun edit(change: (Item) -> Item, keep: suspend () -> Unit) {
        val at = if (reading) -1 else listed
        items = items.map(change)
        scope.launch { keep(); if (listed != at) store.changes.value++ }
    }
    fun setRead(ids: List<String>, read: Boolean) {
        val set = ids.toSet()
        edit({ if (it.id in set) it.copy(read = read) else it }) { reads.set(ids, read, user?.id); scope.launch { reads.send(user?.id) } }
    }
    fun setStarred(id: String, on: Boolean) {
        edit({ if (it.id == id) it.copy(starred = on) else it }) { stars.set(listOf(id), on, user?.id); scope.launch { stars.send(user?.id) } }
    }
    /** What the chip and source chosen show. */
    fun shown(list: List<Item> = items, read: Boolean = withRead): List<Item> {
        val up = votes.recommended
        val some = list.filter { i ->
            (source == null || i.article.siteId == source) && when (chip) {
                "starred" -> i.starred
                "recommended" -> i.id in up && (read || !i.read)
                "unread" -> !i.read || (source != null && read)
                else -> (source != null || i.article.kind == chip) && (read || !i.read)
            }
        }
        // Recommended: most 👍 first, then the newest.
        return if (chip == "recommended") some.sortedWith(compareByDescending<Item> { up[it.id]!!.up }.thenByDescending { it.article.publishedAt }) else some
    }
    /** Limited-access articles being asked for whole (shown on their page), and how many times each page was to be read again. */
    val loadingWhole = mutableStateMapOf<String, Boolean>()
    val reread = mutableStateMapOf<String, Int>()
    private val tryingWhole = HashSet<String>()
    fun readAgain(id: String) { reread[id] = (reread[id] ?: 0) + 1 }
    /** When one is opened with a connection: the server tries once. Blocked before: again after a few hours. It goes on if the page is left. */
    fun loadWhole(i: Item) {
        val id = i.id
        if (i.whole || site(i.article.siteId)?.limited != true || now() - i.wholeTried < 6 * 3600_000 || platform.connection() == Connection.OFFLINE || !tryingWhole.add(id)) return
        scope.launch {
            val slow = launch { delay(300); loadingWhole[id] = true }
            try {
                val r = api.whole(id); val a = r.article; val had = store.item(id)
                if (had == null) return@launch // deleted meanwhile
                if (r.state == "full" && a != null) {
                    store.setWhole(a)
                    if (a.content == had.article.content) readAgain(id) // it was the whole one already
                    else if (stack.last() == Screen.Read(id)) note = Note(t("The whole article is here."), t("Reload article"), true, page = Screen.Read(id)) { readAgain(id) }
                } else if (r.state == "blocked" || r.state == "no") store.setWholeTried(id)
            } catch (e: CancellationException) { throw e } catch (_: Exception) { /* not a try: next time it asks again */ }
            finally { slow.cancel(); loadingWhole -= id; tryingWhole -= id }
        }
    }

    /** 👍 or 👎; the same one again takes it back. */
    fun vote(id: String, vote: Int) = scope.launch { votes.vote(id, if (votes.of(id) == vote) 0 else vote); votes.send(user != null) }

    /** An episode's file off the device, and the episode with it. */
    fun removeEpisode(id: String) = scope.launch {
        if (player.state.value.id == id) player.stop()
        picks.drop(listOf(id)).join(); store.delete(listOf(id)); store.collectGarbage()
    }

    /** Marked read, on to the next unread one (or back to the list). */
    fun doneAndNext(id: String) {
        val rest = shown(read = false).filter { !it.read && it.id != id }
        val later = items.dropWhile { it.id != id }.mapTo(HashSet()) { it.id }
        val next = rest.firstOrNull { it.id in later } ?: rest.firstOrNull()
        setRead(listOf(id), true)
        if (next != null) { stack[stack.lastIndex] = Screen.Read(next.id); opened(stack.last()); say(t("Marked as read")) } else { back(); say(t("Marked as read · all caught up")) }
    }
    fun shareLink(a: Article) = platform.share(a.title, api.base + "a/${a.id}" + (a.slug?.removePrefix(a.siteId + "-")?.drop(11)?.takeIf { it.isNotEmpty() }?.let { "/$it" } ?: ""))

    /** Play from the device, or from the server while it isn't here. */
    fun play(item: Item) {
        val m = item.article.media ?: return
        val here = m.url?.let { store.has(it) } == true
        val source = if (here) store.file(m.url!!).toString() else {
            if (platform.connection() == Connection.OFFLINE) { say(t("Connect to the internet to download")); return }
            m.url?.takeIf { !item.article.later }?.let(api::url) ?: m.streamUrl ?: return
        }
        val art = item.article.image?.let { if (store.has(it)) store.file(it).toString() else null }
        player.play(item, source, art, siteName(item.article.siteId), positionOf(item).takeIf { it > 5 && it < (m.duration ?: 1e9) - 10 } ?: 0.0)
    }

    /** Episodes being downloaded by hand, by id, and how far each is: it goes on while other pages are open. */
    val fetching = mutableStateMapOf<String, Fetching>()
    internal val fetches = HashMap<String, Job>()
    private suspend fun stopFetches() { fetches.values.toList().forEach { it.cancelAndJoin() } }
    fun fetch(item: Item) {
        val id = item.id
        if (id in fetching) return
        if (platform.connection() == Connection.OFFLINE) { say(t("Connect to the internet to download")); return }
        fetching[id] = Fetching(0, 0)
        fetches[id] = scope.launch {
            try {
                if (item.fileDeleted) store.setFileDeleted(id, false)
                withContext(Dispatchers.Default) { sync.episode(item, settings) { got, size -> fetching[id]?.let { fetching[id] = it.copy(got = got, size = size) } } }
                say(t("Saved — it now plays offline"))
            } catch (e: CancellationException) { throw e } catch (e: Exception) { say(t("Download failed: {error}", "error" to e.message)) }
            finally { fetching -= id; fetches -= id }
        }
    }
    /** The bar's ×: the download goes on without it. */
    fun hideFetching(id: String) { fetching[id]?.let { fetching[id] = it.copy(hidden = true) } }

    /* ---- the account ---- */

    /** Null when it went on, else what to say. */
    suspend fun login(address: String): String? = asked {
        val r = api.login(address.trim().lowercase(), language)
        when {
            r.ok -> { signedIn(address); null }
            r.id != null -> { pendingLogin = PendingLogin(r.id, address.trim().lowercase(), now()).also { store.setMeta("login", json.encodeToString(it)) }; null }
            else -> whyNot(r)
        }
    }
    suspend fun verify(code: String): String? = asked {
        val p = pendingLogin ?: return@asked null
        val r = api.verify(p.id, code.filter { it.isDigit() })
        if (r.ok) { signedIn(p.email); null } else whyNot(r)
    }
    private suspend fun signedIn(address: String) {
        email = address.trim().lowercase().also { store.setMeta("email", it) }
        forgetLogin(); know(api.me()); say(t("Signed in")); refresh()
    }
    fun forgetLogin() { pendingLogin = null; scope.launch { store.setMeta("login", null) } }
    fun logout() = scope.launch {
        asked { api.logout(); user = null; requests = emptyList(); email = null; store.setMeta("email", null); store.setMeta("account", null); refresh(); say(t("Signed out")); null }?.let { say(it) }
    }
    private suspend fun asked(block: suspend () -> String?): String? = try { block() } catch (e: CancellationException) { throw e } catch (e: Exception) {
        if (platform.connection() == Connection.OFFLINE) t("You are offline") else t("Could not reach the server. Please try again.")
    }

    /* ---- a suggestion for the app ---- */

    /** What they write stays, also with the app closed, until it's sent. */
    fun writeIdea(text: String) { if (!ideaGoes) keepIdea(if (text.isEmpty()) null else Idea(idea?.id ?: newId(), text.take(IDEA_MAX))) }
    private fun keepIdea(i: Idea?) { idea = i; scope.launch { store.setMeta("idea", idea?.let { json.encodeToString(it) }) } }
    fun sendIdea(sent: () -> Unit) {
        val mine = idea?.takeIf { it.text.isNotBlank() } ?: return
        if (ideaGoes) return
        if (platform.connection() == Connection.OFFLINE) { say(t("Sending needs a connection. What you wrote is kept.")); return }
        ideaGoes = true
        scope.launch {
            try { api.idea(mine, platform.version?.let { "android ${it.name}" }); keepIdea(null); sent(); say(t("Thank you! Your suggestion was sent.")) }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { say(if ((e as? HttpError)?.status == 429) t("That’s enough suggestions for today. Please send it tomorrow: what you wrote is kept.") else t("Could not send it. Please try again: what you wrote is kept.")) }
            finally { ideaGoes = false }
        }
    }
    private fun whyNot(r: LoginAnswer) = when (r.error) {
        "wait" -> if ((r.retryAfter ?: 0) > 120) t("Too many emails to this address. Please try again in an hour.") else t("An email was just sent. You can ask again in {n} seconds.", "n" to r.retryAfter)
        "code" -> tn(r.triesLeft ?: 0, "That code is not right. {n} try left.", "That code is not right. {n} tries left.")
        "expired" -> t("This code no longer works. Ask for a new one.")
        "off" -> t("This server has no sign-in.")
        else -> t("The email could not be sent. Please try again.")
    }

    fun describe(p: Progress): String = when (p.phase) {
        "queued" -> t("Another device is syncing; this one starts when it is done")
        "images" -> t("Pictures {done} of {total}", "done" to p.done, "total" to p.total)
        "media" -> t("Episode {done} of {total}", "done" to p.done + 1, "total" to p.total) + " · " + mb(p.bytes) + (if (p.size > 0) " / " + mb(p.size) else "")
        "cleanup" -> t("Tidying up…")
        else -> t("Getting articles…")
    }
}
