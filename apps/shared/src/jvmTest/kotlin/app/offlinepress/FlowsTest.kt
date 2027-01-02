package app.offlinepress

import androidx.compose.ui.ImageComposeScene
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.PointerType
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.unit.Density
import app.offlinepress.ui.OfflinePress
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import okio.FileSystem
import okio.Path.Companion.toOkioPath
import org.jetbrains.skia.EncodedImageFormat
import java.io.File
import java.nio.file.Files
import kotlin.test.*

/** What people do every day, done on the screens: things are found by their words, then pressed, swiped or typed in. */
class FlowsTest {
    private val dir = Files.createTempDirectory("op").toFile().toOkioPath()
    private val desk = Desk(dir)
    private val shots = File(System.getenv("OP_SHOTS")).apply { mkdirs() }
    private lateinit var app: App
    private lateinit var scene: ImageComposeScene
    private var stand: HttpServer? = null

    private suspend fun draw(ms: Long = 500) { val end = now() + ms; while (now() < end) { scene.render(System.nanoTime()); delay(16) } }
    private suspend fun shot(name: String) { draw(); File(shots, "$name.png").writeBytes(scene.render(System.nanoTime()).encodeToData(EncodedImageFormat.PNG)!!.bytes) }
    private suspend fun until(what: String, ok: () -> Boolean) { repeat(600) { if (ok()) return; scene.render(System.nanoTime()); delay(16) }; fail("$what; on the screen: ${words()}") }

    private fun all(n: SemanticsNode): List<SemanticsNode> = listOf(n) + n.children.flatMap(::all)
    /** Of a question or menu first, then of the page under it. */
    private fun nodes() = scene.semanticsOwners.toList().asReversed().flatMap { all(it.rootSemanticsNode) }
    private fun wordsOf(n: SemanticsNode) = (n.config.getOrNull(SemanticsProperties.Text)?.map { it.text } ?: emptyList()) + (n.config.getOrNull(SemanticsProperties.ContentDescription) ?: emptyList())
    private fun words() = nodes().flatMap(::wordsOf).distinct()
    private fun seen(text: String) = words().any { text in it }
    /** What can be pressed with these words: exactly them, or else with them in it. */
    private fun button(text: String): SemanticsNode? = nodes().filter { SemanticsActions.OnClick in it.config }.let { l -> l.find { text in wordsOf(it) } ?: l.find { n -> wordsOf(n).any { text in it } } }
    private suspend fun press(text: String) {
        until("\"$text\" to press") { button(text)?.config?.contains(SemanticsProperties.Disabled) == false }
        button(text)!!.config[SemanticsActions.OnClick].action!!().let { }; draw()
    }
    private suspend fun type(text: String, field: Int = 0) { until("a field") { nodes().count { SemanticsActions.SetText in it.config } > field }; nodes().filter { SemanticsActions.SetText in it.config }[field].config[SemanticsActions.SetText].action!!(AnnotatedString(text)).let { }; draw(100) }
    /** A finger across what has these words. */
    private suspend fun swipe(text: String, by: Float) {
        val find = { nodes().firstOrNull { n -> wordsOf(n).any { text in it } }?.boundsInWindow?.center }
        var at = Offset.Unspecified; var still = 0; until("\"$text\" to swipe") { val p = find(); still = if (p != null && p == at) still + 1 else 0; at = p ?: at; still > 12 } // not while its page slides in
        scene.sendPointerEvent(PointerEventType.Press, at, type = PointerType.Touch)
        for (i in 1..12) { scene.sendPointerEvent(PointerEventType.Move, Offset(at.x + by * i / 12, at.y), type = PointerType.Touch); scene.render(System.nanoTime()); delay(16) }
        scene.sendPointerEvent(PointerEventType.Release, Offset(at.x + by, at.y), type = PointerType.Touch); draw(700)
    }

    /** Connected (to [answers] of our own, if any), with these sources synced. */
    private fun test(vararg sites: String, change: Settings.() -> Settings = { this }, answers: ((String, String) -> String?)? = null, run: suspend () -> Unit) = runBlocking(Dispatchers.Main) {
        withTimeout(90_000) {
            app = App(desk); scene = ImageComposeScene(1080, 2220, Density(2.75f)) { OfflinePress(app) }
            try {
                until("ready") { app.ready }
                stand = answers?.let { standIn(it) }
                assertNull(app.connect(stand?.url ?: System.getenv("OP_TEST_SERVER"))); app.save(app.settings.change()); delay(100)
                if (sites.isNotEmpty()) { app.turn(sites.toList(), true); until("synced") { app.note?.stays == true && app.progress == null && app.items.map { it.article.siteId }.toSet() == sites.toSet() } }
                app.home(); app.note = null; draw(); run()
            } finally { app.scope.cancel(); scene.close(); stand?.stop(0); language = "en"; FileSystem.SYSTEM.deleteRecursively(dir) }
        }
    }
    private val LISTED = "000000000000000000000a00" // an episode of Test Talks that the server only lists
    private fun of(site: String) = app.items.filter { it.article.siteId == site }
    private fun item(id: String) = app.items.first { it.id == id }

    /** The account's other device, with [sites] on: one of [star]'s starred there, and an episode the server only lists. The one starred. */
    private suspend fun otherDevice(email: String, sites: List<String>, star: String, kind: String = "android"): String = withContext(Dispatchers.Default) {
        val there = Files.createTempDirectory("op").toFile().toOkioPath(); val store = Store(there); val api = Api(io.ktor.client.engine.okhttp.OkHttp, store).apply { base = System.getenv("OP_TEST_SERVER") }
        try {
            api.login(email, "en"); val me = api.me().user!!.id
            val id = api.batch(mapOf(star to 0L)).sites[star]!!.articles.first { it.image != null }.id
            api.marks("stars", "starred", me, 0, mapOf(id to Mark(true, now()), LISTED to Mark(true, now()))); api.mySources(me, sites, kind); id
        } finally { FileSystem.SYSTEM.deleteRecursively(there) }
    }
    private suspend fun signIn(email: String) { assertNull(app.login(email)); until("signed in") { app.user != null }; delay(600); app.note = null }
    /** Settings again, once the page is really gone: back during its way out, it is the same one. */
    private suspend fun reopen() { app.home(); draw(1500); app.go(Screen.Options) }
    private suspend fun look() { reopen(); until("something to restore") { seen("Restore sources") }; press("Restore sources"); until("the choices") { app.restore.open && !app.restore.busy }; draw() }

