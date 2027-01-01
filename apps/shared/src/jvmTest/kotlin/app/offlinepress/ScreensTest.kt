package app.offlinepress

import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.unit.Density
import app.offlinepress.ui.OfflinePress
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.consumeAsFlow
import kotlinx.coroutines.flow.flowOf
import okio.FileSystem
import okio.Path.Companion.toOkioPath
import org.jetbrains.skia.Bitmap
import org.jetbrains.skia.EncodedImageFormat
import java.io.File
import java.nio.file.Files
import kotlin.test.*

private fun id(end: String) = end.padStart(24, '0')

/** The app itself, from its first opening, drawn without a phone. The pictures (shared/build/screens) are for looking at. */
class ScreensTest {
    private val dir = Files.createTempDirectory("op").toFile().toOkioPath()
    private val desk = Desk(dir)
    private val shots = File(System.getenv("OP_SHOTS")).apply { mkdirs() }
    private lateinit var app: App
    private lateinit var scene: ImageComposeScene
    private suspend fun shot(name: String, frames: Int = 12, each: Long = 45) {
        repeat(frames) { scene.render(System.nanoTime()); delay(each) }
        File(shots, "$name.png").writeBytes(scene.render(System.nanoTime()).encodeToData(EncodedImageFormat.PNG)!!.bytes)
    }
    private suspend fun until(what: String, ok: () -> Boolean) { repeat(400) { if (ok()) return; scene.render(System.nanoTime()); delay(25) }; fail(what) }
    private fun test(run: suspend () -> Unit) = runBlocking(Dispatchers.Main) {
        withTimeout(60_000) {
            app = App(desk); scene = ImageComposeScene(1080, 2220, Density(2.75f)) { OfflinePress(app) }
            run()
            scene.close(); FileSystem.SYSTEM.deleteRecursively(dir); language = "en"
        }
    }

