package app.offlinepress

import io.ktor.client.engine.okhttp.OkHttp
import kotlinx.coroutines.flow.MutableStateFlow
import okio.Path

/** This computer, as the "phone" of the tests. */
class Desk(override val dataDir: Path) : Platform {
    /** Changed, with a connection: the app hears of it, as from Android. */
    @Volatile var net = Connection.WIFI
        set(v) { val was = field; field = v; if (v != was && v != Connection.OFFLINE) online.forEach { it() } }
    private val online = java.util.concurrent.CopyOnWriteArrayList<() -> Unit>()
    override fun whenOnline(run: () -> Unit) { online += run }
    /** Where the last thing played started, and where it played from: a file here, or an address. */
    var from = 0.0
    var played = ""
    val shared = mutableListOf<String>()
    val opened = mutableListOf<String>()
    override val engine = OkHttp
    override var language = "en"
    override val player = object : Player {
        override val state = MutableStateFlow(Playing())
        override fun play(item: Item, source: String, artwork: String?, siteName: String, from: Double) { this@Desk.from = from; played = source; state.value = Playing(item.id, true, 65.0, item.article.media?.duration ?: 100.0) }
        override fun toggle() {}
        override fun seek(to: Double) {}
        override fun stop() { state.value = Playing() }
    }
    override fun connection() = net
    override var chosenLanguage: String? = null
    override fun chooseLanguage(language: String) { if (chosenLanguage != null) chosenLanguage = language }
    val said = mutableListOf<String>()
    override fun syncing(text: String?, part: Float?) {}
    override fun synced(text: String) { said += text }
    /** When the next sync by itself is asked for. */
    var next: Long? = null
    override fun syncAt(ms: Long?) { next = ms }
    override var version: Version? = null
    override var releases = ""
    var allowed = true
    override var canInstall = true
    var asked = 0
    override fun mayInstall() = allowed
    override fun askToInstall() { asked++ }
    /** What was handed over to be installed, and what the system says to it. */
    val installed = mutableListOf<okio.ByteString>()
    var refused: String? = null
    override suspend fun install(file: Path): String? { installed += okio.FileSystem.SYSTEM.read(file) { readByteString() }; return refused }
    override fun share(title: String, url: String) { shared += url }
    override fun open(url: String) { opened += url }
    override fun date(ms: Long, language: String, dayOnly: Boolean) = java.text.SimpleDateFormat(if (dayOnly) "EEEE d MMMM" else "d MMM yyyy, HH:mm", java.util.Locale.forLanguageTag(language)).format(ms)
}
