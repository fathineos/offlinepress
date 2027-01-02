package app.offlinepress

import app.offlinepress.Connection.*
import io.ktor.client.engine.okhttp.OkHttp
import kotlinx.coroutines.*
import okio.FileSystem
import okio.Path.Companion.toOkioPath
import java.nio.file.Files
import kotlin.random.Random
import kotlin.test.*

/** The connection lost, back, silent, and from Wi-Fi to mobile data or the other way, in the middle of things. */
class ConnectionTest {
    private val server = System.getenv("OP_TEST_SERVER") ?: error("run apps/test.sh")
    private val dir = Files.createTempDirectory("op").toFile().toOkioPath()
    private val fs = FileSystem.SYSTEM
    private val desk = Desk(dir)
    private val line = Line(server)
    private val store = Store(dir)
    private val api = Api(OkHttp, store).apply { base = line.address }
    private val sync = Sync(api, store, desk)
    private fun test(sites: List<String>, change: Settings.() -> Settings = { this }, run: suspend CoroutineScope.() -> Unit) = runBlocking {
        withTimeout(55_000) { store.saveSettings(Settings(sites = sites, inlineImageDays = 0).change()); run() }
    }
    /** Its place in the server's line too: a phone that is gone keeps it for two minutes. */
    @AfterTest fun clean() { runBlocking { runCatching { api.base = server; api.turn("leave") } }; line.close(); fs.deleteRecursively(dir) }

    private fun lose() { desk.net = OFFLINE; line.cut() }
    private fun back(net: Connection = WIFI) { line.restore(); desk.net = net }
    /** From one network to the other: what was open breaks. */
    private fun change(net: Connection) { desk.net = net; line.drop() }
    /** Once, when something like [what] is asked for, for the [nth] time. */
    private fun whenAsked(what: String, nth: Int = 1, run: () -> Unit) { var n = 0; line.whenAsked = { if (what in it && ++n == nth) run() } }
    /** Once [bytes] of an episode are here. */
    private fun CoroutineScope.whenHalfway(bytes: Long, run: () -> Unit) = launch(Dispatchers.Default) { while ((sync.progress.value?.takeIf { it.phase == "media" }?.bytes ?: 0) < bytes) delay(5); run() }
    private suspend fun trySync() = try { sync.run() } catch (e: CancellationException) { throw e } catch (e: Exception) { SyncResult(errors = listOf(e.message ?: "?")) }

    private suspend fun media(site: String) = store.items().first { it.article.siteId == site }.article.media!!.url!!
    private fun parts() = fs.list(dir / "media").filter { it.name.endsWith(".part") }
    private val whole = HashMap<String, okio.ByteString>()
    private fun original(url: String) = whole.getOrPut(url) { java.net.URI(server + url).toURL().readBytes().let { okio.Buffer().write(it).readByteString() } }
    /** Everything a sync on a good line brings is here, once, and every file is as on the server. */
    private suspend fun assertWhole(articles: Int, episodes: Int = 0) {
        val items = store.items(); assertEquals(articles + episodes, items.size)
        val pictures = items.flatMap { picturesOf(store.item(it.id)!!.article) }.distinct()
        assertEquals(emptyList(), pictures.filter { !store.has(it) }, "pictures missing")
        for (url in items.mapNotNull { it.article.media?.url }) { assertTrue(store.has(url), "an episode is missing"); assertEquals(original(url), fs.read(store.file(url)) { readByteString() }, "$url isn't as on the server") }
        assertEquals(emptyList(), parts(), "nothing half done is left")
    }

