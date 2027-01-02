package app.offlinepress

import io.ktor.client.engine.okhttp.OkHttp
import kotlinx.coroutines.*
import okio.FileSystem
import okio.Path.Companion.toOkioPath
import java.nio.file.Files
import kotlin.test.*

/** Against a real server with made-up sources: apps/test.sh starts it. */
class SyncTest {
    private val dir = Files.createTempDirectory("op").toFile().toOkioPath()
    private val desk = Desk(dir)
    private val store = Store(dir)
    private val api = Api(OkHttp, store).apply { base = System.getenv("OP_TEST_SERVER") ?: error("run apps/test.sh") }
    private val sync = Sync(api, store, desk)
    private fun test(sites: List<String>, change: Settings.() -> Settings = { this }, run: suspend () -> Unit) = runBlocking {
        withTimeout(30_000) { store.saveSettings(Settings(sites = sites).change()); run() }
    }
    @AfterTest fun clean() { FileSystem.SYSTEM.deleteRecursively(dir) }

    @Test fun bringsArticlesWithTheirPictures() = test(listOf("morning", "evening")) {
        val r = sync.run()
        val items = store.items()
        assertEquals(emptyList(), r.errors)
        assertTrue(r.added > 3); assertEquals(r.added, items.size)
        assertEquals(items.sortedByDescending { it.article.publishedAt }.map { it.id }, items.map { it.id }, "newest first")
        for (i in items) { val whole = store.item(i.id)!!; assertTrue(whole.article.content!!.isNotEmpty()); whole.article.image?.let { assertTrue(store.has(it), "picture of ${i.article.title}") } }
        assertTrue(items.any { it.article.lang == "el" })
        assertNotNull(store.meta("lastSync"))
        assertEquals(0, sync.run().added, "nothing twice")
    }
    @Test fun noPicturesUntilWanted() = test(listOf("morning"), { copy(downloadImages = false) }) {
        assertTrue(sync.run().added > 3)
        val pictures = store.items().flatMap { picturesOf(store.item(it.id)!!.article) }.distinct()
        assertTrue(pictures.isNotEmpty()); assertTrue(pictures.none { store.has(it) })
        // On again: the next sync brings those of the articles that are here.
        store.saveSettings(store.settings().copy(downloadImages = true, inlineImageDays = 0)); assertEquals(0, sync.run().added)
        assertTrue(pictures.all { store.has(it) })
    }
    @Test fun readAndStarredStay() = test(listOf("morning")) {
        sync.run()
        val (a, b) = store.items()
        store.setRead(listOf(a.id), true); store.setStarred(b.id, true)
        // As if the server sent them all again.
        store.setMeta("cursor:morning", "0"); sync.run()
        assertTrue(store.items().first { it.id == a.id }.read); assertTrue(store.items().first { it.id == b.id }.starred)
    }
    @Test fun episodesComeAndGo() = test(listOf("talks", "clips"), { copy(keepEpisodes = 1, keepVideos = 1) }) {
        sync.run()
        val e = store.items().first { it.article.siteId == "talks" }
        val file = e.article.media!!.url!!
        assertEquals(e.article.media.bytes, FileSystem.SYSTEM.metadata(store.file(file)).size)
        assertEquals("video", store.items().first { it.article.siteId == "clips" }.article.kind)
        // Finished: its file goes, it stays listed, and a sync doesn't bring it back.
        store.setPosition(e.id, 0.0, true)
        assertEquals(1, sync.deleteFinished(null)); assertFalse(store.has(file))
        sync.run()
        assertFalse(store.has(file)); assertTrue(store.items().any { it.id == e.id })
    }
    @Test fun onMobileDataEpisodesWait() = test(listOf("talks")) {
        desk.net = Connection.CELLULAR
        val r = sync.run()
        assertTrue(r.mediaSkipped > 0); assertEquals(0, r.media)
    }
    /** Out of the house in the middle of a sync: the episode under way comes, the others wait. */
    @Test fun wifiGoneMeanwhile() = test(listOf("talks", "clips")) {
        val leave = CoroutineScope(Dispatchers.Default).launch { sync.progress.collect { if (it?.phase == "media") desk.net = Connection.CELLULAR } }
        val r = sync.run(); leave.cancel()
        assertEquals(1, r.media); assertEquals(1, r.mediaSkipped)
        desk.net = Connection.WIFI; assertEquals(1, sync.run().media)
        // Chosen by hand: they wait for Wi-Fi too, unless they were chosen on mobile data.
        val e = store.items().first { it.article.siteId == "talks" }.article
        store.delete(listOf(e.id)); store.collectGarbage(); store.setList("picks", listOf(e.id)); desk.net = Connection.CELLULAR
        val picks = Picks(CoroutineScope(SupervisorJob() + Dispatchers.Main), api, store, sync, desk)
        withContext(Dispatchers.Main) {
            picks.resume(); while (picks.states[e.id]?.state != Pick.State.WAITING) delay(20)
            delay(300); assertFalse(store.has(e.media!!.url!!))
            picks.pick(listOf(e.id)).join(); while (picks.states[e.id] != null) delay(20)
            assertTrue(store.has(e.media.url))
        }
    }
    @Test fun aSourceTurnedOffLeavesNothing() = test(listOf("morning", "evening")) {
        sync.run()
        val star = store.items().first { it.article.siteId == "morning" }; store.setStarred(star.id, true)
        store.saveSettings(Settings(sites = listOf("evening"))); sync.run()
        assertEquals(listOf(star.id), store.items().filter { it.article.siteId == "morning" }.map { it.id }, "only the starred one")
    }
    @Test fun aDownloadCutOffGoesOn() = test(listOf("talks"), { copy(downloadMedia = false) }) {
        sync.run()
        val url = store.items().first().article.media!!.url!!; val to = store.file(url)
        api.download(url, to); val whole = FileSystem.SYSTEM.read(to) { readByteString() }
        FileSystem.SYSTEM.delete(to)
        FileSystem.SYSTEM.write(to.parent!! / "${to.name}.high.part") { write(whole.substring(0, whole.size / 2)) }
        val got = api.download(url, to, resume = true)
        assertEquals((whole.size - whole.size / 2).toLong(), got, "only the rest")
        assertEquals(whole, FileSystem.SYSTEM.read(to) { readByteString() })
    }
    @Test fun stoppedHalfway() = test(listOf("morning", "talks", "clips")) {
        val job = CoroutineScope(Dispatchers.Default).launch { sync.run() }
        while (sync.progress.value == null) delay(1)
        job.cancelAndJoin()
        assertNull(sync.progress.value)
        sync.run() // our turn was given back; what's missing comes
        for (i in store.items()) { i.article.image?.let { assertTrue(store.has(it)) }; i.article.media?.url?.let { assertTrue(store.has(it)) } }
    }
    @Test fun signsIn() = test(emptyList()) {
        assertNull(api.me().user)
        assertTrue(api.login("test@example.com", "en").ok)
        assertTrue(api.me().user!!.admin)
        api.logout(); assertNull(api.me().user)
    }
    /** As apps/seed.mjs left them: a source of their own, and links they asked for. */
    @Test fun ownSourcesAndRequests() = test(emptyList()) {
        assertTrue(api.login("other@example.com", "en").ok)
        val own = api.sites().sites.single { it.custom }; assertEquals("My Weekly", own.name)
        val me = api.me(); assertEquals(setOf("pending", "added", "declined"), me.requests.map { it.status }.toSet()); assertNotNull(me.sourceMax)
        api.cancelRequest(me.requests.first { it.status == "pending" }.id); assertTrue(api.me().requests.none { it.status == "pending" })
        api.cancelRequest(me.requests.first { it.status == "declined" }.id); assertEquals(setOf("added"), api.me().requests.map { it.status }.toSet())
        val r = api.addSource("https://nowhere.example", false); assertNull(r.source); assertNotNull(r.error) // the test server reads nothing from outside
        assertEquals("url", api.addSource("nonsense", false).error)
        api.removeSource(own.id); assertTrue(api.sites().sites.none { it.custom })
    }
    @Test fun votesReachTheOthers() = test(listOf("evening"), { copy(keepDays = 2) }) {
        sync.run()
        val votes = Votes(api, store); votes.load()
        val (a, b) = store.items()
        votes.vote(a.id, 1); votes.vote(b.id, -1); assertFalse(votes.mine[a.id]!!.sent)
        votes.send(false)
        assertTrue(votes.mine[a.id]!!.sent); assertTrue(a.id in votes.recommended); assertFalse(b.id in votes.recommended)
        // Recommended articles stay past their time; the rest go. After another start they're still known.
        val old = store.items().map { it.article.copy(fetchedAt = now() - 30 * DAY) }; store.add(old)
        sync.prune(store.settings()); assertEquals(listOf(a.id), store.items().map { it.id })
        assertEquals(1, Votes(api, store).apply { load() }.of(a.id))
        votes.vote(a.id, 0); votes.send(false); assertFalse(a.id in votes.recommended); assertNull(votes.mine[a.id])
    }
    @Test fun votesFollowTheAccount() = test(emptyList()) {
        api.login("voter@example.com", "en"); val id = api.search("library").articles.first().id
        Votes(api, store).apply { load(); vote(id, 1); send(true) }
        val dir2 = Files.createTempDirectory("op").toFile().toOkioPath(); val store2 = Store(dir2); val api2 = Api(OkHttp, store2).apply { base = api.base }
        api2.login("voter@example.com", "en"); val there = Votes(api2, store2).apply { load(); send(true) }
        assertEquals(1, there.of(id)); there.vote(id, 0); there.send(true); FileSystem.SYSTEM.deleteRecursively(dir2)
    }
    /** Read on one device of the account, read on the other: what's there already, and what comes with a sync. */
    @Test fun readsFollowTheAccount() = test(listOf("morning")) {
        val reads = Marks.reads(api, store); sync.run(); val (a, b, c) = store.items().map { it.id }
        suspend fun read(s: Store) = s.items().filter { it.read }.map { it.id }.toSet()
        store.setRead(listOf(a), true); reads.send(null); assertNull(store.meta("readsToSend"), "not signed in: sent, to be counted")
        // With no connection it waits; then signed in, all of it is the account's.
        val on = api.base; api.base = "http://127.0.0.1:9/"; reads.set(listOf(b), true, null); reads.send(null); assertNotNull(store.meta("readsToSend")); api.base = on
        reads.set(listOf(b), false, null); reads.send(null); assertNull(store.meta("readsToSend")); assertNull(api.marks("reads", "read", null, 0, emptyMap()))
        api.login("reads@example.com", "en"); val me = api.me().user!!.id; reads.send(me); assertNull(store.meta("readsToSend"))
        val dir2 = Files.createTempDirectory("op").toFile().toOkioPath(); val store2 = Store(dir2); val api2 = Api(OkHttp, store2).apply { base = api.base }
        try {
            api2.login("reads@example.com", "en"); store2.saveSettings(Settings(sites = listOf("morning"))); Sync(api2, store2, desk).run()
            assertEquals(setOf(a), read(store2), "comes as read")
            val there = Marks.reads(api2, store2); there.send(me)
            reads.set(listOf(b), true, me); reads.send(me); val before = store2.changes.value; there.send(me); assertEquals(setOf(a, b), read(store2)); assertTrue(store2.changes.value > before, "the lists hear of it")
            there.set(listOf(b), false, me); there.send(me); reads.send(me); assertEquals(setOf(a), read(store))
            // Without a line it waits; the later of the two stays.
            val at = api.base; api.base = "http://127.0.0.1:9/"; reads.set(listOf(c), true, me); reads.send(me); assertNotNull(store.meta("readsToSend")); delay(5)
            there.set(listOf(c), true, me); there.set(listOf(c), false, me); there.send(me); api.base = at; reads.send(me); assertEquals(setOf(a), read(store)); assertNull(store.meta("readsToSend"))
            // Another account here: what this one read isn't sent as its own.
            api.login("reads2@example.com", "en"); val second = api.me().user!!.id; reads.send(second); assertEquals(emptyMap(), api.marks("reads", "read", second, 0, emptyMap())!!.reads)
        } finally { FileSystem.SYSTEM.deleteRecursively(dir2) }
    }
    /** Starred on one device of the account, starred on the other; without an account they wait here. */
    @Test fun starsFollowTheAccount() = test(listOf("morning")) {
        val stars = Marks.stars(api, store); sync.run(); val (a, b, c) = store.items().map { it.id }
        suspend fun starred(s: Store) = s.items().filter { it.starred }.map { it.id }.toSet()
        store.setStarred(a, true); stars.send(null); stars.set(listOf(b), true, null); stars.send(null); assertNotNull(store.meta("starsToSend"), "not signed in: nothing goes")
        api.login("stars@example.com", "en"); val me = api.me().user!!.id
        // No connection: it waits.
        val on = api.base; api.base = "http://127.0.0.1:9/"; stars.send(me); assertNotNull(store.meta("starsToSend")); api.base = on
        stars.send(me); assertNull(store.meta("starsToSend"))
        val dir2 = Files.createTempDirectory("op").toFile().toOkioPath(); val store2 = Store(dir2); val api2 = Api(OkHttp, store2).apply { base = api.base }
        try {
            api2.login("stars@example.com", "en"); store2.saveSettings(Settings(sites = listOf("morning"))); Sync(api2, store2, desk).run()
            assertEquals(setOf(a, b), starred(store2), "come with their star")
            val there = Marks.stars(api2, store2); there.send(me); there.set(listOf(a), false, me); there.set(listOf(c), true, me); there.send(me)
            stars.send(me); assertEquals(setOf(b, c), starred(store))
            // Another account here: this one's stars aren't sent as its own.
            api.login("stars2@example.com", "en"); val second = api.me().user!!.id; stars.send(second); assertEquals(emptyMap(), api.marks("stars", "starred", second, 0, emptyMap())!!.stars)
        } finally { FileSystem.SYSTEM.deleteRecursively(dir2) }
    }
    @Test fun sizes() = test(listOf("morning", "talks")) {
        val need = api.storage(store.settings(), listOf("morning", "talks", "clips")).sizes
        assertEquals(setOf("morning", "talks", "clips"), need.keys)
        assertEquals(emptyMap(), store.bytesOfSites())
        sync.run()
        val takes = store.bytesOfSites(); assertEquals(setOf("morning", "talks"), takes.keys)
        val file = store.items().first { it.article.siteId == "talks" }.article.media!!.bytes!!
        assertTrue(takes["talks"]!! >= file, "its file is in it"); assertTrue(takes["talks"]!! < file + 50_000)
    }
    @Test fun pickedEpisodes() = test(listOf("talks"), { copy(downloadMedia = false) }) {
        assertEquals(12, api.episodes("talks").episodes.size)
        sync.run(); val e = store.items().single().article
        val picks = Picks(CoroutineScope(SupervisorJob() + Dispatchers.Main), api, store, sync, desk)
        withContext(Dispatchers.Main) {
            picks.pick(listOf(e.id, "nothing-like-it")).join()
            while (picks.states[e.id] != null || store.list("picks").isNotEmpty()) delay(20)
            assertEquals(Pick.State.FAILED, picks.states["nothing-like-it"]?.state)
            assertTrue(store.has(e.media!!.url!!)); assertTrue(store.items().single().picked)
            // Turned off or old, it stays: it was asked for by name.
            sync.prune(Settings(sites = emptyList())); assertEquals(listOf(e.id), store.items().map { it.id })
            // Offline: it waits, and goes on when there's a connection.
            store.delete(listOf(e.id)); store.collectGarbage(); store.setList("picks", listOf(e.id)); desk.net = Connection.OFFLINE
            picks.resume(); assertEquals(Pick.State.WAITING, picks.states[e.id]?.state)
            desk.net = Connection.WIFI; picks.resume()
            while (picks.states[e.id] != null) delay(20)
            assertTrue(store.has(e.media.url))
            // Dropped before it's here: nothing is left of it.
            store.delete(listOf(e.id)); store.collectGarbage(); picks.pick(listOf(e.id)).join(); picks.drop(listOf(e.id)).join()
            delay(500); assertTrue(store.items().isEmpty()); assertTrue(picks.states[e.id] == null)
        }
    }
    @Test fun searches() = test(emptyList()) {
        assertTrue(api.search("bridge").articles.isNotEmpty())
        assertEquals("bridge" in api.article(api.search("bridge").articles.first().id).title.lowercase(), true)
    }

