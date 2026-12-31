package app.offlinepress

import app.offlinepress.Connection.*
import kotlinx.coroutines.*
import okio.FileSystem
import okio.Path.Companion.toOkioPath
import java.nio.file.Files
import kotlin.test.*

/** "Sync automatically": every so many hours, quietly; and never when it's off. */
class AutoSyncTest {
    private val server = System.getenv("OP_TEST_SERVER") ?: error("run apps/test.sh")
    private val dir = Files.createTempDirectory("op").toFile().toOkioPath()
    private val desk = Desk(dir)
    private val line = Line(server)
    private val hour = 3600_000L
    @AfterTest fun clean() { line.close(); FileSystem.SYSTEM.deleteRecursively(dir) }
    private suspend fun until(what: String, ok: suspend () -> Boolean) { withTimeoutOrNull(15_000) { while (!ok()) delay(15) } ?: fail(what) }
    private fun asked(what: String = "articles/batch") = line.asked.count { what in it }

    /** Synced by hand once; the app is then opened again as if that was [hoursAgo]. */
    private fun app(every: Int, hoursAgo: Int, change: Settings.() -> Settings = { this }, run: suspend CoroutineScope.(App) -> Unit) = runBlocking(Dispatchers.Main) {
        withTimeout(55_000) {
            val first = App(desk); until("ready") { first.ready }; assertNull(first.connect(line.address)); assertNull(desk.next, "nothing planned before the first sync")
            first.save(first.settings.copy(sites = listOf("morning"), inlineImageDays = 0, downloadImages = false)); delay(200); first.syncNow(); until("synced") { first.lastSync != null && first.progress == null }; delay(200)
            assertNull(desk.next, "off: nothing planned")
            first.store.saveSettings(Settings(sites = listOf("morning", "evening"), inlineImageDays = 0, syncEvery = every).change())
            first.store.setMeta("lastSync", (now() - hoursAgo * hour).toString()); first.scope.cancel(); desk.said.clear(); line.asked.clear()
            val app = App(desk); until("ready") { app.ready }; delay(200)
            try { run(app) } finally { withContext(NonCancellable) { runCatching { app.api.base = server; app.api.turn("leave") } }; app.scope.cancel(); language = "en" }
        }
    }
    private fun assertNext(inMs: Long) = assertTrue(kotlin.math.abs(desk.next!! - now() - inMs) < 20_000, "next in ${(desk.next!! - now()) / 60_000} minutes, not ${inMs / 60_000}")

    @Test fun offNeverSyncs() = app(0, 100) { app ->
        assertNull(desk.next); app.syncBySelf(); assertEquals(0, asked())
        app.save(app.settings.copy(syncEvery = 24)); assertNext(60_000)
        app.save(app.settings.copy(syncEvery = 0)); assertNull(desk.next, "off again"); app.syncBySelf(); assertEquals(0, asked())
    }
    @Test fun quietlyWhenDue() = app(4, 5) { app ->
        assertNext(60_000); app.syncBySelf()
        assertEquals(10, app.store.items().size); assertNull(app.note, "no message"); assertEquals(emptyList(), desk.said, "no notification")
        assertNext(4 * hour); line.asked.clear(); app.syncBySelf(); assertEquals(0, asked(), "not again before its time")
    }
    /** Android starts the app only for this: there's no screen, and it isn't ready yet. */
    @Test fun withNothingOpen() = app(4, 5) { app ->
        app.scope.cancel(); line.asked.clear(); val alone = App(desk); assertFalse(alone.ready)
        assertNotNull(withTimeoutOrNull(15_000) { alone.syncBySelf() }, "it ends"); assertTrue(asked() > 0); assertEquals(10, alone.store.items().size); alone.scope.cancel()
    }
    @Test fun notYetDue() = app(12, 3) { app -> assertNext(9 * hour); app.syncBySelf(); assertEquals(0, asked()) }
    @Test fun offlineWaits() = app(1, 2) { app -> desk.net = OFFLINE; app.syncBySelf(); assertEquals(0, asked()); assertNull(app.note); assertNext(hour) }
    @Test fun lostMidway() = app(1, 2) { app ->
        val was = app.lastSync; line.speed = 20_000; line.whenAsked = { if ("/img/" in it) { desk.net = OFFLINE; line.cut() } }
        app.syncBySelf(); assertNull(app.note); assertEquals(emptyList(), desk.said); assertEquals(was, app.lastSync); assertNext(hour)
        line.whenAsked = {}; line.speed = 0; line.restore(); desk.net = WIFI; app.syncBySelf()
        assertEquals(emptyList(), app.store.items().flatMap { picturesOf(app.store.item(it.id)!!.article) }.filter { !app.store.has(it) }, "all the pictures")
    }
    @Test fun androidTakesItsTimeBack() = app(1, 2) { app ->
        line.speed = 20_000; val run = launch { app.syncBySelf() }; until("under way") { asked("/img/") > 0 }
        app.cutSync(); run.join(); until("ended") { app.progress == null }; delay(100)
        assertNull(app.note, "not said to be stopped"); assertNext(hour); assertEquals(10, app.store.items().size, "what came stays")
        line.speed = 0; app.syncBySelf(); assertNext(hour); assertTrue(app.lastSync!! > now() - 60_000)
    }
    @Test fun onlyOnWifi() = app(1, 2, { copy(sites = listOf("talks", "clips")) }) { app ->
        desk.net = CELLULAR; line.asked.clear(); app.syncBySelf(); assertEquals(0, asked("/media/"))
        assertEquals(2, app.store.items().count { it.article.media != null })
        app.store.setMeta("lastSync", "0"); app.scope.cancel()
        val again = App(desk); until("ready") { again.ready }; line.speed = 400_000
        desk.net = WIFI; val run = launch { again.syncBySelf() }; until("an episode") { (again.progress?.bytes ?: 0) > 100_000 }
        line.asked.clear(); desk.net = CELLULAR; line.drop(); run.join(); assertEquals(0, asked("/media/"), "Wi-Fi went away"); again.scope.cancel()
    }
    @Test fun oneAtATime() = app(1, 2) { app ->
        line.speed = 20_000; app.syncNow(); until("under way") { asked() > 0 }; val n = asked("join")
        val run = launch { app.syncBySelf() }; delay(300); line.speed = 0; run.join(); assertEquals(n, asked("join")); assertNext(hour)
        assertNotNull(app.note, "the one by hand still says how it went")
    }
}