    /** Stars brought back, the line lost after the first 25: those stay, and the rest come when asked again. On another network midway: all. */
    @Test fun lostWhileStarsComeBack() = test(listOf("morning")) {
        api.login("lost-stars@example.com", "en"); val me = api.me().user!!.id
        val some = api.batch(mapOf("morning" to 0L, "evening" to 0L)).sites.values.flatMap { it.articles }.map { it.id }; assertTrue(some.size >= 10)
        api.marks("stars", "starred", me, 0, some.associateWith { Mark(true, now()) }); val all = some.take(5) + List(20) { "unknown$it" } + some.drop(5)
        whenAsked("stars/articles", 2) { lose() }
        assertFails { sync.restoreStars(all) }; assertEquals(some.take(5).toSet(), store.items().map { it.id }.toSet()); assertTrue(store.items().all { it.starred && it.read }); assertNull(sync.progress.value)
        back(); val left = api.restorable().stars.filter { id -> store.items().none { it.id == id } }; assertEquals(some.size - 5, left.size)
        whenAsked("stars/articles") { change(CELLULAR) }; assertEquals(left.size to 0, sync.restoreStars(left)); assertEquals(some.size, store.items().size)
        // Its pictures lost: the articles are here all the same, and the next sync brings those, also of a source that is off.
        store.delete(some); store.collectGarbage(); desk.net = WIFI; whenAsked("/img/") { lose() }; assertEquals(some.size, sync.restoreStars(some).first)
        back(); trySync(); assertEquals(emptyList(), store.items().flatMap { picturesOf(store.item(it.id)!!.article) }.distinct().filter { !store.has(it) }, "pictures missing")
    }
    /** A suggestion whose answer is lost is sent again: the server has it once. From Wi-Fi to mobile data midway too. */
    @Test fun lostWhileSuggesting() = test(emptyList()) {
        val mine = Idea("lost" + "0".repeat(20) + now(), "Lost on the way")
        whenAsked("api/ideas") { lose() }; assertFails { api.idea(mine, "android 0.0.0") }
        back(); whenAsked("api/ideas") { change(CELLULAR) }; runCatching { api.idea(mine, "android 0.0.0") }
        api.idea(mine, "android 0.0.0"); api.idea(mine, null)
        api.login("test@example.com", "en"); val all = java.net.URI(server.trimEnd('/') + "/api/admin/ideas").toURL().openConnection().apply { setRequestProperty("Cookie", "op_session=" + store.meta("session")) }.getInputStream().readBytes().decodeToString()
        assertEquals(1, Regex(mine.id).findAll(all).count())
    }
    @Test fun lostWhileAskingForArticles() = test(listOf("morning", "evening")) {
        whenAsked("articles/batch") { lose() }
        assertTrue(trySync().errors.isNotEmpty()); assertTrue(store.items().isEmpty()); assertNull(store.meta("lastSync"), "not said to be synced")
        assertNull(sync.progress.value, "it ended")
        back(); assertEquals(10, trySync().added); assertWhole(10)
    }
    @Test fun lostDuringPictures() = test(listOf("morning", "evening")) {
        line.speed = 20_000; whenAsked("/img/", 2) { lose() }
        val r = trySync(); assertTrue(r.errors.isNotEmpty(), "it says so"); assertEquals(10, store.items().size, "the articles are here to read"); assertNull(store.meta("lastSync"))
        line.speed = 0; back(); trySync(); assertWhole(10)
    }
    @Test fun lostDuringAnEpisode() = test(listOf("talks", "clips")) {
        line.speed = 400_000; val cut = whenHalfway(150_000) { lose() }
        assertTrue(trySync().errors.isNotEmpty()); cut.join(); assertEquals(1, parts().size, "what came is kept"); val had = fs.metadata(parts().single()).size!!; assertTrue(had > 100_000)
        line.speed = 0; line.asked.clear(); back(); trySync()
        assertTrue(line.asked.any { "/media/" in it && it.endsWith(" from $had") }, "it goes on from there: ${line.asked}"); assertWhole(0, 2)
    }
    @Test fun fromWifiToMobileDuringAnEpisode() = test(listOf("talks", "clips")) {
        line.speed = 400_000; val moved = whenHalfway(150_000) { line.asked.clear(); change(CELLULAR) }
        trySync(); moved.join()
        assertEquals(emptyList(), line.asked.filter { "/media/" in it }, "only on Wi-Fi: no episode is asked for on mobile data")
        assertEquals(2, store.items().size)
        line.speed = 0; line.asked.clear(); trySync(); assertEquals(emptyList(), line.asked.filter { "/media/" in it }, "nor by another sync there")
        change(WIFI); trySync(); assertWhole(0, 2)
    }
    @Test fun episodesOnMobileDataToo() = test(listOf("talks", "clips"), { copy(wifiOnly = false) }) {
        line.speed = 400_000; val moved = whenHalfway(150_000) { line.speed = 0; change(CELLULAR) }
        val r = trySync(); moved.join()
        assertEquals(2, r.media, "the same sync goes on over mobile data: ${r.errors}"); assertTrue(line.asked.any { "/media/" in it && " from " in it }); assertWhole(0, 2)
        assertNotNull(store.meta("lastSync"))
    }
    @Test fun fromMobileToWifi() = test(listOf("morning", "talks")) {
        desk.net = CELLULAR; line.speed = 20_000; whenAsked("/img/", 1) { line.speed = 0; change(WIFI) }
        val r = trySync(); assertEquals(1, r.media, "Wi-Fi came in time for the episode: ${r.errors}")
        assertTrue(line.asked.any { "/img/" in it && "q=low" in it }, "small pictures on mobile data"); assertWhole(6, 1)
    }
    @Test fun anotherNetworkBetweenArticlesAndPictures() = test(listOf("morning", "evening")) {
        for (at in listOf("articles/batch", "/img/")) {
            whenAsked(at) { change(if (desk.net == WIFI) CELLULAR else WIFI) }
            val r = trySync(); assertEquals(emptyList(), r.errors, "a change of network at $at doesn't end the sync"); assertWhole(10)
            store.clear()
        }
    }
    /** Connected to Wi-Fi, but it leads nowhere (a hotel's, a train's). */
    @Test fun wifiWithoutInternet() = test(listOf("morning")) {
        trySync(); val last = store.meta("lastSync"); val star = store.items().first().id; store.setStarred(star, true)
        line.cut(); assertTrue(trySync().errors.isNotEmpty()); assertNull(sync.progress.value)
        assertEquals(6, store.items().size); assertTrue(store.item(star)!!.starred); assertEquals(last, store.meta("lastSync"))
        line.restore(); assertEquals(emptyList(), trySync().errors); assertWhole(6)
    }
    /** A line that says nothing more: given up after a while, not waited for forever. */
    @Test fun silence() = test(listOf("talks")) {
        val quick = Api(OkHttp, store, patience = 1500).apply { base = line.address }; val s = Sync(quick, store, desk)
        line.speed = 400_000; launch(Dispatchers.Default) { while ((s.progress.value?.takeIf { it.phase == "media" }?.bytes ?: 0) < 150_000) delay(5); line.silent = true }
        val at = now(); val r = s.run(); assertTrue(r.errors.isNotEmpty()); assertTrue(now() - at < 25_000, "took ${now() - at} ms")
        line.silent = false; line.speed = 0; line.drop(); trySync(); assertWhole(0, 1)
    }
    /** In and out of tunnels: whatever it took, in the end all is here, once and whole. */
    @Test fun comingAndGoing() = test(listOf("morning", "evening", "talks", "clips"), { copy(wifiOnly = false) }) {
        val luck = Random(7); line.speed = 600_000
        val trip = launch(Dispatchers.Default) { repeat(12) { delay(luck.nextLong(80, 500)); when (luck.nextInt(3)) { 0 -> { lose(); delay(luck.nextLong(50, 400)); back(if (luck.nextBoolean()) WIFI else CELLULAR) }; 1 -> change(CELLULAR); else -> change(WIFI) } } }
        while (trip.isActive) { trySync(); delay(30) }
        line.speed = 0; back(); assertEquals(emptyList(), trySync().errors); assertWhole(10, 2)
    }

