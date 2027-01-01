package app.offlinepress

import androidx.compose.runtime.*
import kotlinx.coroutines.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
import okio.*

/** A version of this app; [code] is the number that only goes up. */
@Serializable data class Version(val code: Int, val name: String, val url: String = "", val size: Long = 0, val sha256: String = "", /** Where people can download it themselves. */ val page: String = "")

/** The newest of GitHub's [releases] that has this app, with its checksum. */
internal fun newest(releases: String): Version? = json.parseToJsonElement(releases).jsonArray.map { it.jsonObject }
    .filter { r -> r["tag_name"]!!.jsonPrimitive.content.startsWith("android-v") && listOf("draft", "prerelease").none { r[it]?.jsonPrimitive?.booleanOrNull == true } }
    .flatMap { r -> r["assets"]!!.jsonArray.map { it to (r["html_url"]?.jsonPrimitive?.contentOrNull ?: "") } }.mapNotNull { (a, page) ->
        val file = a.jsonObject; val text = { k: String -> file[k]?.jsonPrimitive?.contentOrNull }
        val (name, code) = Regex("""offlinepress-([\d.]+)-(\d+)\.apk""").matchEntire(text("name") ?: "")?.destructured ?: return@mapNotNull null
        val sum = text("digest")?.takeIf { it.startsWith("sha256:") }?.substringAfter(':') ?: return@mapNotNull null
        Version(code.toInt(), name, text("browser_download_url") ?: return@mapNotNull null, file["size"]?.jsonPrimitive?.longOrNull ?: 0, sum, page)
    }.maxByOrNull { it.code }

/** New versions of this app: looked for once a day when it's opened, downloaded and installed only when asked. */
class Updates(private val app: App) {
    private val store = app.store; private val platform = app.platform
    private val dir = platform.dataDir / "update"
    /** Newer than this one. */
    var found by mutableStateOf<Version?>(null); private set
    /** Its × was pressed: not said again, until the next one. */
    private var closed by mutableStateOf(0)
    /** They were told that Android asks for a permission. */
    var asking by mutableStateOf(false)
    /** On Android's page for it now. */
    private var allowing = false
    /** They didn't allow it, or the system didn't take it: said where to download it instead. */
    private var refused by mutableStateOf(false)
    private var failed by mutableStateOf(false)
    private var tried = 0L
    private var checking: Job? = null
    /** What the pop-up bar offers. */
    val offered get() = found?.takeIf { it.code != closed && KEY !in app.fetching && KEY !in app.waits }

    /** It can't be put in from here. */
    val byThem get() = failed || refused || !platform.canInstall
    /** What is said of [v]. */
    fun about(v: Version) = if (byThem) t("Version {version} is available at {address}", "version" to v.name, "address" to v.page.substringAfter("://")) else t("Version {version} is available", "version" to v.name)
    val button get() = if (byThem) t("Open") else t("Update")
    fun go() { val v = found ?: return; if (byThem) platform.open(v.page) else update() }

    private val loaded = CompletableDeferred<Unit>()
    suspend fun load() {
        val mine = platform.version ?: return
        closed = store.meta("updateClosed")?.toInt() ?: 0
        found = store.meta("update")?.let { runCatching { json.decodeFromString<Version>(it) }.getOrNull() }?.takeIf { it.code > mine.code }
        val before = store.meta("version")?.toInt(); store.setMeta("version", "${mine.code}")
        if (before != null && before < mine.code) app.say(t("Updated to version {version}", "version" to mine.name))
        if (found == null) withContext(Dispatchers.IO) { runCatching { FileSystem.SYSTEM.deleteRecursively(dir) } } // installed
        loaded.complete(Unit)
    }
    /** On the screen, at first or again. Not when Android starts the app for a sync by itself. */
    fun cameBack() {
        if (allowing) { allowing = false; refused = !platform.mayInstall(); if (!refused) update() }
        else if (refused && platform.mayInstall()) refused = false // turned on later
        look()
    }
    private fun look() { if (platform.version != null && now() - tried > HOUR) app.scope.launch { loaded.await(); if (now() - (store.meta("updateChecked")?.toLong() ?: 0) > 24 * HOUR) check(false) } }

    /** [byHand]: says what came of it. */
    fun check(byHand: Boolean) {
        val mine = platform.version ?: return
        if (checking?.isActive == true && !byHand) return
        if (platform.connection() == Connection.OFFLINE) { if (byHand) app.say(t("You are offline")); return }
        checking?.cancel(); tried = now()
        checking = app.scope.launch {
            if (byHand) app.waits[CHECK] = t("Looking for a new version…")
            try {
                val new = newest(app.api.page(platform.releases))?.takeIf { it.code > mine.code }
                if (new?.code != found?.code) failed = false
                found = new; store.setMeta("update", new?.let { json.encodeToString(it) }); store.setMeta("updateChecked", "${now()}")
                if (byHand) { if (new == null) app.say(t("You have the latest version")) else closed = 0 }
            } catch (e: CancellationException) { throw e } catch (e: Exception) { if (byHand) app.say(t("Could not check for a new version. Please try again.")) }
            finally { if (byHand) app.waits.remove(CHECK) }
        }
    }
    fun close() { closed = found?.code ?: return; app.scope.launch { store.setMeta("updateClosed", "$closed") } }

    fun notAllowed() { asking = false; refused = true }
    fun allow() { asking = false; allowing = true; platform.askToInstall() }

    /** Downloads it, or what is left of it, and hands it to the system, which asks them, and closes the app to put it in. */
    fun update() {
        val v = found ?: return
        if (KEY in app.fetching || KEY in app.waits) return
        if (!platform.mayInstall()) { asking = true; return }
        val file = dir / "${v.code}.apk"
        app.fetches[KEY] = app.scope.launch {
            try {
                if (!whole(file, v)) {
                    if (platform.connection() == Connection.OFFLINE) { app.say(t("Connect to the internet to download")); return@launch }
                    app.fetching[KEY] = Fetching(0, v.size)
                    app.api.download(v.url, file, resume = true) { got, _ -> app.fetching[KEY]?.let { app.fetching[KEY] = it.copy(got = got) } }
                    if (!whole(file, v)) { withContext(Dispatchers.IO) { FileSystem.SYSTEM.delete(file) }; throw IOException(t("the file is damaged")) }
                }
                app.fetching.remove(KEY); app.waits[KEY] = t("Installing. The app closes; then open it again.")
                platform.install(file)?.let { failed = true; app.say(t("The update could not be installed: {error}", "error" to it)) }
            } catch (e: CancellationException) { throw e } catch (e: Exception) { app.say(t("Download failed: {error}", "error" to e.message)) }
            finally { app.fetching.remove(KEY); app.waits.remove(KEY); app.fetches.remove(KEY) }
        }
    }
    private suspend fun whole(file: Path, v: Version) = withContext(Dispatchers.IO) {
        val fs = FileSystem.SYSTEM
        fs.exists(file) && HashingSink.sha256(blackholeSink()).let { sum -> fs.source(file).buffer().use { it.readAll(sum) }; sum.hash.hex() == v.sha256 }
    }
    private companion object { const val KEY = "update"; const val CHECK = "updateCheck" }
}
