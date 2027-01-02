package app.offlinepress.ui

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.*

/** The web app's colours (public/styles.css). */
data class Colors(val paper: Color, val card: Color, val ink: Color, val muted: Color, val faint: Color, val accent: Color, val ok: Color, val star: Color, val info: Color, val infoLine: Color, val dark: Boolean)
private val Light = Colors(Color(0xFFF6F1E7), Color(0xFFFFFDF8), Color(0xFF1F2A37), Color(0xFF5F6B78), Color(0xFFE4DDCF), Color(0xFFC8553D), Color(0xFF2F7A55), Color(0xFFE8A400), Color(0xFFE2E4E7), Color(0xFFCFD3D8), false)
private val Dark = Colors(Color(0xFF14181D), Color(0xFF1B2027), Color(0xFFE7E2D8), Color(0xFF9AA3AD), Color(0xFF2A313A), Color(0xFFE07A5F), Color(0xFF2F7A55), Color(0xFFF2C14E), Color(0xFF323840), Color(0xFF3F4650), true)
val LocalColors = staticCompositionLocalOf { Light }
val c: Colors @Composable @ReadOnlyComposable get() = LocalColors.current
val Serif = FontFamily.Serif

@Composable fun Theme(theme: String, content: @Composable () -> Unit) {
    val dark = if (theme == "auto") isSystemInDarkTheme() else theme == "dark"
    val k = if (dark) Dark else Light
    val scheme = (if (dark) darkColorScheme() else lightColorScheme()).copy(
        primary = k.accent, background = k.paper, surface = k.paper, onSurface = k.ink, onBackground = k.ink, onSurfaceVariant = k.muted,
        surfaceContainer = k.card, surfaceContainerHigh = k.card, surfaceContainerHighest = k.faint, outline = k.muted, outlineVariant = k.faint)
    CompositionLocalProvider(LocalColors provides k) {
        MaterialTheme(colorScheme = scheme) { CompositionLocalProvider(LocalContentColor provides k.ink, LocalTextStyle provides TextStyle(fontSize = 16.sp, lineHeight = 24.sp), content = content) }
    }
}

/** Line icons, from the same paths as the web app's. */
object Icons {
    private fun line(d: String, fill: Boolean = false) = ImageVector.Builder(defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f)
        .addPath(PathParser().parsePathString(d).toNodes(), fill = if (fill) SolidColor(Color.Black) else null, stroke = SolidColor(Color.Black), strokeLineWidth = 1.8f, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round).build()
    private const val STAR = "M12 3.5l2.6 5.3 5.9 .9 -4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1 -5.8L3.5 9.7l5.9 -.9z"
    val back = line("M15 5l-7 7 7 7")
    val next = line("M9 5l7 7-7 7")
    val tick = line("M5 12.5l4.5 4.5L19 7.5")
    val ticks = line("M2.5 12.5l4 4L15 8M10.5 15.5l1 1L20.5 7.5")
    val star = line(STAR)
    val starred = line(STAR, true)
    val share = line("M12 14.5V3.5M7.5 8L12 3.5 16.5 8M6 11.5H5v8h14v-8h-1")
    val search = line("M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0 -13M15.5 15.5L20.5 20.5")
    val sync = line("M20 12a8 8 0 0 1-14.3 4.9M4 12a8 8 0 0 1 14.3-4.9M18.5 3v4.5H14M5.5 21v-4.5H10")
    val restore = line("M4 12a8 8 0 1 0 2.6-5.9M4 4.5v4.5h4.5")
    val stop = line("M7 7h10v10H7z")
    val settings = line("M4 7h9M17 7h3M4 17h3M11 17h9M13 7a2 2 0 1 0 4 0a2 2 0 1 0 -4 0M7 17a2 2 0 1 0 4 0a2 2 0 1 0 -4 0")
    val up = line("M7.5 10.5l3.6-6.8a1.9 1.9 0 0 1 3.3 1.6l-1 4.2h5.2a2 2 0 0 1 2 2.4l-1.3 6.2a2 2 0 0 1-2 1.6H7.5zM3.5 10.5h4v9.2h-4z")
    val down = line("M7.5 13.5l3.6 6.8a1.9 1.9 0 0 0 3.3-1.6l-1-4.2h5.2a2 2 0 0 0 2-2.4l-1.3-6.2a2 2 0 0 0-2-1.6H7.5zM3.5 13.5h4V4.3h-4z")
    val pencil = line("M4 20l1-4.5L16.5 4a2.1 2.1 0 0 1 3 3L8 18.5 4 20zM14.5 6l3.5 3.5")
    val trash = line("M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13")
    val leave = line("M14 4H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h8M10 12h10M16.5 8.5L20 12l-3.5 3.5")
    val plus = line("M12 5v14M5 12h14")
    val list = line("M4 6h16M4 12h16M4 18h16")
    val clock = line("M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM12 7.5V12l3 2")
    val close = line("M6 6l12 12M18 6L6 18")
    val send = line("M4 12l16-7-6 15-3-6.5z")
    val full = line("M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5")
    val play = line("M8 5.5v13l11-6.5z", true)
    val pause = line("M8 5.5v13M16 5.5v13")
    val rewind = line("M11 6l-7 6 7 6zM20 6l-7 6 7 6z")
    val forward = line("M13 6l7 6-7 6zM4 6l7 6-7 6z")
}