    /* ---- the app itself, which hears of the connection ---- */

    private suspend fun until(what: String, ok: suspend () -> Boolean) { withTimeoutOrNull(15_000) { while (!ok()) delay(15) } ?: fail(what) }
    private fun app(run: suspend CoroutineScope.(App) -> Unit) = runBlocking(Dispatchers.Main) {
        withTimeout(55_000) { val app = App(desk); until("ready") { app.ready }; assertNull(app.connect(line.address)); try { run(app) } finally { app.scope.cancel(); language = "en" } }
    }
    @Test fun chosenEpisodesGoOnByThemselves() = app { app ->
        app.save(app.settings.copy(sites = listOf("talks"), downloadMedia = false)); delay(200); app.syncNow(); until("synced") { app.items.isNotEmpty() && app.progress == null }
        val id = app.items.first().id; val url = app.items.first().article.media!!.url!!
        suspend fun halfway() = until("on its way") { (app.picks.states[id]?.got ?: 0) > 100_000 }
        // Lost: it waits, and goes on from there when there's a connection.
        line.speed = 400_000; app.picks.pick(listOf(id)); halfway(); lose()
        until("waits") { app.picks.states[id]?.state == Pick.State.WAITING }; assertEquals(listOf(id), app.store.list("picks"))
        line.asked.clear(); back(); halfway(); assertTrue(line.asked.any { " from " in it }, "${line.asked}")
        // To mobile data: it waits for Wi-Fi.
        line.asked.clear(); change(CELLULAR); until("waits for Wi-Fi") { app.picks.states[id]?.state == Pick.State.WAITING }; delay(1500)
        assertEquals(emptyList(), line.asked.filter { "/media/" in it }); assertFalse(app.store.has(url))
        line.speed = 0; change(WIFI); until("here") { app.store.has(url) && app.picks.states[id] == null }
        assertEquals(original(url), fs.read(app.store.file(url)) { readByteString() })
    }
    @Test fun nothingSyncsByItself() = app { app ->
        app.save(app.settings.copy(sites = listOf("morning"))); delay(300)
        lose(); app.syncNow(); assertEquals("You are offline. Saved articles are still readable.", app.note?.text); assertNull(app.progress)
        line.asked.clear(); back(); delay(700); change(CELLULAR); delay(300); change(WIFI); delay(1500)
        assertEquals(emptyList(), line.asked.filter { "batch" in it || "/img/" in it || "api/sync" in it }, "a connection starts no sync"); assertTrue(app.items.isEmpty())
        app.syncNow(); until("synced") { app.items.size == 6 && app.progress == null }
    }
    @Test fun aVoteOfflineIsSentLater() = app { app ->
        app.save(app.settings.copy(sites = listOf("evening"))); delay(200); app.syncNow(); until("synced") { app.items.size == 4 && app.progress == null }
        val id = app.items.last().id; lose(); app.vote(id, 1).join(); app.setRead(listOf(id), true); app.setStarred(id, true); assertEquals(1, app.votes.of(id))
        line.asked.clear(); back(); until("sent") { line.asked.any { "api/votes" in it } }
        until("counted") { runCatching { api.recommended().any { it.id == id } }.getOrDefault(false) }
        assertTrue(app.store.item(id)!!.let { it.read && it.starred }); app.vote(id, 1).join()
    }
    @Test fun lostWithTheAppOpen() = app { app ->
        app.save(app.settings.copy(sites = listOf("morning", "talks"))); delay(200); line.speed = 400_000; app.syncNow()
        until("an episode") { (app.progress?.takeIf { it.phase == "media" }?.bytes ?: 0) > 100_000 }; lose()
        until("ended") { app.progress == null && app.note != null }; assertTrue(app.note!!.text.startsWith("Sync failed"), app.note!!.text); assertNull(app.lastSync); assertFalse(app.isSyncing("talks")); delay(200) // a press while it winds up is ignored
        assertEquals(7, app.items.size, "what came can be read"); line.speed = 0; back(CELLULAR); back(WIFI); app.syncNow(); until("synced") { app.lastSync != null && app.progress == null }
        assertTrue(app.items.all { i -> i.article.media?.url?.let { app.store.has(it) } != false })
    }
}