    /** What the admin sees. */
    private suspend fun suggested(): String = withContext(Dispatchers.Default) {
        val there = Files.createTempDirectory("op").toFile().toOkioPath(); val store = Store(there)
        try {
            Api(io.ktor.client.engine.okhttp.OkHttp, store).apply { base = System.getenv("OP_TEST_SERVER") }.login("test@example.com", "en")
            val c = java.net.URI(System.getenv("OP_TEST_SERVER").trimEnd('/') + "/api/admin/ideas").toURL().openConnection().apply { setRequestProperty("Cookie", "op_session=" + store.meta("session")) }
            c.getInputStream().readBytes().decodeToString()
        } finally { FileSystem.SYSTEM.deleteRecursively(there) }
    }
    @Test fun suggestAFeature() = test {
        app.go(Screen.Options); until("offered") { app.takesIdeas }; press("Suggest a feature")
        until("the box") { seen("0 / 500") }; assertTrue(button("Send")!!.config.contains(SemanticsProperties.Disabled), "nothing to send")
        type("x".repeat(600), 1) /* the first is the sign-in's */; until("cut") { seen("500 / 500") }; assertEquals(500, app.idea!!.text.length)
        type("A sleep timer for podcasts", 1); until("counted") { seen("26 / 500") }
        nodes().first { SemanticsActions.ScrollBy in it.config }.config[SemanticsActions.ScrollBy].action!!(0f, 20_000f); draw(900); shot("66-suggest")
        // No connection: it says so, and what was written stays.
        desk.net = Connection.OFFLINE; press("Send"); until("said") { app.note?.text?.startsWith("Sending needs a connection") == true }; assertEquals("A sleep timer for podcasts", app.idea?.text)
        app.home(); draw(); desk.net = Connection.WIFI; app.note = null; app.go(Screen.Options); press("Suggest a feature"); until("still there") { seen("26 / 500") }
        press("Send"); until("sent") { app.note?.text == "Thank you! Your suggestion was sent." }; draw(); assertNull(app.idea); assertFalse(seen("/ 500"), "closed")
        assertEquals(1, Regex("A sleep timer for podcasts").findAll(suggested()).count())
    }
    @Test fun noSuggestionsOnAnOlderServer() = test(answers = { path, _ -> if (path == "/api/me") "{\"signIn\":true,\"user\":null}" else null }) {
        app.go(Screen.Options); delay(600); draw(); assertTrue(seen("Change server")); assertFalse(seen("Suggest a feature"))
    }

    @Test fun restoreMerges() = test("talks", change = { copy(syncEvery = 0) }) {
        app.go(Screen.Options); delay(500); assertFalse(seen("Restore sources"), "not signed in"); app.home()
        val star = otherDevice("app-merge@example.com", listOf("evening", "morning"), "evening")
        signIn("app-merge@example.com"); assertNull(app.note, "it has sources: not offered")
        look(); for (w in listOf("2 sources", "Will be turned on (2)", "Morning Paper", "Turned off by Overwrite (1)", "Turns off 1 source")) assertTrue(seen(w), "$w in ${words()}")
        shot("60-restore"); press("Hide sources"); assertFalse(seen("Will be turned on")); press("Show sources"); assertTrue(seen("Will be turned on"))
        language = "el"; app.save(app.settings.copy(language = "el")); shot("61-restore-greek"); app.save(app.settings.copy(language = "en", theme = "dark")); shot("62-restore-dark"); app.save(app.settings.copy(theme = "light")); draw()
        // The stars alone: no source changes.
        press("Sync 2 missing stars"); until("the stars") { app.note?.text == "2 starred articles are back" }; assertEquals(listOf("talks"), app.settings.sites)
        until("listed") { app.items.any { it.id == star } && app.items.any { it.id == LISTED } }
        item(star).let { assertTrue(it.starred && it.read); assertTrue(app.store.has(it.article.image!!), "with its picture") }
        item(LISTED).let { assertTrue(it.starred && it.article.later && it.fileDeleted) }
        look(); assertFalse(seen("missing star"))
        press("Merge"); until("said") { app.note?.text == "Turned on 2 sources" }; assertEquals(setOf("talks", "evening", "morning"), app.store.settings().sites.toSet())
        until("brought") { app.progress == null && app.items.map { it.article.siteId }.toSet().containsAll(listOf("morning", "evening")) }; assertTrue(item(star).starred)
        // Its list still has less than this one: it can be looked at, with nothing to turn on.
        look(); assertFalse(seen("Merge")); assertTrue(seen("Turns off 1 source"))
        // The episode the server has to get first: asked for from its page, not by a sync.
        assertFalse(app.store.has(item(LISTED).article.media!!.url!!)); app.home(); app.go(Screen.Read(LISTED)); draw(); assertTrue(seen("Download to play offline")); assertNull(app.picks.states[LISTED])
        shot("63-restored-episode"); press("Download to play offline"); until("asked for") { app.picks.states[LISTED] != null }
    }
    @Test fun restoreOverwrites() = test("talks", "morning") {
        val keep = of("morning").first().id; app.setStarred(keep, true); delay(200)
        val star = otherDevice("app-over@example.com", listOf("evening", "talks"), "evening"); signIn("app-over@example.com"); look()
        press("Overwrite"); until("asked") { seen("Turn off Morning Paper?") }; shot("64-overwrite"); press("Cancel"); assertEquals(setOf("talks", "morning"), app.settings.sites.toSet(), "said no: nothing changed")
        press("Overwrite"); until("asked") { seen("Turn off Morning Paper?") }; press("Continue"); until("said") { app.note?.text?.startsWith("Turned on 1 source · Turned off 1 source · 2 starred") == true }; shot("65-overwritten")
        assertEquals(setOf("evening", "talks"), app.store.settings().sites.toSet())
        until("brought") { app.progress == null && of("evening").size > 1 }; assertEquals(listOf(keep), of("morning").map { it.id }, "only the starred one stays"); assertTrue(item(star).starred)
        // The same as there, and no star missing: its part is gone. A star missing again: back.
        app.home(); app.go(Screen.Options); delay(500); draw(); assertFalse(seen("Restore sources"))
        app.store.delete(listOf(star)); reopen(); until("back") { seen("Restore sources") }
    }
    @Test fun restoreOfferedOnANewDevice() = test {
        // The latest from the app and from a browser; not the older one from the app.
        otherDevice("app-new@example.com", listOf("morning", "talks", "evening"), "evening"); delay(20)
        otherDevice("app-new@example.com", listOf("morning"), "morning"); otherDevice("app-new@example.com", listOf("talks", "evening"), "evening", "web")
        assertNull(app.login("app-new@example.com")); until("offered") { app.note?.text == "You have sources on another device." }; shot("66-restore-offer")
        press("RESTORE"); until("open") { app.restore.open }; draw(); assertEquals(setOf(1, 2), app.restore.found!!.lists.map { it.sites.size }.toSet()); assertEquals(2, app.restore.found!!.lists.size); assertFalse(seen("Overwrite"), "nothing here to turn off"); shot("67-restore-two")
        press("1 source"); assertEquals(listOf("morning"), app.restore.list?.sites); assertTrue(seen("Turns on 1 more source"))
        // No connection: says so, and changes nothing. Not there then.
        desk.net = Connection.OFFLINE; press("Merge"); assertEquals("Restoring needs a connection.", app.note?.text); assertEquals(emptyList(), app.settings.sites)
        app.home(); draw(); app.go(Screen.Options); delay(300); draw(); assertFalse(seen("Restore sources")); desk.net = Connection.WIFI
        look(); press("1 source"); press("Merge"); until("on") { app.settings.sites == listOf("morning") && app.progress == null && of("morning").size > 1 }
        app.note = null; app.refresh().join(); delay(300); assertNull(app.note, "not offered again")
    }

