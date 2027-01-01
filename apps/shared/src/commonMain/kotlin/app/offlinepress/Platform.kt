package app.offlinepress

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import io.ktor.client.engine.HttpClientEngineFactory
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import okio.Path

enum class Connection { WIFI, CELLULAR, OFFLINE }

/** What each system does its own way. */
interface Platform {
    val engine: HttpClientEngineFactory<*>
    /** The app's own folder: nobody else reads it, and the system doesn't clear it. */
    val dataDir: Path
    /** The device's language: "el", "en"… */
    val language: String
    val player: Player
    fun connection(): Connection
    /** Each time there is a connection again. */
    fun whenOnline(run: () -> Unit) {}
    /** The language chosen for this app in the system's own settings: "auto", "en" or "el"; null where there is no such setting. */
    val chosenLanguage: String? get() = null
    fun chooseLanguage(language: String) {}
    /** A sync starts, goes on (a line saying how far, and which part of it is done if known) or ends (null): keep the app going meanwhile. */
    fun syncing(text: String?, part: Float? = null)
    /** A sync ended by itself: said outside the app when it isn't on the screen. */
    fun synced(text: String)
    /** Start [App.syncBySelf] at this time, also with the app closed; null: not any more. */
    fun syncAt(ms: Long?) {}
    /** This app, where it may put in a newer version of itself; null: it can't. */
    val version: Version? get() = null
    /** GitHub's list of this app's versions. */
    val releases: String get() = "https://api.github.com/repos/fathineos/offlinepress/releases?per_page=20"
    /** False where nobody may turn that on, as on some work phones. */
    val canInstall: Boolean get() = true
    /** The system lets this app install its own updates; [askToInstall] opens the system's page for that. */
    fun mayInstall() = false
    fun askToInstall() {}
    /** Puts in the newer version in [file]: the app ends. It returns when that didn't happen: why, or null if they said no. */
    suspend fun install(file: Path): String? = null
    fun share(title: String, url: String)
    fun open(url: String)
    /** "28 Dec 2026, 14:05", or "Monday 28 December" for a day's heading. */
    fun date(ms: Long, language: String, dayOnly: Boolean): String
}

data class Playing(val id: String? = null, val playing: Boolean = false, val position: Double = 0.0, val duration: Double = 0.0, val ended: Boolean = false, val error: Boolean = false)

/** Podcasts and videos. They go on playing with the screen off, with controls on the lock screen. */
interface Player {
    val state: StateFlow<Playing>
    /** [source]: a file's path, or an address. */
    fun play(item: Item, source: String, artwork: String?, siteName: String, from: Double)
    fun toggle()
    fun seek(to: Double)
    fun stop()
}

/** The video itself. [full]: over the whole screen, sideways, with controls of its own. */
@Composable expect fun VideoSurface(player: Player, modifier: Modifier, full: Boolean, setFull: (Boolean) -> Unit)
/** Only the video is to be drawn: the app is a small window over others. */
@Composable expect fun inSmallWindow(): Boolean
/** A page of the server's website, signed in with [session]; its other links open outside. [failed]: it couldn't be loaded. */
@Composable expect fun ServerPage(server: String, page: String, session: String, modifier: Modifier, failed: () -> Unit)
@Composable expect fun OnBack(enabled: Boolean, back: () -> Unit)
/** How far a back gesture is (0 to 1), and from which side of the screen. */
data class BackSwipe(val part: Float, val fromLeft: Boolean)
/** Going back with the gesture followed: the flow ends when it's done, and is cancelled when the finger goes back. */
@Composable expect fun OnBackGesture(enabled: Boolean, back: suspend (Flow<BackSwipe>) -> Unit)
expect fun now(): Long
/** Midnight at the start of this moment's day, here. */
expect fun startOfDay(ms: Long): Long
expect fun newId(): String
/** "GR" → "Greece", in this language. */
expect fun countryName(code: String, language: String): String
/** Greek and other accents off: "Ειδήσεις" → "Ειδησεις". */
expect fun stripAccents(text: String): String