    @Test fun fromTheFirstOpening() = test {
        until("ready") { app.ready }; shot("1-welcome")
        assertNotNull(app.connect("127.0.0.1:1")); assertNull(app.server)
        assertNull(app.connect(System.getenv("OP_TEST_SERVER"))); shot("2-sources"); assertEquals<Screen>(Screen.Sources, app.stack.last(), "what to read, first")
        app.turn(listOf("morning", "evening"), true); app.turn(listOf("talks", "clips"), true)
        until("synced") { app.note?.stays == true && app.progress == null }
        app.back(); shot("3-home")
        assertTrue(app.items.map { it.article.siteId }.toSet().containsAll(listOf("morning", "evening", "talks", "clips")))
        assertNotNull(app.lastSync, "every source was in it: a full sync")
        assertEquals(listOf("4 sources are synced"), desk.said)
        app.note = null
        // Pulled down with a finger: a sync.
        scene.sendPointerEvent(PointerEventType.Press, Offset(500f, 900f), type = PointerType.Touch)
        for (y in 1..20) { scene.sendPointerEvent(PointerEventType.Move, Offset(500f, 900f + y * 40), type = PointerType.Touch); scene.render(System.nanoTime()); delay(16) }
        shot("9-pulled")
        scene.sendPointerEvent(PointerEventType.Release, Offset(500f, 1700f), type = PointerType.Touch)
        until("the pull synced") { desk.said.size == 2 && app.progress == null }
        assertEquals("Already up to date", desk.said.last())
        // An episode an earlier sync didn't get to.
        val left = app.items.first { it.article.siteId == "talks" }; FileSystem.SYSTEM.delete(app.store.file(left.article.media!!.url!!))
        delay(300) // the sync before is still finishing
        app.syncNow(); until("the episode came") { desk.said.size == 3 && app.progress == null }
        assertEquals("1 episode saved for offline", desk.said.last())
        app.note = null
        val first = app.items.first { it.article.siteId == "morning" }
        app.go(Screen.Read(first.id)); shot("4-article")
        // Back with the gesture: let go halfway it stays, finished it goes.
        val finger = Channel<BackSwipe>(Channel.UNLIMITED); finger.send(BackSwipe(.8f, true))
        backGesture.value = finger.consumeAsFlow(); shot("10-going-back"); assertEquals<Screen>(Screen.Read(first.id), app.stack.last())
        finger.cancel(CancellationException("let go")); shot("11-stayed"); assertEquals<Screen>(Screen.Read(first.id), app.stack.last())
        backGesture.value = flowOf(BackSwipe(.5f, true), BackSwipe(.9f, true)); until("went back") { app.stack.last() == Screen.Home }
        backGesture.value = null; app.go(Screen.Read(first.id))
        app.note = null; app.setStarred(first.id, true); delay(100); assertNull(app.note, "the star says it"); app.doneAndNext(first.id)
        until("on to the next") { app.items.first { it.id == first.id }.let { it.read && it.starred } }
        assertNotEquals<Screen>(Screen.Read(first.id), app.stack.last())
        app.back(); app.note = null
        val talk = app.items.first { it.article.siteId == "talks" }
        app.go(Screen.Read(talk.id)); app.play(talk); shot("5-episode")
        // Downloaded by hand: how far it is shows in the pop-up bar, on other pages too.
        val file = app.store.file(talk.article.media!!.url!!); FileSystem.SYSTEM.delete(file)
        app.fetch(talk); assertEquals(setOf(talk.id), app.fetching.keys.toSet()); shot("12-downloading"); app.back()
        until("downloaded") { app.fetching.isEmpty() }
        assertTrue(FileSystem.SYSTEM.exists(file)); assertEquals("Saved — it now plays offline", app.note?.text); app.note = null
        app.go(Screen.Search); shot("6-search"); app.back()
        // The icon's shortcuts, from wherever the app was.
        app.go(Screen.Options); app.open("search").join(); assertEquals(listOf(Screen.Home, Screen.Search), app.stack.toList())
        app.open("starred").join(); assertEquals(listOf<Screen>(Screen.Home), app.stack.toList()); assertEquals("starred", app.chip);
        // Under Starred too: its own sources, and one of them shows its starred ones.
        app.setStarred(talk.id, true); shot("13-starred-sources"); app.source = "talks"; assertEquals(listOf(talk.id), app.shown().map { it.id })
        app.source = "morning"; assertEquals(listOf(first.id), app.shown().map { it.id }); shot("14-starred-one-source")
        app.setStarred(talk.id, false); app.source = null; app.chip = "podcast"; shot("15-podcast-sources"); app.chip = "unread"
        // The app's language, from the system's settings and back to them.
        desk.chosenLanguage = "el"; app.languageFromSystem(); assertEquals("el", language)
        app.save(app.settings.copy(language = "en")); assertEquals("en", desk.chosenLanguage); desk.chosenLanguage = null
        app.save(app.settings.copy(theme = "dark", language = "el")); shot("7-dark-greek"); app.go(Screen.Options); shot("8-settings-greek")
        app.turn(listOf("evening"), false); until("its articles went") { app.items.none { it.article.siteId == "evening" } }
        app.leaveServer().join(); until("clean") { app.items.isEmpty() && app.server == null }
    }