    @Test fun theList() = test("morning", "evening", "talks") {
        val first = app.shown().first()
        assertTrue(seen("Unread")); assertTrue(seen("TODAY")); assertFalse(seen("Starred"))
        // Swiped left it is read, and leaves Unread; right, it gets a star.
        swipe(first.article.title, -500f); until("read") { item(first.id).read }; assertFalse(first.id in app.shown().map { it.id }); assertFalse(seen(first.article.title))
        val second = app.shown().first(); swipe(second.article.title, 500f); until("starred") { item(second.id).starred }; assertFalse(item(second.id).read)
        // A small push does nothing.
        swipe(second.article.title, -120f); assertFalse(item(second.id).read)
        press("★ Starred"); assertEquals(listOf(second.id), app.shown().map { it.id })
        press("Podcasts"); assertEquals(setOf("talks"), app.shown().map { it.article.siteId }.toSet())
        press("Articles"); press("Morning Paper"); assertEquals("morning", app.source); assertEquals(setOf("morning"), app.shown().map { it.article.siteId }.toSet())
        // Those already read are shown when asked for.
        press("All"); val unread = app.shown().size; assertTrue(seen("Include read"))
        val switch = suspend { nodes().single { SemanticsProperties.ToggleableState in it.config }.config[SemanticsActions.OnClick].action!!().let { }; draw() }
        switch(); assertEquals(unread + 1, app.shown().size); switch(); assertEquals(unread, app.shown().size)
        // All of them read, and back: only those that were unread.
        press("Unread"); val before = app.shown().map { it.id }.toSet(); press("Mark all as read"); assertEquals("Marked ${before.size} articles as read", app.note?.text); until("none") { seen("All caught up") }; shot("43-all-caught-up")
        press("UNDO"); assertEquals(before, app.shown().map { it.id }.toSet()); assertTrue(item(first.id).read)
        delay(300); assertEquals(app.items, app.store.items(), "as stored")
    }

    /** Stress-free: no numbers on the list, nor in what it says; everything else as before. */
    @Test fun stressFree() = test("morning", "evening") {
        val numbers = { words().filter { it.toIntOrNull() != null } }
        assertTrue(numbers().isNotEmpty()); press("Settings"); shot("52-stress-free-setting"); press("Stress-free"); assertTrue(app.settings.stressFree)
        app.back(); until("no numbers") { seen("Unread") && !seen("Stress-free") && numbers().isEmpty() }; shot("53-stress-free")
        press("Morning Paper"); assertEquals(setOf("morning"), app.shown().map { it.article.siteId }.toSet()); assertEquals(emptyList(), numbers())
        press("Mark all as read"); assertEquals("Marked as read", app.note?.text); assertTrue(app.shown().isEmpty()); press("UNDO"); assertTrue(app.shown().isNotEmpty())
        delay(200); val again = App(desk); until("opened again") { again.ready }; assertTrue(again.settings.stressFree); again.scope.cancel()
        app.save(app.settings.copy(stressFree = false)); until("back") { numbers().isNotEmpty() }
    }

