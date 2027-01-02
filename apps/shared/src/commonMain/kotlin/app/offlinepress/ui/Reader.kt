package app.offlinepress.ui

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.offlinepress.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlin.math.ceil

@Composable fun Reader(app: App, id: String) {
    var full by remember { mutableStateOf<Item?>(null) }
    var blocks by remember { mutableStateOf<List<Block>>(emptyList()) }
    var missing by remember { mutableStateOf<String?>(null) }
    val kept = app.items.find { it.id == id } // here: with its latest read and starred state
    val again = app.reread[id] ?: 0
    var asked by remember(id) { mutableStateOf(false) } // "Load images"
    val load = asked || app.settings.downloadImages
    LaunchedEffect(id, kept != null, again) {
        // Not on the device (from a search): read from the server.
        val item = app.store.item(id) ?: try {
            Item(runCatching { app.api.article(id) }.getOrElse { app.api.episode(id) })
        } catch (e: Exception) { missing = if (app.platform.connection() == Connection.OFFLINE) t("You are offline") else t("Article not found"); null }
        if (item != null) { blocks = withContext(Dispatchers.Default) { blocksOf(item.article.content ?: "") }; full = item; if (kept != null) app.loadWhole(item) }
    }
    Column(Modifier.fillMaxSize()) {
        val item = full
        if (item == null) { TopBar(app, "") ; missing?.let { Empty(it, "", null) {} }; return@Column }
        val a = item.article; val read = kept?.read == true; val starred = kept?.starred == true
        Row(Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            IconBtn(Icons.back, t("Back")) { app.back() }
            Spacer(Modifier.weight(1f))
            val size = { d: Float -> app.save(app.settings.copy(fontScale = (app.settings.fontScale + d).coerceIn(.8f, 1.6f))) }
            TextButton({ size(-.1f) }) { Text("A−", color = c.ink) }
            TextButton({ size(.1f) }) { Text("A+", color = c.ink) }
            IconBtn(Icons.share, t("Share")) { app.shareLink(a) }
            if (kept != null) {
                IconBtn(Icons.tick, if (read) t("Mark as unread") else t("Mark as read"), if (read) c.ok else c.ink) { if (read) { app.setRead(listOf(id), false); app.say(t("Marked as unread")) } else app.doneAndNext(id) }
                IconBtn(if (starred) Icons.starred else Icons.star, if (starred) t("Unstar") else t("Star"), if (starred) c.star else c.ink) { app.setStarred(id, !starred) }
            }
        }
        val scale = app.settings.fontScale; val list = rememberLazyListState()
        val lead = a.image?.takeIf { a.media != null || blocks.take(2).none { it is Block.Picture } }
        val more = !load && remember(a, blocks) { (listOfNotNull(lead) + blocks.filterIsInstance<Block.Picture>().map { it.path }).any { !app.store.has(it) } }
        val side = sides()
        if (a.media != null) Line() else ReadLine(list, remember(a, blocks, scale, load) {
            listOf(120f + textHeight(a.title.length, 24, 34, scale) + (if (lead != null && load) PICTURE else 0f)) + blocks.map { heightOf(it, scale, load) }
        })
        val page = @Composable {
            LazyColumn(Modifier.fillMaxSize().background(c.paper), list, contentPadding = PaddingValues(start = 16.dp + side, end = 16.dp + side, top = 12.dp, bottom = 96.dp)) {
                item {
                    Text(capitals(app.siteName(a.siteId)), color = c.accent, fontSize = 13.sp, letterSpacing = 1.sp)
                    Text(a.title, Modifier.padding(vertical = 6.dp).semantics { heading() }, fontFamily = Serif, fontWeight = FontWeight.Bold, fontSize = 28.sp * scale, lineHeight = 34.sp * scale)
                    Hint(listOfNotNull(a.byline?.ifBlank { null }, app.platform.date(a.publishedAt, language, false), if (a.media != null) lengthOf(a) else t("{n} min read", "n" to a.minutes)).joinToString(" · "))
                    if (app.site(a.siteId)?.isShow == true) Link(if (app.site(a.siteId)?.kind == "video") t("All videos of {show} ›", "show" to app.siteName(a.siteId)) else t("All episodes of {show} ›", "show" to app.siteName(a.siteId))) { app.go(Screen.Show(a.siteId)) }
                    if (more) Link(t("Load images")) { if (app.platform.connection() == Connection.OFFLINE) app.say(t("Connect to the internet to load them")) else asked = true }
                    if (a.media != null) Media(app, kept ?: item, kept != null, load)
                    else if (lead != null) Picture(app, lead, Modifier.fillMaxWidth().padding(top = 16.dp).clip(RoundedCornerShape(12.dp)), false, load = load)
                }
                itemsIndexed(blocks) { _, b -> SelectionContainer { BlockView(app, b, scale, load) } }
                if (app.site(a.siteId)?.limited == true && !item.whole) item {
                    Hint(t("Limited access: this site shares only the start of its articles."), Modifier.padding(top = 14.dp))
                    if (kept?.whole == true) Link(t("Reload article")) { app.readAgain(id) }
                    else a.url?.let { url -> Link(t("Read the rest on the site ↗")) { app.platform.open(url) } }
                }
                item {
                    a.url?.let { url -> Link(t("Open original ↗"), Modifier.padding(top = 20.dp), 15.sp) { app.platform.open(url) } }
                    if (kept != null) { Box(Modifier.padding(top = 16.dp)) { Line() }; EndRow(app, a, starred) }
                    if (kept == null && a.siteId !in app.settings.sites && app.site(a.siteId) != null) Btn(t("Add {name}", "name" to app.siteName(a.siteId)), { app.turn(listOf(a.siteId), true); app.say(t("Added {name} · downloading its latest", "name" to app.siteName(a.siteId))) }, modifier = Modifier.padding(top = 12.dp))
                }
            }
        }
        if (kept != null) Swipe({ app.doneAndNext(id) }, { app.setStarred(id, !starred) }, starred, false, page) else page()
    }
}

