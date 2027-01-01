package app.offlinepress

import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import java.text.Normalizer
import java.util.*

// Only what the tests need.
@Composable actual fun VideoSurface(player: Player, modifier: Modifier, full: Boolean, setFull: (Boolean) -> Unit) {}
@Composable actual fun inSmallWindow() = false
/** The page asked for, and how to say it failed. */
var serverPage: Pair<String, () -> Unit>? = null
@Composable actual fun ServerPage(server: String, page: String, session: String, modifier: Modifier, failed: () -> Unit) { SideEffect { serverPage = server + page to failed } }
@Composable actual fun OnBack(enabled: Boolean, back: () -> Unit) {}
/** The tests' finger, going back. */
val backGesture = MutableStateFlow<Flow<BackSwipe>?>(null)
@Composable actual fun OnBackGesture(enabled: Boolean, back: suspend (Flow<BackSwipe>) -> Unit) {
    val g by backGesture.collectAsState(); val run by rememberUpdatedState(back)
    if (enabled) LaunchedEffect(g) { g?.let { run(it) } }
}
actual fun now() = System.currentTimeMillis()
actual fun startOfDay(ms: Long): Long = Calendar.getInstance().run { timeInMillis = ms; set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0); timeInMillis }
actual fun newId(): String = UUID.randomUUID().toString()
actual fun countryName(code: String, language: String): String = Locale.Builder().setRegion(code).build().getDisplayCountry(Locale.forLanguageTag(language))
actual fun stripAccents(text: String): String = Normalizer.normalize(text, Normalizer.Form.NFD).replace(Regex("\\p{M}+"), "")