    @Test fun anArticle() = test("morning") {
        val (first, second, third) = app.shown().map { it.article }
        press(first.title); assertEquals<Screen>(Screen.Read(first.id), app.stack.last()); until("its text") { seen("quick brown fox") }; assertTrue(item(first.id).read, "opening it reads it"); until("stored") { runBlocking { app.store.item(first.id)!!.read } }
        press("A+"); press("A+"); assertEquals(1.2f, app.settings.fontScale, .001f); repeat(8) { press("A+") }; assertEquals(1.6f, app.settings.fontScale, .001f); shot("44-large-text"); repeat(12) { press("A−") }; assertEquals(.8f, app.settings.fontScale, .001f)
        app.save(app.settings.copy(fontScale = 1f)); draw()
        // The link others get opens this very article, and has its title in it.
        press("Share"); val link = desk.shared.single(); assertTrue(Regex(".*/a/${first.id}/harbour-bridge-reopens").matches(link), link)
        val page = java.net.URI(link).toURL().openConnection() as java.net.HttpURLConnection; page.instanceFollowRedirects = false; assertEquals(200, page.responseCode); assertTrue(first.title in page.inputStream.reader().readText())
        // Swiped right a star, left it's read and the next one opens.
        swipe(first.title, 500f); until("starred") { item(first.id).starred }; assertEquals<Screen>(Screen.Read(first.id), app.stack.last()); swipe(first.title, 500f); until("not any more") { !item(first.id).starred }
        swipe(first.title, -500f); assertEquals<Screen>(Screen.Read(second.id), app.stack.last()); assertTrue(item(second.id).read, "this one too"); assertFalse(item(third.id).read)
        swipe(second.title, -500f); assertEquals<Screen>(Screen.Read(third.id), app.stack.last())
        // One read before: unread again, and it stays open.
        app.back(); app.go(Screen.Read(first.id)); draw(); press("Mark as unread"); assertFalse(item(first.id).read); assertEquals<Screen>(Screen.Read(first.id), app.stack.last())
        // Android closed the app meanwhile: back at that page, and still unread.
        delay(200); val again = App(desk); until("opened again") { again.items.isNotEmpty() }; again.returnTo(app.place()); delay(200); assertFalse(again.items.first { it.id == first.id }.read); again.scope.cancel()
        // The last unread one leads back to the list.
        app.setRead(app.items.map { it.id }.filter { it != first.id }, true); press("Mark as read"); assertEquals<Screen>(Screen.Home, app.stack.last()); assertEquals("Marked as read · all caught up", app.note?.text)
    }

    @Test fun searching() = test("morning") {
        press("Search"); type("br"); until("too short") { seen("Type at least 3 letters") }
        // Here already, without waiting for the server.
        type("bridge"); until("found") { seen("On this device") && seen("Harbour bridge reopens") }; until("the server's too") { !seen("Searching…") }; assertFalse(seen("On the server"), "not twice")
        type("zzzz"); until("nothing") { seen("Nothing found.") }
        // On the server only, in Latin letters: it opens from there, and its source can be added.
        type("limnes"); until("from the server") { seen("On the server") && seen("Οι λίμνες του βορρά") }; shot("45-search-server"); press("Οι λίμνες του βορρά")
        until("opened") { seen("Add Εσπερινά Νέα") || seen("γρήγορη αλεπού") }; assertTrue(app.items.none { it.article.siteId == "evening" })
        app.back(); draw(); type("εσπερινα"); until("the source") { button("Add") != null }; shot("46-search-add"); press("Add"); assertTrue("evening" in app.settings.sites)
        until("its articles") { of("evening").isNotEmpty() && app.progress == null }; app.note = null
        // Chosen, a source that's on is shown by itself.
        type("morning"); until("listed") { button("Morning Paper") != null }; press("Morning Paper"); assertEquals("morning", app.source); assertEquals<Screen>(Screen.Home, app.stack.last())
        // No connection: this device is still searched, and it says so.
        desk.net = Connection.OFFLINE; app.api.base = "http://127.0.0.1:1/"; press("Search"); type("bridge"); until("here only") { seen("Only this device was searched") && seen("Harbour bridge reopens") }; shot("46-search-offline")
    }