/**
 * How much of the article has been read: the bar's lower edge fills up, to the end of its text; empty when it all fits the
 * screen. Only what's on the screen has a real height, so the rest is counted by about how high it will be (`heights`).
 */
@Composable private fun ReadLine(list: LazyListState, heights: List<Float>) {
    val accent = c.accent; val faint = c.faint
    Box(Modifier.fillMaxWidth().height(1.dp).background(faint).drawBehind {
        val part = readPart(list, heights) ?: return@drawBehind
        val high = 3.dp.toPx(); val from = Offset(0f, size.height - high)
        drawRect(faint, from, size.copy(height = high)); drawRect(accent, from, size.copy(size.width * part, high))
    })
}
private fun readPart(list: LazyListState, heights: List<Float>): Float? {
    val at = list.layoutInfo; val first = at.visibleItemsInfo.firstOrNull() ?: return null; val last = at.visibleItemsInfo.last()
    fun height(i: Int) = heights.getOrElse(i) { 0f } // what follows the text doesn't count
    val above = heights.take(first.index).sum() + height(first.index) * (-first.offset.toFloat() / first.size.coerceAtLeast(1)).coerceIn(0f, 1f)
    val below = heights.drop(last.index + 1).sum() + height(last.index) * ((last.offset + last.size - at.viewportEndOffset).toFloat() / last.size.coerceAtLeast(1)).coerceIn(0f, 1f)
    return if (above + below <= 0f) null else above / (above + below)
}
private const val PICTURE = 240f
private fun textHeight(letters: Int, inLine: Int, line: Int, scale: Float) = ceil(letters * scale / inLine) * line * scale + 16f
private fun heightOf(b: Block, scale: Float, load: Boolean) = when (b) {
    is Block.Paragraph -> textHeight(b.text.text.length, 40, 29, scale)
    is Block.Heading -> textHeight(b.text.text.length, 30, 28, scale)
    is Block.Bullet -> textHeight(b.text.text.length, 38, 29, scale)
    is Block.Caption -> textHeight(b.text.text.length, 50, 20, scale)
    is Block.Code -> 20f * b.text.lines().size + 40f
    is Block.Row -> textHeight(b.cells.maxOfOrNull { it.text.length } ?: 0, 40 / b.cells.size.coerceAtLeast(1) + 1, 22, scale)
    is Block.Picture -> if (load) PICTURE else 0f
    Block.Rule -> 30f
}