    @Test fun votesEpisodesAndOwnSources() = test {
        until("ready") { app.ready }; assertNull(app.connect(System.getenv("OP_TEST_SERVER"))); app.turn(listOf("morning", "talks"), true)
        until("synced") { app.note?.stays == true && app.progress == null && app.items.map { it.article.siteId }.toSet().size == 2 }
        app.home(); app.note = null; val first = app.items.first { it.article.siteId == "morning" }
        // From page to page: the new one comes in from the right, and leaves the same way.
        app.go(Screen.Read(first.id)); shot("16-page-in", 7, 16); shot("17-page-there"); app.back(); shot("18-page-out", 7, 16); shot("19-page-gone")
        // 👍 at the end of an article: it's under Recommended.
        app.vote(first.id, 1).join(); assertEquals(1, app.votes.of(first.id)); until("recommended") { first.id in app.votes.recommended }
        app.go(Screen.Read(first.id)); shot("20-before-the-end")
        for (n in 1..12) { scene.sendPointerEvent(PointerEventType.Scroll, Offset(500f, 1200f), scrollDelta = Offset(0f, 40f)); scene.render(System.nanoTime()); delay(16) }
        shot("21-end-of-article"); app.back()
        app.chip = "recommended"; app.withRead = true; assertEquals(listOf(first.id), app.shown().map { it.id }); shot("22-recommended"); app.withRead = false; app.chip = "unread"
        // Every episode of a show; one asked for that the server can't get.
        app.go(Screen.Show("talks")); delay(300); shot("23-episodes")
        app.picks.pick(listOf(id("a00"))); until("the server tries") { app.picks.states.isNotEmpty() }; shot("24-episode-asked"); app.picks.stop()
        // One the server has: the list hears of its file, though the article was here already.
        val talk = app.items.first { it.article.siteId == "talks" }; val url = talk.article.media!!.url!!; FileSystem.SYSTEM.delete(app.store.file(url)); delay(200)
        app.picks.pick(listOf(talk.id)).join(); until("it came") { app.picks.states[talk.id] == null && app.store.has(url) }; val before = app.files; until("the list hears of it") { app.files > before || app.items.first { it.id == talk.id }.picked }
        app.go(Screen.Read(id("a02"))); delay(300); shot("25-episode-not-here"); app.back(); app.back()
        // Sizes, and sources of one's own.
        app.note = null; assertNull(app.login("owner@example.com")); until("signed in") { app.user != null && app.requests.isNotEmpty() && app.site("c000000a0") != null }
        assertTrue("soon" in app.settings.sites, "what the admin added is turned on"); assertTrue(app.note!!.text.startsWith("You asked for paper.example/listed. Added: Coming Soon."), app.note!!.text)
        app.go(Screen.Sources); until("sizes") { app.takes.isNotEmpty() && app.needs.isNotEmpty() }; app.picking = Picking(kind = Picking.OWN); shot("26-own-sources"); app.picking = Picking(); app.note!!.closed()
        app.about(app.site("morning")!!, 0).let { assertTrue(it.last().startsWith("Uses "), "$it") }; app.turn(listOf("soon"), false)
        assertEquals("That does not look like a web address.", app.addSource("nonsense").text)
        app.removeSource(app.ownSources.single()); assertTrue(app.ownSources.isEmpty()); app.home(); app.note = null
    }

    @Test fun adminArea() = test {
        until("ready") { app.ready }; assertNull(app.connect(System.getenv("OP_TEST_SERVER")))
        assertNull(app.login("test@example.com")); until("signed in") { app.user?.admin == true }
        app.save(app.settings.copy(theme = "dark", language = "el")); app.go(Screen.Admin); until("the page") { serverPage != null }; delay(400)
        assertEquals(app.api.base + "?app&lang=el&theme=dark#/admin", serverPage!!.first)
        serverPage!!.second(); shot("38-admin-failed"); app.save(app.settings.copy(theme = "auto", language = "en"))
        // The nightly backup failed: said to the admin, once; its bar opens the Backup page.
        val backup = { ok: Boolean, error: String -> (java.net.URI(app.api.base + "api/helper/backup/last").toURL().openConnection() as java.net.HttpURLConnection).run {
            requestMethod = "POST"; doOutput = true; setRequestProperty("authorization", "Bearer test-token"); setRequestProperty("content-type", "application/json")
            outputStream.write("""{"ok":$ok,"at":${System.currentTimeMillis()},"error":"$error"}""".toByteArray()); assertEquals(200, responseCode) } }
        app.home(); app.note = null; backup(false, "the NAS is off"); app.refresh().join()
        assertTrue(Regex("The backup failed \\(.+\\): the NAS is off").matches(app.note!!.text), app.note!!.text); assertTrue(app.note!!.stays); shot("42-backup-failed")
        app.note = null; app.refresh().join(); assertNull(app.note, "said once"); delay(20)
        backup(false, "disk full"); app.refresh().join(); assertTrue("disk full" in app.note!!.text)
        app.note!!.run(); assertEquals<Screen>(Screen.Admin, app.stack.last()); until("the Backup page") { serverPage?.first?.endsWith("#/admin/backup") == true }
        app.home(); app.note = null; app.openAdmin(); assertEquals("", app.adminTab); delay(20); backup(true, ""); app.logout().join()
    }