    /** More articles than one answer holds: the sources whose turn didn't come are asked for again, in the same sync. */
    @Test fun moreThanOneAnswer() = test(listOf("a", "b", "c", "d")) {
        val all = "abcd".flatMap { s -> (1..7).map { Article("$s$it".padEnd(24, '0'), "$s", "Title $it", content = "<p>Text</p>", publishedAt = now() - it * 1000L, fetchedAt = now() - 10_000 + it) } }
        var asked = 0
        val full = com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/") { x ->
                val got = x.requestBody.readBytes().decodeToString()
                val body = when (x.requestURI.path) {
                    "/api/sites" -> json.encodeToString(SitesAnswer.serializer(), SitesAnswer("abcd".map { Site(id = "$it", name = "$it") }))
                    "/api/sync" -> """{"state":"go"}"""
                    "/api/articles/batch" -> {
                        asked++; var left = 10 // as the server does (apiArticlesBatch)
                        val want = kotlinx.serialization.json.Json.parseToJsonElement(got).let { it as kotlinx.serialization.json.JsonObject }["sites"] as kotlinx.serialization.json.JsonObject
                        json.encodeToString(BatchAnswer.serializer(), BatchAnswer(want.mapValues { (id, v) ->
                            val from = v.toString().toLong(); val rest = all.filter { it.siteId == id && it.fetchedAt > from }
                            val some = rest.take(left); left -= some.size
                            BatchPage(some, rest.size > some.size, some.lastOrNull()?.fetchedAt ?: from)
                        }))
                    }
                    else -> "{}"
                }.toByteArray()
                x.responseHeaders.add("Content-Type", "application/json"); x.sendResponseHeaders(200, body.size.toLong()); x.responseBody.use { it.write(body) }
            }
            start()
        }
        api.base = "http://127.0.0.1:${full.address.port}/"
        val r = sync.run(); full.stop(0)
        assertEquals(emptyList(), r.errors); assertEquals(28, store.items().size); assertEquals(3, asked)
    }
    @Test fun cleansUpFiles() = test(emptyList()) {
        val put = { p: String -> FileSystem.SYSTEM.write(store.file(p)) { writeUtf8("x") }; Unit }
        val pics = (0 until 450).map { "img/" + it.toString(16).padStart(8, '0') }
        store.add(pics.chunked(2).mapIndexed { i, (a, b) -> Article("$i".padEnd(24, 'x'), "s", image = a, content = "<p><img src=\"/$b\"></p>", media = if (i == 0) Media("media/one.mp3") else null) })
        (pics + listOf("img/ffff", "media/one.mp3", "media/one.mp3.low.part", "media/two.mp3", "media/two.mp3.high.part", "img/eeee")).forEach(put)
        // One that comes while it cleans keeps its picture, though that was there before.
        coroutineScope { launch { store.collectGarbage() }; launch(start = CoroutineStart.UNDISPATCHED) { store.add(listOf(Article("new".padEnd(24, 'x'), "s", image = "img/eeee"))) } }
        assertTrue(pics.all(store::has)); assertTrue(store.has("img/eeee")); assertTrue(store.has("media/one.mp3")); assertTrue(store.has("media/one.mp3.low.part"))
        assertFalse(store.has("img/ffff")); assertFalse(store.has("media/two.mp3")); assertFalse(store.has("media/two.mp3.high.part"))
        // Sizes are remembered, and follow what changes.
        fun fresh() = runBlocking { Store(dir).bytesOfSites() to Store(dir).bytesUsed() }
        suspend fun same() { val f = fresh(); assertEquals(f.first, store.bytesOfSites()); assertEquals(f.second, store.bytesUsed()) }
        same(); val before = store.bytesOfSites()["s"]!!
        store.add(listOf(Article("1".padEnd(24, 'x'), "s", content = "<p>Another text, longer than it was, and no picture</p>"), Article("n2", "t", content = "Τ"))); same()
        store.delete(listOf("2".padEnd(24, 'x'))); store.collectGarbage(); same(); assertTrue(store.bytesOfSites()["s"]!! < before)
        FileSystem.SYSTEM.write(store.file("media/one.mp3")) { writeUtf8("longer") }; same()
        store.clear(); same(); assertEquals(emptyMap(), store.bytesOfSites())
    }

    @Test fun flags() {
        assertEquals("🇬🇷 Τα νέα της γειτονιάς", Site("a", "Τα νέα της γειτονιάς", country = "GR").flagged); assertEquals("🇬🇧 B", Site("b", "B", country = "gb").flagged)
        assertEquals("C", Site("c", "C").flagged); assertEquals("c.example", Site("c", "C", url = "https://www.c.example/x/y").host)
    }

    /** An episode whose smaller files aren't ready must not stop everything else. */
    @Test fun sizesNotReady() {
        val a = json.decodeFromString<Article>("""{"id":"1","siteId":"s","media":{"url":"media/1.mp3","type":"audio/mpeg","bytes":900,"sizes":{"medium":null,"low":300},"duration":null}}""")
        assertEquals(900, a.media!!.size("medium")); assertEquals(300, a.media.size("low"))
        assertEquals(a, json.decodeFromString<Article>(json.encodeToString(Article.serializer(), a)))
    }
}