/** The end of the article: back, 👍 and 👎, share, star, and on to the next one. */
@Composable private fun EndRow(app: App, a: Article, starred: Boolean) = Row(Modifier.fillMaxWidth().padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
    IconBtn(Icons.back, t("Back")) { app.back() }
    Spacer(Modifier.weight(1f))
    val question = when (a.kind) { "video" -> t("Should more people watch this video?"); "podcast" -> t("Should more people listen to this episode?"); else -> t("Should more people read this article?") }
    val mine = app.votes.of(a.id)
    IconBtn(Icons.up, question + " " + t("Yes"), if (mine == 1) c.accent else c.ink, modifier = Modifier.semantics { selected = mine == 1 }) { app.vote(a.id, 1) }
    IconBtn(Icons.down, question + " " + t("No"), if (mine == -1) c.accent else c.ink, modifier = Modifier.semantics { selected = mine == -1 }) { app.vote(a.id, -1) }
    IconBtn(Icons.share, t("Share")) { app.shareLink(a) }
    IconBtn(if (starred) Icons.starred else Icons.star, if (starred) t("Unstar") else t("Star"), if (starred) c.star else c.ink) { app.setStarred(a.id, !starred) }
    IconBtn(Icons.next, t("Mark as read and open the next unread")) { app.doneAndNext(a.id) }
}

/** The player: from the device when its file is here, else from the server. */
@Composable private fun Media(app: App, item: Item, kept: Boolean, load: Boolean) {
    val m = item.article.media ?: return
    val stored = kept && !item.article.later // later: the server gets it first, as one never here
    val there = m.streamUrl != null || (m.url != null && !item.article.later)
    val now by app.player.state.collectAsState()
    val mine = now.id == item.id && !now.ended
    val here = m.url?.let { app.store.has(it) } == true
    Column(Modifier.fillMaxWidth().padding(top = 16.dp)) {
        if (m.isVideo && mine) VideoSurface(app.player, Modifier.fillMaxWidth().aspectRatio(16 / 9f).clip(RoundedCornerShape(12.dp)), false) { app.fullscreen = it }
        else item.article.image?.let { Picture(app, it, Modifier.fillMaxWidth().then(if (m.isVideo) Modifier.aspectRatio(16 / 9f) else Modifier.heightIn(max = 260.dp)).clip(RoundedCornerShape(12.dp)), load = load) }
        if (there) Controls(app, item, m, mine, now)
        when {
            mine && now.error -> Hint(t("It could not be played."), color = c.accent)
            here -> Hint(t("✓ Saved on this device"))
            // How far it is: in the pop-up bar.
            stored && m.url != null -> { val label = t("Download to play offline") + " · " + mb(m.size(app.settings.quality)); if (item.id in app.fetching) Hint(label) else Link(label) { app.fetch(item) } }
            // Not on the device: chosen from here, as from its show's list. How far it is: in the pop-up bar.
            !stored -> {
                if (!there) Hint(t("This one plays once it is downloaded."))
                val pick = app.picks.states[item.id]
                if (pick != null && pick.state != Pick.State.FAILED) Link(t("Cancel")) { app.picks.drop(listOf(item.id)) }
                else {
                    if (pick != null) Hint(pick.text, color = c.accent)
                    val size = m.size(app.settings.quality)
                    Link(if (pick != null) t("Try again") else t("Download to play offline") + (if (size > 0) " · " + mb(size) else "")) { if (app.platform.connection() == Connection.OFFLINE) app.say(t("Connect to the internet to download")) else app.picks.pick(listOf(item.id)) }
                }
            }
        }
    }
}

