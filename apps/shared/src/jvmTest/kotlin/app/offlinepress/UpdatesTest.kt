package app.offlinepress

import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.Density
import app.offlinepress.ui.OfflinePress
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.*
import okio.ByteString.Companion.toByteString
import okio.FileSystem
import okio.Path.Companion.toOkioPath
import org.jetbrains.skia.EncodedImageFormat
import java.io.File
import java.net.InetSocketAddress
import java.nio.file.Files
import kotlin.random.Random
import kotlin.test.*

/** A newer version of the app: found, offered, downloaded over good and bad lines, and handed to the system. */
class UpdatesTest {
    private val dir = Files.createTempDirectory("op").toFile().toOkioPath()
    private val apk = Random(1).nextBytes(400_000)
    private var sum = apk.toByteString().sha256().hex()
    private val heard = java.util.concurrent.CopyOnWriteArrayList<String>()
    private lateinit var line: Line
    private var list: () -> String = { "[" + release("android-v0.2.0", "offlinepress-0.2.0-20.apk") + "]" }
    private fun release(tag: String, file: String, more: String = "", digest: String? = "\"sha256:$sum\"") =
        """{"tag_name":"$tag","html_url":"https://hub.example/app/releases/tag/$tag","draft":false,"prerelease":false$more,"assets":[{"name":"$file","size":${apk.size},"digest":$digest,"browser_download_url":"${line.address}get/$file"}]}"""
    /** GitHub, as far as the app knows it. */
    private val hub = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
        executor = java.util.concurrent.Executors.newCachedThreadPool()
        createContext("/") { x ->
            heard += x.requestHeaders.entries.joinToString { "${it.key}=${it.value}" }.lowercase()
            if (x.requestURI.path == "/releases") list().toByteArray().let { x.sendResponseHeaders(200, it.size.toLong()); x.responseBody.write(it) }
            else {
                val from = x.requestHeaders.getFirst("Range")?.let { Regex("\\d+").find(it)!!.value.toInt() } ?: 0
                x.sendResponseHeaders(if (from > 0) 206 else 200, (apk.size - from).toLong()); runCatching { x.responseBody.write(apk, from, apk.size - from) }
            }
            x.close()
        }
        start()
    }
    private val desk = Desk(dir)
    private lateinit var app: App
    private lateinit var scene: ImageComposeScene
    private fun open() { app = App(desk); scene = ImageComposeScene(1080, 2220, Density(2.75f)) { OfflinePress(app) }; app.cameBack() }
    private fun shut() { app.scope.cancel(); scene.close() }
    private fun test(connect: Boolean = false, run: suspend () -> Unit) = runBlocking(Dispatchers.Main) {
        withTimeout(60_000) {
            line = Line("http://127.0.0.1:${hub.address.port}/"); desk.version = Version(9, "0.1.8"); desk.releases = line.address + "releases"
            open()
            try { until("ready") { app.ready }; if (connect) { assertNull(app.connect(System.getenv("OP_TEST_SERVER"))); app.home() }; run() }
            finally { shut(); line.close(); hub.stop(0); language = "en"; FileSystem.SYSTEM.deleteRecursively(dir) }
        }
    }
    private suspend fun until(what: String, ok: () -> Boolean) { repeat(900) { if (ok()) return; scene.render(System.nanoTime()); delay(16) }; fail("$what; on the screen: ${words()}, note ${app.note?.text}") }
    private suspend fun draw(ms: Long = 400) { val end = now() + ms; while (now() < end) { scene.render(System.nanoTime()); delay(16) } }
    private suspend fun shot(name: String) { draw(); File(System.getenv("OP_SHOTS")).apply { mkdirs() }.resolve("$name.png").writeBytes(scene.render(System.nanoTime()).encodeToData(EncodedImageFormat.PNG)!!.bytes) }
    private fun all(n: SemanticsNode): List<SemanticsNode> = listOf(n) + n.children.flatMap(::all)
    private fun nodes() = scene.semanticsOwners.toList().asReversed().flatMap { all(it.rootSemanticsNode) }
    private fun wordsOf(n: SemanticsNode) = (n.config.getOrNull(SemanticsProperties.Text)?.map { it.text } ?: emptyList()) + (n.config.getOrNull(SemanticsProperties.ContentDescription) ?: emptyList())
    private fun words() = nodes().flatMap(::wordsOf).distinct()
    private fun seen(text: String) = words().any { text in it }
    private suspend fun press(text: String) {
        val find = { nodes().firstOrNull { SemanticsActions.OnClick in it.config && wordsOf(it).any { w -> text in w } } }
        until("\"$text\" to press") { find() != null }; find()!!.config[SemanticsActions.OnClick].action!!(); draw(200)
    }
    private fun gets() = line.asked.filter { "/get/" in it }
    private fun checks() = line.asked.count { it == "GET /releases" }
    private suspend fun offered() = until("offered") { seen("Version 0.2.0 is available") }

    @Test fun offeredAndInstalled() = test(connect = true) {
        offered(); shot("60-update"); assertEquals(emptyList(), gets(), "nothing is downloaded before it's asked for")
        desk.allowed = false; press("UPDATE"); until("told about the permission") { seen("Android asks you once") }; shot("61-update-permission"); assertEquals(0, desk.asked)
        press("Continue"); assertEquals(1, desk.asked); assertEquals(emptyList(), gets())
        // Not allowed: where to download it instead; Update again once it's allowed.
        app.cameBack(); until("told where") { seen("Version 0.2.0 is available at hub.example/app/releases/tag/android-v0.2.0") }; shot("64-update-by-hand"); assertEquals(emptyList(), gets())
        press("OPEN"); assertEquals("https://hub.example/app/releases/tag/android-v0.2.0", desk.opened.single())
        desk.allowed = true; app.cameBack(); draw(); assertEquals(emptyList(), gets(), "not by itself"); desk.allowed = false; press("UPDATE"); press("Continue"); desk.allowed = true; app.cameBack()
        until("handed over") { desk.installed.size == 1 }; assertEquals(apk.toByteString(), desk.installed[0]); assertEquals(1, gets().size)
        // They said no to Android: offered still, and not downloaded again.
        offered(); assertNull(app.note); press("UPDATE"); until("again") { desk.installed.size == 2 }; assertEquals(1, gets().size)
        desk.refused = "no space"; offered(); press("UPDATE"); until("said") { app.note?.text == "The update could not be installed: no space" }; until("told where") { seen("is available at hub.example") && seen("OPEN") }
        assertTrue(heard.all { "op_session" !in it && "x-op-device" !in it && "cookie" !in it }, "GitHub isn't told who this is")
        // The new one, opened: it says so, and the file is gone.
        shut(); desk.version = Version(20, "0.2.0"); open(); until("said") { app.note?.text == "Updated to version 0.2.0" }; draw()
        assertNull(app.updates.found); assertFalse(FileSystem.SYSTEM.exists(dir / "update"))
    }

    @Test fun onceADayAndQuietAfterClosing() = test(connect = true) {
        offered(); app.cameBack(); draw(); assertEquals(1, checks(), "once a day"); app.updates.close(); draw(); assertFalse(seen("is available"))
        // Started by Android for a sync: nobody is asked.
        app.store.setMeta("updateChecked", "1"); shut(); val quiet = App(desk); until("ready") { quiet.ready }; draw(600); quiet.scope.cancel(); assertEquals(1, checks()); runBlocking { quiet.store.setMeta("updateChecked", "${now()}") }
        open(); until("ready") { app.ready }; draw(600); assertEquals(1, checks()); assertFalse(seen("is available"), "closed: not again")
        // Settings still has it.
        press("Settings"); until("in Settings") { seen("Version 0.1.8") && seen("Version 0.2.0 is available") }; app.back(); draw()
        // The next day another one is out.
        app.store.setMeta("updateChecked", "${now() - 25 * HOUR}"); list = { "[" + release("android-v0.3.0", "offlinepress-0.3.0-30.apk") + "]" }
        shut(); open(); until("the next one") { seen("Version 0.3.0 is available") }; assertEquals(2, checks())
    }

    @Test fun byHand() = test(connect = true) {
        offered(); list = { "[" + release("android-v0.1.8", "offlinepress-0.1.8-9.apk") + "]" }; app.updates.check(true); until("none") { app.note?.text == "You have the latest version" }; assertNull(app.updates.found); until("not offered") { !seen("is available") }
        press("Settings"); nodes().first { SemanticsActions.ScrollBy in it.config }.config[SemanticsActions.ScrollBy].action!!(0f, 1e6f); shot("62-update-settings")
        assertTrue(seen("About") && seen("Change server") && seen("Check for updates"), "one section for the server and the version")
        press("Change server"); until("asks first") { seen("Everything saved from this one is deleted") }; press("Cancel"); assertNotNull(app.server)
        press("Check for updates"); until("asked") { checks() == 3 }
        line.cut(); app.note = null; draw(); press("Check for updates"); until("failed") { app.note?.text == "Could not check for a new version. Please try again." }; line.restore()
        desk.net = Connection.OFFLINE; press("Check for updates"); assertEquals("You are offline", app.note?.text); desk.net = Connection.WIFI
        list = { "[" + release("android-v0.2.0", "offlinepress-0.2.0-20.apk") + "]" }; press("Check for updates"); offered()
    }

    @Test fun whichVersion() = test {
        fun of(vararg r: String) = newest("[" + r.joinToString() + "]")?.code
        assertEquals(20, of(release("android-v0.1.9", "offlinepress-0.1.9-10.apk"), release("android-v0.2.0", "offlinepress-0.2.0-20.apk"), release("v3", "offlinepress-3.0-99.apk")))
        assertNull(of(release("android-v1", "offlinepress-1.0-50.apk", digest = null)), "no checksum"); assertNull(of(release("android-v1", "other.apk"))); assertNull(of())
        assertNull(of(release("android-v1", "offlinepress-1.0-50.apk").replace("\"prerelease\":false", "\"prerelease\":true")), "only for trying")
    }

    /** Lost midway, then another network: it goes on from where it stopped. */
    @Test fun lostMidway() = test(connect = true) {
        offered(); line.speed = 200_000
        app.updates.update(); until("halfway") { (app.fetching["update"]?.got ?: 0) > 100_000 }; shot("63-update-downloading"); desk.net = Connection.OFFLINE; line.cut()
        until("said") { app.note?.text?.startsWith("Download failed") == true }; assertEquals(0, desk.installed.size); offered()
        press("UPDATE"); assertEquals("Connect to the internet to download", app.note?.text)
        line.restore(); desk.net = Connection.CELLULAR; draw(); assertEquals(1, gets().size, "not by itself")
        press("UPDATE"); until("going on") { gets().size == 2 }; assertTrue(" from " in gets()[1], gets()[1])
        delay(200); desk.net = Connection.WIFI; line.drop(); until("said again") { app.updates.offered != null }
        line.speed = 0; app.updates.update(); until("whole") { desk.installed.size == 1 }; assertEquals(apk.toByteString(), desk.installed[0])
    }

    @Test fun cannotBeInstalledHere() = test(connect = true) {
        desk.canInstall = false; offered(); until("told where") { seen("is available at hub.example") }; press("OPEN"); assertEquals(1, desk.opened.size)
        press("Settings"); app.updates.close(); draw(); assertTrue(seen("is available at hub.example"), "Settings has it too"); assertEquals(0, desk.asked); assertEquals(emptyList(), gets())
    }
    @Test fun sayingNoToThePermission() = test(connect = true) { desk.allowed = false; offered(); press("UPDATE"); press("Cancel"); until("told where") { seen("is available at hub.example") }; assertEquals(0, desk.asked) }

    @Test fun damaged() = test(connect = true) {
        offered(); sum = "0".repeat(64); app.updates.check(true); until("looked") { app.updates.found?.sha256 == sum }; press("UPDATE"); until("said") { app.note?.text == "Download failed: the file is damaged" }
        assertEquals(0, desk.installed.size); assertTrue(FileSystem.SYSTEM.list(dir / "update").isEmpty(), "not kept")
    }

    @Test fun notHere() = test { shut(); line.asked.clear(); desk.version = null; app = App(desk); scene = ImageComposeScene(1080, 2220, Density(2.75f)) { OfflinePress(app) }; until("ready") { app.ready }; app.cameBack(); app.updates.check(true); draw(600); assertEquals(0, checks()) }
}