    /** An episode played again goes on from where it stopped; an app Android closed opens where it was; text isn't as wide as a tablet. */
    @Test fun whereItWas() = test {
        until("ready") { app.ready }; assertNull(app.connect(System.getenv("OP_TEST_SERVER"))); app.turn(listOf("morning", "talks"), true)
        until("synced") { app.note?.stays == true && app.progress == null && app.items.map { it.article.siteId }.toSet().size == 2 }; app.home(); app.note = null
        val talk = app.items.first { it.article.siteId == "talks" }; assertEquals(0.0, app.positionOf(talk))
        app.play(talk); until("noted") { app.positionOf(talk) == 65.0 }
        app.play(talk); assertEquals(65.0, desk.from)
        app.chip = "news"; app.source = "morning"; app.go(Screen.Read(talk.id)); app.go(Screen.Show("talks"))
        val again = App(desk); again.returnTo(app.place())
        assertEquals(app.stack.toList(), again.stack.toList()); assertEquals("news", again.chip); assertEquals("morning", again.source)
        again.home(); again.returnTo(app.place()); assertEquals(1, again.stack.size, "only once"); again.scope.cancel()
        app.home(); app.chip = "unread"; app.source = null; (desk.player.state as kotlinx.coroutines.flow.MutableStateFlow).value = Playing(); scene.close()
        scene = ImageComposeScene(2560, 1600, Density(2f)) { OfflinePress(app) }; shot("39-tablet-home")
        app.go(Screen.Read(app.items.first { it.article.siteId == "morning" }.id)); shot("40-tablet-article"); app.home(); app.go(Screen.Options); shot("41-tablet-settings")
    }

    @Test fun oneSourceByItself() = test {
        until("ready") { app.ready }; assertNull(app.connect(System.getenv("OP_TEST_SERVER"))); app.turn(listOf("morning", "evening", "talks"), true)
        until("synced") { app.note?.stays == true && app.progress == null }; app.note = null
        // Both emptied: only the one asked for comes back, then the one that waited for it.
        suspend fun empty() { delay(200); app.store.delete(app.store.items().map { it.id }); app.note = null; for (id in listOf("morning", "evening", "talks")) app.store.setMeta("cursor:$id", null); until("empty") { app.items.isEmpty() } }
        empty(); val last = app.lastSync; app.syncOne("morning"); assertTrue(app.isSyncing("morning")); assertFalse(app.isSyncing("evening"))
        until("it came") { app.note != null && app.progress == null }; assertEquals("Morning Paper is synced", app.note!!.text); assertFalse(app.isSyncing("morning"))
        until("listed") { app.items.isNotEmpty() }; assertEquals(setOf("morning"), app.items.map { it.article.siteId }.toSet()); assertEquals(last, app.lastSync, "not a sync of everything"); shot("37-one-synced")
        empty(); app.go(Screen.Sources); delay(100); app.syncOne("morning"); app.syncOne("evening"); assertTrue(app.isSyncing("evening")); shot("36-one-syncing", 1, 16)
        until("both") { app.items.map { it.article.siteId }.toSet() == setOf("morning", "evening") && app.progress == null && !app.isSyncing("evening") }
    }

    @Test fun imagesWhenAskedFor() = test {
        until("ready") { app.ready }; assertNull(app.connect(System.getenv("OP_TEST_SERVER"))); app.save(app.settings.copy(downloadImages = false)); delay(200)
        shot("32-images-off"); app.turn(listOf("morning"), true); until("synced") { app.note?.stays == true && app.progress == null }
        app.home(); app.note = null; shot("33-list-without-images")
        val a = app.store.item(app.items.first { it.article.image != null }.id)!!.article; val all = picturesOf(a)
        app.go(Screen.Read(a.id)); shot("34-load-images"); delay(500); assertTrue(all.none { app.store.has(it) }, "opening it loads none")
        // The link, under the line below the title.
        for (y in 300..1000 step 25) { if (all.any { app.store.has(it) }) break
            for (type in listOf(PointerEventType.Press, PointerEventType.Release)) { scene.sendPointerEvent(type, Offset(110f, y.toFloat()), type = PointerType.Touch); scene.render(System.nanoTime()); delay(30) }; delay(120) }
        until("loaded") { app.store.has(all.first()) }; shot("35-images-loaded")
    }

