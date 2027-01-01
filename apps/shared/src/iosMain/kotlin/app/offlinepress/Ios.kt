package app.offlinepress

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import platform.Foundation.*

// The shared code already compiles for iPhone. Still to write there: a Platform (AVPlayer, background downloads,
// sharing), the video's view, and the Xcode project.
@Composable actual fun VideoSurface(player: Player, modifier: Modifier, full: Boolean, setFull: (Boolean) -> Unit) {}
@Composable actual fun inSmallWindow() = false
@Composable actual fun ServerPage(server: String, page: String, session: String, modifier: Modifier, failed: () -> Unit) {}
@Composable actual fun OnBack(enabled: Boolean, back: () -> Unit) {}
@Composable actual fun OnBackGesture(enabled: Boolean, back: suspend (kotlinx.coroutines.flow.Flow<BackSwipe>) -> Unit) {}
actual fun now(): Long = (NSDate().timeIntervalSince1970 * 1000).toLong()
actual fun startOfDay(ms: Long): Long = (NSCalendar.currentCalendar.startOfDayForDate(NSDate.dateWithTimeIntervalSince1970(ms / 1000.0)).timeIntervalSince1970 * 1000).toLong()
actual fun newId(): String = NSUUID().UUIDString.lowercase()
actual fun countryName(code: String, language: String): String = NSLocale(language).displayNameForKey(NSLocaleCountryCode, code) ?: code
@Suppress("CAST_NEVER_SUCCEEDS")
actual fun stripAccents(text: String): String = (text as NSString).stringByFoldingWithOptions(NSDiacriticInsensitiveSearch, null)