@Composable fun IconBtn(icon: ImageVector, label: String, tint: Color = c.ink, enabled: Boolean = true, modifier: Modifier = Modifier, onClick: () -> Unit) =
    IconButton(onClick, modifier.size(44.dp), enabled) { Icon(icon, label, Modifier.size(24.dp), tint = if (enabled) tint else tint.copy(alpha = .35f)) }

@Composable fun Btn(text: String, onClick: () -> Unit, enabled: Boolean = true, danger: Boolean = false, modifier: Modifier = Modifier) = Button(onClick, modifier, enabled, RoundedCornerShape(10.dp),
    if (danger) ButtonDefaults.buttonColors(Color.Transparent, c.accent) else ButtonDefaults.buttonColors(c.ink, c.paper, c.ink.copy(alpha = .4f), c.paper),
    border = if (danger) BorderStroke(1.dp, c.accent) else null) { Text(text, fontWeight = FontWeight.SemiBold) }

@Composable fun Link(text: String, modifier: Modifier = Modifier, size: TextUnit = 14.sp, onClick: () -> Unit) =
    Text(text, modifier.clickable(onClick = onClick).padding(vertical = 6.dp), color = c.accent, fontSize = size, textDecoration = androidx.compose.ui.text.style.TextDecoration.Underline)

/** Beside the text on a wide screen, so that lines stay as long as on the web (760). */
@Composable fun sides(): Dp { val wide = LocalWindowInfo.current.containerSize.width; return with(LocalDensity.current) { ((wide.toDp() - 760.dp) / 2).coerceAtLeast(0.dp) } }

@Composable fun Title(text: String, modifier: Modifier = Modifier) = Text(text, modifier.padding(top = 24.dp, bottom = 6.dp).semantics { heading() }, fontFamily = Serif, fontWeight = FontWeight.Bold, fontSize = 20.sp)
@Composable fun Hint(text: String, modifier: Modifier = Modifier, color: Color = c.muted, size: TextUnit = 14.sp) = Text(text, modifier, color = color, fontSize = size, lineHeight = size * 1.4)

/** A card with rows, as in the web app's settings. */
@Composable fun Panel(content: @Composable ColumnScope.() -> Unit) = Column(
    Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(c.card).border(1.dp, c.faint, RoundedCornerShape(14.dp)), content = content)
@Composable fun Line() = Box(Modifier.fillMaxWidth().height(1.dp).background(c.faint))

private val FACES = listOf(0xFF2F6FB5, 0xFF2F7A55, 0xFF8A4FA3, 0xFFB34A34, 0xFF1F7480, 0xFF8A5F10, 0xFF5B5FC7, 0xFFB0456B, 0xFF4D6B2F, 0xFF7A4A2F).map { Color(it) }
/** The same colour as in the web app: a sum of the id's letters. */
fun faceColor(id: String) = FACES[(id.fold(7u) { n, ch -> n * 31u + ch.code.toUInt() } % 10u).toInt()]
fun initials(name: String): String {
    val words = name.split(' ', '-', '.', '|').filter { w -> w.firstOrNull()?.isLetterOrDigit() == true }
    return (if (words.size > 1) "${words[0].first()}${words[1].first()}" else name.filter { it.isLetterOrDigit() }.take(2)).uppercase()
}