    /** The line under the article's bar: from nothing to full at the end of the text; none for one that fits, or an episode. */
    @Test fun howMuchIsRead() = test {
        until("ready") { app.ready }; assertNull(app.connect(System.getenv("OP_TEST_SERVER"))); app.turn(listOf("morning", "talks"), true); until("synced") { app.note?.stays == true && app.progress == null }
        app.store.add(listOf(Article("5".repeat(24), "morning", "Short", content = "<p>Short.</p>", publishedAt = now()))); until("here") { app.items.any { it.id.startsWith("5555") } }
        app.home(); app.note = null; shot("home")
        // How far the accent goes, along the bar's lower edge.
        fun line(): Double { val b = Bitmap.makeFromImage(scene.render(System.nanoTime())); val y = (56 * 2.75).toInt() - 2
            fun red(x: Int) = b.getColor(x, y).let { (it shr 16 and 255) - (it and 255) > 90 }
            return (0 until b.width).takeWhile(::red).size.toDouble() / b.width }
        suspend fun drag(by: Float) { scene.sendPointerEvent(PointerEventType.Press, Offset(500f, 1800f), type = PointerType.Touch)
            for (i in 1..10) { scene.sendPointerEvent(PointerEventType.Move, Offset(500f, 1800f - by * i / 10), type = PointerType.Touch); scene.render(System.nanoTime()); delay(16) }
            repeat(4) { delay(60); scene.sendPointerEvent(PointerEventType.Move, Offset(500f, 1800f - by), type = PointerType.Touch); scene.render(System.nanoTime()) } // held still: no fling
            scene.sendPointerEvent(PointerEventType.Release, Offset(500f, 1800f - by), type = PointerType.Touch); shot("home", 3) }
        app.go(Screen.Read(app.items.first { it.article.siteId == "morning" && it.article.media == null && !it.id.startsWith("5555") }.id)); shot("read-0", 20); assertEquals(0.0, line())
        val seen = mutableListOf(0.0)
        for (n in 1..30) { drag(700f); seen += line(); if (n == 3) shot("read-line"); if (seen.last() == 1.0) break }
        assertEquals(1.0, seen.last(), "full at the end: $seen"); assertTrue(seen.size > 4, "$seen")
        seen.zipWithNext().forEach { (a, b) -> assertTrue(b > a && b - a < .5, "it only grows, bit by bit: $seen") }
        app.back(); shot("home"); app.go(Screen.Read("5".repeat(24))); shot("read-short"); assertEquals(0.0, line())
        app.back(); shot("home"); app.go(Screen.Read(app.items.first { it.article.media != null }.id)); shot("home"); drag(300f); assertEquals(0.0, line())
        for (f in listOf("home", "read-0", "read-short")) File(shots, "$f.png").delete()
    }

    @Test fun limitedArticlesWhole() = test {
        val art = "c".repeat(24); var asked = 0; var state = "blocked"
        val site = standIn { path, _ -> if (path != "/api/article/full") return@standIn null; Thread.sleep(2500); asked++; if (state == "full") """{"state":"full","article":{"id":"$art","siteId":"c000000c0","title":"The week in gardens","content":"<p>Short.</p><p>And the whole of the rest.</p>","url":"https://weekly.example/c","publishedAt":${now()},"fetchedAt":${now()}}}""" else """{"state":"$state"}""" }
        until("ready") { app.ready }; assertNull(app.connect("http://127.0.0.1:${site.address.port}")); assertNull(app.login("third@example.com"))
        until("signed in") { app.site("c000000c0") != null }; app.turn(listOf("c000000c0"), true); until("synced") { app.items.any { it.id == art } && app.progress == null }
        // Blocked: the start stays, and it isn't asked for again at once.
        app.home(); app.note = null; app.go(Screen.Read(art)); until("tried") { app.items.first { it.id == art }.wholeTried > 0 }; shot("27-limited")
        app.back(); shot("home"); app.go(Screen.Read(art)); shot("home"); assertEquals(1, asked); app.back(); shot("home")
        // Hours later, the site lets it be read.
        state = "full"; app.store.setWholeTried(art, 0); until("known") { app.items.first { it.id == art }.wholeTried == 0L }
        app.note = null; app.go(Screen.Read(art)); until("loading") { app.loadingWhole[art] == true }; shot("28-loading-whole", 6)
        until("it came") { app.note?.text == "The whole article is here." }; assertTrue(app.loadingWhole.isEmpty()); shot("29-whole-is-here")
        app.note!!.run(); app.note = null; shot("30-whole"); assertTrue("whole of the rest" in app.store.item(art)!!.article.content!!)
        app.back(); shot("home"); app.go(Screen.Read(art)); shot("home"); assertEquals(2, asked, "it's here: not asked for again")
        site.stop(0); File(shots, "home.png").delete()
    }