@Composable private fun ColumnScope.Controls(app: App, item: Item, m: app.offlinepress.Media, mine: Boolean, now: Playing) {
    var drag by remember { mutableStateOf<Float?>(null) }
    val length = if (mine && now.duration > 0) now.duration else m.duration ?: 0.0
    val at = if (mine) now.position else app.positionOf(item)
    Slider(drag ?: if (length > 0) (at / length).toFloat().coerceIn(0f, 1f) else 0f, { drag = it }, enabled = mine, onValueChangeFinished = { drag?.let { app.player.seek(it * length) }; drag = null },
        colors = SliderDefaults.colors(c.accent, c.accent, inactiveTrackColor = c.faint, disabledThumbColor = c.muted, disabledActiveTrackColor = c.muted, disabledInactiveTrackColor = c.faint))
    Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) { Hint(clock(drag?.let { it * length } ?: at)); Hint(clock(length)) }
    Box(Modifier.fillMaxWidth(), Alignment.Center) { Row(Modifier, Arrangement.spacedBy(20.dp), Alignment.CenterVertically) {
        IconBtn(Icons.rewind, t("Back 15 seconds"), enabled = mine) { app.player.seek(now.position - 15) }
        FilledIconButton({ if (mine && !now.error) app.player.toggle() else app.play(item) }, Modifier.size(60.dp), colors = IconButtonDefaults.filledIconButtonColors(c.ink, c.paper)) {
            Icon(if (mine && now.playing) Icons.pause else Icons.play, if (mine && now.playing) t("Pause") else t("Play"), Modifier.size(28.dp))
        }
        IconBtn(Icons.forward, t("Forward 30 seconds"), enabled = mine) { app.player.seek(now.position + 30) }
    }
        if (m.isVideo) IconBtn(Icons.full, t("Full screen"), modifier = Modifier.align(Alignment.CenterEnd)) { if (!mine) app.play(item); app.fullscreen = true }
    }
}

@Composable private fun rich(r: Rich): AnnotatedString {
    val accent = c.accent; val faint = c.faint
    return buildAnnotatedString {
        append(r.text)
        for (s in r.spans) when (s.style) {
            Style.BOLD -> addStyle(SpanStyle(fontWeight = FontWeight.Bold), s.from, s.to)
            Style.ITALIC -> addStyle(SpanStyle(fontStyle = FontStyle.Italic), s.from, s.to)
            Style.CODE -> addStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = faint), s.from, s.to)
            Style.LINK -> addLink(LinkAnnotation.Url(s.href!!, TextLinkStyles(SpanStyle(accent, textDecoration = TextDecoration.Underline))), s.from, s.to)
        }
    }
}

@Composable private fun BlockView(app: App, b: Block, scale: Float, load: Boolean) {
    val body = TextStyle(fontFamily = Serif, fontSize = 18.sp * scale, lineHeight = 29.sp * scale)
    when (b) {
        is Block.Paragraph -> if (b.quote) { val line = c.accent; Text(rich(b.text), Modifier.padding(vertical = 8.dp).drawBehind { drawRect(line, size = size.copy(width = 3.dp.toPx())) }.padding(start = 16.dp), color = c.muted, style = body) }
            else Text(rich(b.text), Modifier.padding(vertical = 8.dp), style = body)
        is Block.Heading -> Text(rich(b.text), Modifier.padding(top = 18.dp, bottom = 4.dp).semantics { heading() }, fontFamily = Serif, fontWeight = FontWeight.Bold, fontSize = (if (b.level <= 2) 22 else 19).sp * scale, lineHeight = 28.sp * scale)
        is Block.Bullet -> Row(Modifier.padding(start = (b.depth * 14 - 8).dp, top = 3.dp, bottom = 3.dp)) { Text(b.mark, Modifier.widthIn(min = 22.dp).padding(end = 6.dp), style = body); Text(rich(b.text), style = body) }
        is Block.Picture -> Picture(app, b.path, Modifier.fillMaxWidth().padding(vertical = 10.dp).clip(RoundedCornerShape(10.dp)), false, b.alt, load)
        is Block.Caption -> Text(rich(b.text), Modifier.padding(bottom = 10.dp), color = c.muted, fontSize = 14.sp * scale, lineHeight = 20.sp * scale)
        is Block.Code -> Text(b.text, Modifier.padding(vertical = 8.dp).fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(c.faint).horizontalScroll(rememberScrollState()).padding(12.dp), fontFamily = FontFamily.Monospace, fontSize = 14.sp * scale, lineHeight = 20.sp * scale, softWrap = false)
        is Block.Row -> Column { Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), Arrangement.spacedBy(10.dp)) { b.cells.forEach { Text(rich(it), Modifier.weight(1f), fontSize = 14.sp * scale, lineHeight = 20.sp * scale, fontWeight = if (b.head) FontWeight.Bold else null) } }; Line() }
        Block.Rule -> Box(Modifier.padding(vertical = 14.dp)) { Line() }
    }
}