    @Test fun signingInWithACode() {
        var asked = """{"id":"L1"}"""; var checked = ""; val sent = java.util.concurrent.CopyOnWriteArrayList<String>(); var into = false
        test(answers = { path, body -> when (path) {
            "/api/login" -> { sent += body; asked }
            "/api/login/verify" -> { sent += body; if ("\"ok\"" in checked) into = true; checked }
            "/api/me" -> """{"signIn":true,"user":${if (into) """{"id":"u1"}""" else "null"}}"""
            else -> null
        } }) {
            app.go(Screen.Options); draw(); type("not an address"); assertTrue(button("Email me a code")!!.config.contains(SemanticsProperties.Disabled))
            asked = """{"error":"wait","retryAfter":42}"""; type("Someone@Example.com"); press("Email me a code"); until("too soon") { seen("You can ask again in 42 seconds.") }; assertNull(app.pendingLogin)
            asked = """{"error":"wait","retryAfter":3600}"""; press("Email me a code"); until("too many") { seen("Please try again in an hour.") }
            asked = """{"id":"L1"}"""; press("Email me a code"); until("on its way") { seen("We emailed a code to someone@example.com.") }; assertTrue(""""email":"someone@example.com"""" in sent.last()); shot("47-code")
            // The app closed meanwhile, to read the email: it still waits for the code.
            val again = App(desk); until("opened again") { again.ready }; assertEquals("L1", again.pendingLogin?.id); again.scope.cancel()
            checked = """{"error":"code","triesLeft":1}"""; type("12345"); assertTrue(button("Sign in")!!.config.contains(SemanticsProperties.Disabled)); type("123 456"); press("Sign in")
            until("wrong") { seen("That code is not right. 1 try left.") }; assertTrue(""""code":"123456"""" in sent.last()); assertNull(app.user)
            checked = """{"error":"expired"}"""; press("Sign in"); until("expired") { seen("This code no longer works.") }
            press("Send a new code"); until("a new one") { sent.last().contains("email") }
            checked = """{"ok":true,"id":"u1"}"""; press("Sign in"); until("signed in") { app.user?.id == "u1" }; assertEquals("Signed in", app.note?.text); assertTrue(seen("someone@example.com")); assertNull(app.pendingLogin)
            into = false; press("Sign out"); until("signed out") { app.user == null && seen("Sign up / Sign in") }; assertNull(app.email)
        }
    }

    @Test fun addingASource() {
        var said = ""; val sent = java.util.concurrent.CopyOnWriteArrayList<String>(); var there = false
        val user = """"signIn":true,"sourceMax":3,"user":{"id":"u2"}"""
        test(answers = { path, body -> when (path) {
            "/api/me" -> "{$user}"
            "/api/sources" -> { sent += body; said }
            "/api/sites" -> if (there) """{"sites":[{"id":"morning","name":"Morning Paper","kind":"news","articles":6},{"id":"c00000002","name":"Hill Walks","kind":"news","custom":true,"limited":true,"url":"https://hills.example"}]}""" else null
            else -> null
        } }) {
            app.go(Screen.Sources); until("signed in") { app.user != null }; press("Yours"); shot("56-yours")
            // Every answer the server has gets words of its own.
            val texts = listOf("url", "private", "unreachable", "notfound", "blocked", "robots", "nofeed", "empty", "unreadable", "spotify", "ytvideo", "wait", "signin", "off", "limit", "limit-video", "limit-audio").associateWith { said = """{"error":"$it","max":3}"""; app.addSource("https://hills.example").text }
            assertEquals(texts.size, texts.values.toSet().size); said = """{"error":"failed"}"""; assertTrue(app.addSource("https://hills.example").text !in texts.values)
            // A site that asks not to be read: added only when they insist.
            said = """{"error":"robots"}"""; type("hills.example", 1); press("Add source"); until("asked") { seen("This site asks apps like this one not to read it.") }; assertFalse("true" in sent.last()); shot("48-add-anyway")
            said = """{"source":"c00000002","name":"Hill Walks","limited":true}"""; there = true; press("Add anyway"); until("added") { "c00000002" in app.settings.sites }
            assertTrue(Regex("\"ignoreRobots\":\\s*true").containsMatchIn(sent.last())); assertEquals(listOf("Hill Walks"), app.ownSources.map { it.name }); assertTrue(app.note!!.text.startsWith("Added Hill Walks, with limited access")); app.stopSync()
            // One that needs a check by hand waits in the list, also after the next start.
            said = """{"error":"nofeed","request":"r000000000001"}"""; type("fields.example", 1); press("Add source"); until("waits") { seen("Waiting for approval") }; shot("55-waits"); assertEquals(listOf("fields.example"), app.requests.map { it.input })
            assertFalse(app.sourcesFull); said = """{"error":"nofeed","request":"r000000000002"}"""; type("woods.example", 1); press("Add source"); until("full") { app.sourcesFull }; draw(); assertTrue(seen("You have 3 of 3 sources")); assertTrue(seen("Limit reached")); shot("49-sources-full")
            val again = App(desk); until("opened again") { again.ready }; assertEquals("u2", again.user?.id); again.scope.cancel()
            desk.net = Connection.OFFLINE; assertEquals("Adding a source needs a connection.", app.addSource("x.example").text)
        }
    }

    /** A link that was declined stays under their sources until they dismiss it; not without a connection. */
    @Test fun dismissesADeclinedLink() {
        var there = true; var works = false // until then the test server says no: nobody is signed in there
        test(answers = { path, _ -> when (path) {
            "/api/me" -> """{"signIn":true,"user":{"id":"u3"},"requests":[${if (there) """{"id":"r000000000003","input":"https://lakes.example/","status":"declined","note":"The site asks not to be read by apps."}""" else ""}]}"""
            "/api/sources/requests/r000000000003" -> if (works) { there = false; """{"ok":true}""" } else null
            else -> null
        } }) {
            app.go(Screen.Sources); until("signed in") { seen("Yours") }; press("Yours"); until("declined") { seen("Could not be added: The site asks not to be read by apps.") }; shot("54-declined")
            desk.net = Connection.OFFLINE; press("Dismiss"); until("offline") { app.note?.text == "Dismissing needs a connection." }; assertEquals(1, app.requests.size)
            desk.net = Connection.WIFI; app.note = null; draw(); press("Dismiss"); until("refused") { app.note?.text == "Could not dismiss it. Please try again." }; assertEquals(1, app.requests.size)
            works = true; app.note = null; draw(); press("Dismiss"); until("gone") { app.requests.isEmpty() }; draw(); assertFalse(seen("https://lakes.example/"))
            val again = App(desk); until("opened again") { again.ready }; assertEquals("u3", again.user?.id); assertTrue(again.requests.isEmpty()); again.scope.cancel()
        }
    }

    @Test fun episodes() = test("talks") {
        app.settings.let { assertTrue(it.deleteFinished, "on unless turned off"); assertEquals("medium", it.quality); assertEquals(2, it.keepEpisodes); assertEquals(2, it.keepVideos) }
        val talk = of("talks").single(); val file = talk.article.media!!.url!!; val playing = desk.player.state as MutableStateFlow
        press("Episode one"); press("Play"); assertEquals(app.store.file(file).toString(), desk.played); until("from the device") { seen("Saved on this device") }; app.back(); until("it goes on under the list") { button("Pause") != null }
        // Played to the end: its file goes once it's no longer playing, the episode stays, and no sync brings the file back.
        playing.value = Playing(talk.id, false, 119.0, 120.0, ended = true); until("finished") { item(talk.id).finished || runBlocking { app.store.item(talk.id)!!.finished } }; playing.value = Playing()
        app.go(Screen.Read(talk.id)); app.back(); until("its file went") { !app.store.has(file) }
        app.syncNow(); until("synced") { app.note?.text == "Already up to date" && app.progress == null }; assertFalse(app.store.has(file), "not again"); assertTrue(app.store.item(talk.id)!!.fileDeleted, "stored"); until("in the list too") { item(talk.id).fileDeleted }
        // Without its file it plays from the server; offline it can't.
        app.play(item(talk.id)); assertEquals(app.api.url(file), desk.played); desk.player.stop(); desk.net = Connection.OFFLINE; app.play(item(talk.id)); assertEquals("Connect to the internet to download", app.note?.text); assertNull(desk.player.state.value.id)
        // Downloaded again by hand, it stays until it's finished again.
        desk.net = Connection.WIFI; app.note = null; app.go(Screen.Read(talk.id)); draw(); press("Download to play offline"); until("downloaded") { app.store.has(file) && app.fetching.isEmpty() }; app.back(); draw(); assertTrue(app.store.has(file)); assertFalse(item(talk.id).fileDeleted)
        // Off the device from the show's list, with the episode.
        app.go(Screen.Show("talks")); until("the list") { seen("Older episode 1") }
        app.setStarred(talk.id, true); app.removeEpisode(talk.id).join(); until("removed") { app.items.isEmpty() }; assertFalse(app.store.has(file))
        // All of them: asked first, with how much it is.
        press("Download all"); until("asked") { seen("Download 12 episodes (about ") }; shot("50-download-all"); press("Cancel"); assertTrue(app.picks.states.isEmpty())
        press("Download all"); press("Download"); until("asked for") { app.picks.states.size == 12 }; app.stopAll(); until("stopped") { app.picks.states.isEmpty() }
    }

    @Test fun settingsAndStorage() {
        val line = Line(System.getenv("OP_TEST_SERVER"))
        test("morning", "talks", change = { copy(quality = "low") }) {
            // Quality: what's downloaded from now on.
            app.api.base = line.address; app.go(Screen.Options); draw(); press("Delete offline data"); press("Cancel"); assertTrue(app.items.isNotEmpty())
            press("Delete offline data"); press("Continue"); until("deleted") { app.items.isEmpty() && app.lastSync == null }; assertEquals("Offline data deleted", app.note?.text)
            for (d in listOf("img", "media")) assertEquals(emptyList(), FileSystem.SYSTEM.list(dir / d), d)
            assertEquals(listOf("morning", "talks"), app.settings.sites, "the choices stay"); assertNotNull(app.server); app.home(); draw(); assertTrue(seen("Nothing here yet"))
            press("Sync now"); until("back again") { app.lastSync != null && app.progress == null && app.items.isNotEmpty() }
            val files = line.asked.filter { "/img/" in it || "/media/" in it }; assertTrue(files.any { "/media/" in it }); assertTrue(files.all { "q=low" in it }, "$files")
            // On mobile data, pictures are small even when the rest is not.
            app.save(app.settings.copy(quality = "high", wifiOnly = false)); app.clearDownloads().join(); line.asked.clear(); desk.net = Connection.CELLULAR; app.syncNow(); until("again") { app.lastSync != null && app.progress == null }
            assertTrue(line.asked.filter { "/img/" in it }.let { l -> l.isNotEmpty() && l.all { "q=low" in it } }); assertTrue(line.asked.filter { "/media/" in it }.let { l -> l.isNotEmpty() && l.none { "q=" in it } }); desk.net = Connection.WIFI
            // Kept for fewer days: the older ones go at once, except those with a star.
            val old = (1..3).map { Article("$it".padEnd(24, 'e'), "morning", "Old $it", publishedAt = now() - it * 2 * DAY + 1000, fetchedAt = now() - it * 2 * DAY + 1000) }
            app.store.add(old); app.store.setStarred(old[2].id, true); app.store.changes.value++; until("here") { app.items.any { it.id == old[2].id && it.starred } }
            app.go(Screen.Options); draw(); press("Keep articles for"); shot("51-keep-for"); press("3 days"); until("gone") { app.items.none { it.id == old[1].id } }; assertEquals(3, app.settings.keepDays); assertTrue(app.items.any { it.id == old[0].id }); assertTrue(app.items.any { it.id == old[2].id })
            // Settings are there at the next start.
            delay(200); val again = App(desk); until("opened again") { again.ready }; assertEquals(app.settings, again.settings); again.scope.cancel()
        }
        line.close()
    }

    /** Stopped by the button, or from the notification: what came stays, and the next sync brings the rest. */
    @Test fun stoppingASync() {
        val line = Line(System.getenv("OP_TEST_SERVER"))
        test("morning", "talks", "clips") {
            app.clearDownloads().join(); app.note = null; app.api.base = line.address; line.speed = 30_000
            press("Sync now"); until("under way") { app.progress != null }; until("the button") { button("Stop syncing") != null }; press("Stop syncing"); until("stopped") { app.progress == null }; assertEquals("Sync stopped", app.note?.text); assertNull(app.lastSync)
            app.open("sync").join(); until("under way again") { app.progress != null }; app.stopAll(); until("stopped again") { app.progress == null }
            delay(300); line.speed = 0; app.syncNow(); until("whole") { app.lastSync != null && app.progress == null }
            for (i in app.items) i.article.media?.url?.let { assertTrue(app.store.has(it)) }; assertEquals(setOf("morning", "talks", "clips"), app.items.map { it.article.siteId }.toSet())
        }
        line.close()
    }

    /** A source that became another keeps its place; one no longer offered is turned off, and its articles go. */
    @Test fun sourcesThatChange() {
        var sites: String? = null
        test("morning", "evening", answers = { path, _ -> if (path == "/api/sites") sites else null }) {
            app.save(app.settings.copy(sites = listOf("c00000009", "evening"))); delay(200)
            sites = """{"sites":[{"id":"morning","name":"Morning Paper","kind":"news","articles":6}],"moved":{"c00000009":"morning"}}"""
            app.syncNow(); until("synced") { app.settings.sites == listOf("morning") && app.progress == null }; until("its articles went") { of("evening").isEmpty() }; assertTrue(of("morning").isNotEmpty())
        }
    }

    @Test fun manyTopicsAreOneLine() {
        val ids = listOf("news", "politics", "economy", "culture", "science", "technology", "history", "music", "books", "satire")
        val topics = ids.joinToString(",") { "{\"id\":\"$it\",\"en\":\"$it\",\"el\":\"$it\"}" }
        test(answers = { path, _ -> if (path == "/api/sites") "{\"sites\":[{\"id\":\"morning\",\"name\":\"Morning Paper\",\"articles\":3,\"topics\":[$topics]}]}" else null }) {
            val tops = { ids.mapNotNull { id -> nodes().firstOrNull { "#$id" in wordsOf(it) }?.positionInRoot?.y }.toSet().size }
            press("Search"); until("them") { seen("#satire") }; draw(); assertEquals(1, tops()); shot("80-topics-line")
            type("#"); until("all") { tops() > 1 }; shot("81-topics-all")
        }
    }
    /** By what they're about: a menu on the sources page, hashtags in search. */
    @Test fun topics() = test("morning") {
        val names = { app.catalog.map { it.name }.filter { n -> words().any { it.endsWith(n) } }.toSet() }
        app.go(Screen.Sources); until("the menu") { button("Topic ▾") != null }; draw(); shot("76-filters-line"); assertEquals(1, listOf("All", "Video", "Country ▾", "Topic ▾").map { button(it)!!.positionInRoot.y }.toSet().size, "one line"); assertEquals(listOf("Country ▾", "Topic ▾", "All"), listOf("All", "Topic ▾", "Country ▾").sortedBy { button(it)!!.positionInRoot.x }, "the menus first"); assertFalse(words().any { it.startsWith("#") }, "not on the cards")
        press("Topic ▾"); assertTrue(seen("#news (2)") && seen("#long_reads (1)") && seen("All topics")); shot("77-topics-menu"); press("#news (2)")
        until("both") { names() == setOf("Morning Paper", "Εσπερινά Νέα") }; press("Country"); press("Greece"); until("one") { names() == setOf("Εσπερινά Νέα") }
        press("#news ▾"); press("All topics"); press("Greece"); press("All countries"); type("μεγαλα"); until("by its Greek name") { names() == setOf("Morning Paper") }
        app.home(); draw(); press("Search"); until("all of them") { seen("#news") && seen("#long_reads") }; shot("78-topics-search")
        type("#"); until("only them") { seen("#news") && seen("#long_reads") && !seen("Morning Paper") }; shot("78b-topics-all")
        type("ειδ"); until("it") { seen("#news") && !seen("#long_reads") && seen("Εσπερινά Νέα") }; press("#news")
        until("its latest") { seen("On this device") && seen("On the server") && seen("Harbour bridge reopens") }; assertTrue(seen("Morning Paper") && seen("Εσπερινά Νέα")); shot("79-topics-one")
        type("#zzz"); until("nothing") { seen("Nothing found.") }
        // No connection: this device's articles, and it says so.
        desk.net = Connection.OFFLINE; app.api.base = "http://127.0.0.1:1/"; type("#news"); until("here only") { seen("Only this device was searched") && seen("On this device") && seen("Harbour bridge reopens") }; assertFalse(seen("On the server"))
    }
    /** Every source on a page of its own, each with its switch; found by words, kind and country, or those that are on. */
    @Test fun choosingSources() = test {
        val names = { app.catalog.map { it.name }.filter { n -> words().any { it.endsWith(n) } }.toSet() }; val all = app.catalog.filter(app::offered).map { it.name }.toSet()
        press("Settings"); assertEquals(emptySet(), names(), "no list of them here"); assertTrue(seen("0 sources get synced")); assertTrue(seen("Last successful sync: None yet")); shot("70-settings-none")
        press("Edit sources"); assertEquals<Screen>(Screen.Sources, app.stack.last()); until("the page alone") { !seen("Delete offline data") }; assertEquals(all, names()); assertFalse(words().any { it == "Yours" }, "signed in only"); shot("71-sources")
        for (q in listOf("εσπερινα", "esperina", "φανταστικη")) { type(q); until("only it for $q: ${names()}") { names() == setOf("Εσπερινά Νέα") } }; shot("72-sources-search")
        type("zzz"); until("none") { names().isEmpty() && seen("Nothing found.") }; press("Clear")
        press("Podcasts"); assertTrue("Test Talks" in names() && "Morning Paper" !in names()); press("Country"); assertTrue(seen("All countries")); shot("73-countries"); press("Greece"); until("none there") { names().isEmpty() }; press("All"); assertEquals(setOf("Εσπερινά Νέα"), names())
        // Kept while a show's episodes are looked at; gone when it's opened anew.
        press("Greece"); press("United Kingdom"); press("All episodes"); assertTrue(app.stack.last() is Screen.Show); app.back(); draw(); assertEquals("GB", app.picking.land)
        press("Enabled"); until("none is on") { seen("No source is on yet") }; press("All")
        press("Morning Paper"); until("came") { app.note?.stays == true && app.progress == null && of("morning").isNotEmpty() }; assertTrue(seen("Sync Morning Paper")); app.note = null; shot("74-source-added")
        press("Enabled"); until("only it") { names() == setOf("Morning Paper") }; shot("76-enabled")
        // Turned off: it stays, to turn on again; gone when the list is another.
        press("Morning Paper"); until("gone") { app.items.isEmpty() && app.settings.sites.isEmpty() }; assertEquals(setOf("Morning Paper"), names()); assertFalse(seen("Sync Morning Paper")); press("All"); press("Enabled"); until("none again") { names().isEmpty() }
        app.back(); until("Settings") { !seen("No source is on yet") }; press("Edit sources"); assertEquals(Picking(), app.picking); until("all again") { names() == all }
        // Without a connection: the list is here, and nothing is downloaded until asked.
        desk.net = Connection.OFFLINE; app.home(); app.go(Screen.Sources); draw(); assertEquals(all, names()); press("Morning Paper"); assertEquals(listOf("morning"), app.settings.sites); draw(1800); assertTrue(app.items.isEmpty()); assertNull(app.progress)
        desk.net = Connection.WIFI; app.syncNow(); until("came") { of("morning").isNotEmpty() && app.progress == null }
    }

    /** Settings say what is here, and when a sync last went well: one where every source answered. */
    /** A few articles take little, not nothing. */
    @Test fun aLittleSpace() = test("morning") {
        press("Settings"); until("measured") { app.takes["morning"] != null && !seen("…") }; assertTrue(app.takes["morning"]!! in 1 until 104_858, "${app.takes}")
        assertTrue("0.1 MB" in words(), "${words()}"); shot("78-sources-little")
    }

    @Test fun howTheSourcesGo() {
        var fails = false
        test("morning", "talks", "clips", answers = { path, _ -> if (fails && path == "/api/articles/batch") """{"sites":{"morning":{"error":"not now"},"talks":{"articles":[]},"clips":{"articles":[]}}}""" else null }) {
            press("Settings"); until("how many") { seen("6 articles") && seen("1 podcast") && seen("1 video") && seen("3 sources get synced") && seen("Last successful sync: just now") }
            until("how much") { app.takes.size == 3 && !seen("…") }; app.takes.values.sum().let { assertTrue(seen(mb(it)), "${mb(it)} in ${words()}") }; shot("77-sources")
            // An episode without its file isn't here.
            app.store.deleteFile(of("talks").single().article.media!!.url!!); app.store.changes.value++; until("one less") { seen("0 podcasts") }
            val before = now() - 2 * HOUR; app.store.setMeta("lastSync", "$before"); app.store.setMeta("goodSync", "$before")
            fails = true; app.syncNow(); until("tried") { app.progress == null && app.note != null }; until("not a good one") { seen("Last successful sync: 2 hours ago") }; assertTrue(app.lastSync!! > before)
            desk.net = Connection.OFFLINE; app.syncNow(); draw(); assertTrue(seen("Last successful sync: 2 hours ago")); desk.net = Connection.WIFI
            fails = false; app.syncNow(); until("good again") { app.progress == null && seen("Last successful sync: just now") }
            val again = App(desk); until("opened again") { again.ready }; assertEquals(app.goodSync, again.goodSync); again.scope.cancel()
        }
    }

    /** Settings and the sources open at their top, and are where they were after a page over them. */
    @Test fun opensAtTheTop() = test("talks") {
        val down = suspend { nodes().last { SemanticsActions.ScrollBy in it.config }.config[SemanticsActions.ScrollBy].action!!(0f, 900f).let { }; draw() }
        val at = { nodes().filter { SemanticsProperties.VerticalScrollAxisRange in it.config }.maxOf { it.config[SemanticsProperties.VerticalScrollAxisRange].value() } }
        press("Settings"); assertEquals(0f, at()); down(); assertTrue(at() > 0f); app.go(Screen.Sources); draw(900); app.back(); draw(900); assertTrue(at() > 0f, "where it was")
        app.home(); draw(900); press("Settings"); draw(900); assertEquals(0f, at(), "at the top")
    }

    /** The sources' icons are there before anything is synced: Settings shows them first. */
    @Test fun iconsBeforeASync() {
        val asked = java.util.concurrent.ConcurrentLinkedQueue<String>(); val broken = MutableStateFlow(true)
        val sites = """{"sites":[{"id":"morning","name":"Morning Paper","articles":6,"logo":"logo/morning.webp?v=1"},{"id":"evening","name":"Other Paper","articles":6,"logo":"logo/evening.webp?v=1"},{"id":"talks","name":"Plain Talks","kind":"podcast","articles":2}]}"""
        test(answers = { path, _ -> asked += path.trimStart('/'); if (path == "/api/sites") sites else if (path == "/logo/morning.webp" || (path == "/logo/evening.webp" && !broken.value)) "an icon" else null }) {
            val shows = { initials: String -> words().any { it == initials } }
            app.go(Screen.Sources); until("the first icon, without going anywhere") { seen("Morning Paper") && !shows("MP") }
            assertTrue(shows("OP"), "one that failed shows its letters"); assertTrue(shows("PT"), "one without an icon too")
            // The connection is back: only the one that's missing is asked for.
            asked.clear(); broken.value = false; desk.net = Connection.OFFLINE; desk.net = Connection.CELLULAR
            until("the other icon") { !shows("OP") }; assertTrue(shows("PT"))
            assertEquals(listOf("logo/evening.webp"), asked.filter { it.startsWith("logo/") })
            assertFalse(asked.any { it.startsWith("api/articles") || it.startsWith("api/sync") || it.startsWith("api/batch") }, "$asked"); assertTrue(app.items.isEmpty()); assertNull(app.lastSync)
            // Opened again: they are here, and not asked for.
            asked.clear(); app.refresh().join(); delay(300); assertEquals(emptyList(), asked.filter { it.startsWith("logo/") })
        }
    }

    /** The sources' sync buttons and the one at the top stop together, and none is left turning. */
    @Test fun syncButtonsStopTogether() {
        val slow = MutableStateFlow(""); val from = MutableStateFlow(0L)
        test("morning", "evening", answers = { path, sent ->
            if (slow.value == "goodbye" && path == "/api/sync" && "done" in sent) { from.value = now(); Thread.sleep(1200) }
            if (slow.value == "votes" && "vote" in path) Thread.sleep(3000)
            if (slow.value == "articles" && path == "/api/articles/batch") Thread.sleep(900)
            null
        }) {
            val rows = { listOf("morning", "evening").filter(app::isSyncing) }
            // The server is slow to hear that it's over.
            slow.value = "goodbye"; app.syncNow(); until("under way") { app.progress != null }; assertEquals(listOf("morning", "evening"), rows())
            until("the top one stopped") { app.progress == null }; assertEquals(emptyList(), rows(), "stopped with it"); assertTrue(from.value > 0)
            // Pressed as a sync has just ended, with the votes still on their way: it syncs, and stops.
            slow.value = "votes"; app.syncNow(); until("under way") { app.progress != null }; until("over") { app.progress == null }
            app.syncOne("morning"); until("its turn") { app.progress != null }; until("over") { app.progress == null }; delay(200); assertEquals(emptyList(), rows())
            // One waits for another, which is turned off: the one that waited goes on, and stops.
            slow.value = "articles"; app.syncOne("morning"); until("under way") { app.progress != null }; app.syncOne("evening"); assertEquals(listOf("morning", "evening"), rows())
            app.note = null; app.turn(listOf("morning"), false); until("the other one's turn") { app.progress != null && rows() == listOf("evening") }
            until("over") { app.progress == null }; delay(200); assertEquals(emptyList(), rows()); assertTrue(of("morning").isEmpty())
            // Stopped before it began.
            app.syncNow(); assertNotNull(app.progress); app.stopSync(); until("stopped") { app.progress == null }; delay(300); assertEquals(emptyList(), rows())
            // Stopped by hand: none waits.
            app.turn(listOf("morning"), true); until("under way") { app.progress != null }; app.syncOne("evening"); app.stopSync(); until("stopped") { app.progress == null }; delay(1500); assertEquals(emptyList(), rows()); assertNull(app.progress)
        }
    }

    /** Settings, a sync, home and back: once it's over nothing on the screen moves. */
    @Test fun nothingTurnsAfterComingBack() = test("morning", "evening", answers = { path, _ -> if (path == "/api/articles/batch") Thread.sleep(2500); null }) {
        val frame = { scene.render(System.nanoTime()).encodeToData(EncodedImageFormat.PNG)!!.bytes }
        val moves = suspend { val a = frame(); draw(150); !a.contentEquals(frame()) }
        app.go(Screen.Options); draw(800)
        press("Sync now"); assertNotNull(app.progress); app.home(); draw(500); app.go(Screen.Options); draw(700)
        assertNotNull(app.progress, "still under way"); assertTrue(moves(), "turning"); shot("44-back-while-syncing")
        until("over") { app.progress == null }; app.note = null; draw(1500)
        assertFalse(moves(), "still"); shot("45-back-after-sync")
    }
}