    /** Read and starred while the list is being read again: what's shown is what's stored. */
    @Test fun marksDuringARead() = test {
        until("ready") { app.ready }; delay(100)
        val ids = (1..300).map { "$it".padEnd(24, 'e') }; app.store.add(ids.mapIndexed { i, id -> Article(id, "morning", "T$i", publishedAt = now() - i) }); until("here") { app.items.size == 300 }
        for (i in 0 until 120) { if (i % 3 == 0) app.store.changes.value++; app.setRead(listOf(ids[i]), true); if (i % 5 == 0) app.setStarred(ids[i], true); delay((i % 7) * 10L) }
        delay(600); val stored = app.store.items()
        assertEquals(120, stored.count { it.read }); assertEquals(24, stored.count { it.starred }); assertEquals(stored, app.items)
    }

    /** Edit sources: what is here of each source that is on, and the space it takes; of one that's off, what it needs. */
    @Test fun whatIsHere() = test {
        until("ready") { app.ready }; assertNull(app.connect(System.getenv("OP_TEST_SERVER"))); app.turn(listOf("morning", "clips"), true); until("synced") { app.items.any { it.article.siteId == "clips" } && app.progress == null }
        fun about(id: String) = app.about(app.site(id)!!, app.items.count { it.article.siteId == id && app.here(it.article) })
        app.askNeeds(); app.measure(); val n = app.items.count { it.article.siteId == "morning" }
        about("morning").let { assertEquals("$n articles", it[0]); assertTrue(it[1].startsWith("Uses "), "$it") }
        about("clips").let { assertEquals("1 video", it[0]); assertTrue(it[1].startsWith("Uses "), "$it") }
        assertTrue(about("evening").single().startsWith("Needs ~"), "${about("evening")}")
        app.go(Screen.Sources); shot("31-what-is-here")
        // An episode without its file isn't here.
        app.store.deleteFile(app.items.first { it.article.siteId == "clips" }.article.media!!.url!!); assertEquals("0 videos", about("clips")[0])
    }

    /** Back with the gesture: the finger took the article away, so it doesn't come back to leave once more. With the arrow it slides off. */
    @Test fun backWithTheGesture() = test {
        until("ready") { app.ready }; assertNull(app.connect(System.getenv("OP_TEST_SERVER"))); app.turn(listOf("morning"), true)
        until("synced") { app.note?.stays == true && app.progress == null && app.items.any { it.article.siteId == "morning" } }; app.back(); app.note = null
        val first = app.items.first { it.article.siteId == "morning" }
        /** How much of the screen differs between two pictures, looking at one point in every 20 by 20. */
        fun differs(a: Bitmap, b: Bitmap): Double { var n = 0; var d = 0; for (y in 200 until a.height step 20) for (x in 0 until a.width step 20) { n++; if (a.getColor(x, y) != b.getColor(x, y)) d++ }; return d.toDouble() / n }
        fun frame() = Bitmap.makeFromImage(scene.render(System.nanoTime()))
        suspend fun leave(back: () -> Unit): List<Double> {
            app.go(Screen.Read(first.id)); shot("46-before-going-back", 20); back()
            until("went back") { app.stack.last() == Screen.Home }
            val seen = buildList { repeat(14) { add(frame()); delay(16) } }; repeat(20) { frame(); delay(30) }
            return frame().let { last -> seen.map { differs(it, last) } }
        }
        val finger = leave { backGesture.value = flowOf(BackSwipe(.4f, true), BackSwipe(.9f, true)) }; backGesture.value = null
        assertTrue(finger.all { it < .02 }, "the list stays as it is: $finger")
        val arrow = leave { app.back() }
        assertTrue(arrow.first() > .02 && arrow.max() > .05, "the page slides off: $arrow")
    }
}
