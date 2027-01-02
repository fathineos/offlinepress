package app.offlinepress.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.offlinepress.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

val KINDS = listOf("news" to "Articles", "podcast" to "Podcasts", "video" to "Video")

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun Home(app: App) {
    val all = app.items
    val shown = remember(all, app.chip, app.source, app.withRead, app.votes.recommended) { app.shown(all) }
    // The rows, with the start of each day (a number) before its first article: worked out once, not at every drawing.
    val rows = remember(shown, app.chip == "recommended") { buildList<Any> {
        var day = Long.MAX_VALUE
        for (i in shown) { if (app.chip != "recommended" /* ordered by 👍 */ && i.article.publishedAt < day) { day = startOfDay(i.article.publishedAt); add(day) }; add(i) }
    } }
    LaunchedEffect(app.chip) { if (app.chip == "recommended") app.votes.refresh() } // the newest votes
    Column(Modifier.fillMaxSize()) {
        TopBar(app) {
            IconBtn(Icons.ticks, t("Mark all as read"), enabled = shown.any { !it.read }) {
                val ids = shown.filter { !it.read }.map { it.id }
                app.setRead(ids, true)
                app.say(if (app.settings.stressFree) t("Marked as read") else tn(ids.size, "Marked {n} article as read", "Marked {n} articles as read"), t("Undo")) { app.setRead(ids, false) }
            }
            IconBtn(Icons.search, t("Search")) { app.go(Screen.Search) }
            SyncButton(app)
            IconBtn(Icons.settings, t("Settings")) { app.go(Screen.Options) }
        }
        if (app.settings.sites.isEmpty() && all.isEmpty()) { Empty(t("Your newsstand is empty"), t("Pick the sites you want to read. Their articles are saved on this device so you can read them without a connection."), t("Choose sites")) { app.go(Screen.Sources) }; return@Column }
        val list = rememberSaveable(app.chip, app.source, saver = LazyListState.Saver) { LazyListState() }
        // Pulled down: sync. The circle leaves at once; the line at the top says how far it is.
        var pulled by remember { mutableStateOf(false) }
        LaunchedEffect(pulled) { if (pulled) { delay(600); pulled = false } }
        val pull = rememberPullToRefreshState()
        PullToRefreshBox(pulled, { pulled = true; app.syncNow() }, Modifier.fillMaxSize(), pull, indicator = { PullToRefreshDefaults.Indicator(pull, pulled, Modifier.align(Alignment.TopCenter), containerColor = c.card, color = c.accent) }) {
        LazyColumn(Modifier.fillMaxSize(), list, contentPadding = PaddingValues(start = sides(), end = sides(), bottom = 80.dp)) {
            item("status") { Status(app) }
            item("chips") { Chips(app, all) }
            item("sources") { Circles(app, all) }
            if (app.chip != "starred" && (app.source != null || app.chip != "unread")) item("read") {
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), Arrangement.End, Alignment.CenterVertically) { Hint(t("Include read"), Modifier.padding(end = 10.dp)); Toggle(app.withRead) { app.withRead = it } }
            }
            if (shown.isEmpty()) item("none") {
                if (all.isEmpty()) Empty(t("Nothing here yet"), t("Press sync to download the latest."), t("Sync now")) { app.toggleSync() } else Empty(t("All caught up"), t("Nothing unread here."), null) {}
            }
            items(rows, { if (it is Item) it.id else "day$it" }, { it is Item }) { r ->
                if (r is Item) Box(Modifier.animateItem()) { Row(app, r) }
                else Text(capitals(dayLabel(app, r as Long)), Modifier.padding(start = 16.dp, end = 16.dp, top = 18.dp, bottom = 4.dp).semantics { heading() }, color = c.muted, fontSize = 13.sp, letterSpacing = 1.sp)
            }
        }
        }
    }
}

private fun dayLabel(app: App, day: Long): String {
    val today = startOfDay(now())
    return when { day >= today -> t("Today"); day >= startOfDay(today - 1) -> t("Yesterday"); else -> app.platform.date(day, language, true) }
}

@Composable fun Empty(title: String, text: String, action: String?, run: () -> Unit) = Column(Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 56.dp), horizontalAlignment = Alignment.CenterHorizontally) {
    Text(title, fontFamily = Serif, fontWeight = FontWeight.SemiBold, fontSize = 21.sp, textAlign = TextAlign.Center)
    Text(text, Modifier.padding(vertical = 12.dp), color = c.muted, textAlign = TextAlign.Center)
    if (action != null) Btn(action, run)
}

@Composable private fun Status(app: App) {
    val p = app.progress
    Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 10.dp)) {
        Hint(if (p != null) app.describe(p) else app.lastSync?.let { t("Synced {time}", "time" to ago(it)) } ?: t("Not synced yet"), size = 13.sp)
        if (p != null) {
            val part = p.part
            val m = Modifier.fillMaxWidth().padding(top = 6.dp).height(3.dp).clip(CircleShape)
            if (part != null) LinearProgressIndicator({ part }, m, color = c.accent, trackColor = c.faint, drawStopIndicator = {}) else LinearProgressIndicator(m, color = c.accent, trackColor = c.faint)
        }
    }
}

@Composable private fun Chips(app: App, all: List<Item>) {
    val present = KINDS.filter { (k) -> all.any { it.article.kind == k } }
    val chips = buildList {
        add(Triple("unread", t("Unread"), all.count { !it.read }))
        if (app.chip == "starred" || all.any { it.starred }) add(Triple("starred", "★ " + t("Starred"), all.count { it.starred }))
        val up = app.votes.recommended
        if (app.chip == "recommended" || all.any { it.id in up }) add(Triple("recommended", "👍 " + t("Recommended"), all.count { it.id in up && !it.read }))
        if (present.size > 1) present.forEach { (k, label) -> add(Triple(k, t(label), all.count { it.article.kind == k && (app.withRead || !it.read) })) }
    }
    Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 12.dp), Arrangement.spacedBy(8.dp)) {
        for ((id, label, n) in chips) {
            val on = app.chip == id
            Row(Modifier.clip(CircleShape).background(if (on) c.ink else c.card).border(1.dp, if (on) c.ink else c.faint, CircleShape).clickable(role = Role.Button) { app.chip = id; app.source = null }.semantics { selected = on }.padding(horizontal = 15.dp, vertical = 7.dp), Arrangement.spacedBy(5.dp), Alignment.CenterVertically) {
                Text(label, color = if (on) c.paper else c.ink, fontSize = 14.sp, lineHeight = 20.sp)
                if (!app.settings.stressFree && (n > 0 || id == "unread")) Text("$n", color = if (on) c.paper.copy(alpha = .7f) else c.muted, fontSize = 12.sp, lineHeight = 20.sp)
            }
        }
    }
}

/** The sources, as a row of circles under every chip: those with something under it. */
@Composable private fun Circles(app: App, all: List<Item>) {
    val under = { i: Item -> when (app.chip) { "unread" -> true; "starred" -> i.starred; "recommended" -> i.id in app.votes.recommended; else -> i.article.kind == app.chip } }
    val counts = remember(all, app.chip, app.withRead, app.votes.recommended) { all.filter(under).groupBy { it.article.siteId }.mapValues { (_, l) -> l.count { app.chip == "starred" || app.withRead || !it.read } } }
    val number = { n: Int -> if (app.settings.stressFree) 0 else n } // 0 isn't shown
    val ids = counts.keys.sortedBy { id -> KINDS.indexOfFirst { it.first == app.site(id)?.kind } }
    if (app.source == null && (ids.isEmpty() || all.distinctBy { it.article.siteId }.size < 2)) return
    LazyRow(contentPadding = PaddingValues(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        item { Circle(t("All"), number(counts.values.sum()), app.source == null, { app.source = null }) { Box(Modifier.fillMaxSize().background(c.card).border(1.dp, c.faint, CircleShape), Alignment.Center) { Icon(Icons.list, null, Modifier.size(22.dp)) } } }
        items(ids, { it }) { id -> Circle(app.site(id)?.label ?: id, number(counts[id] ?: 0), app.source == id, { app.source = if (app.source == id) null else id }) { Face(app, id) } }
    }
}

@Composable private fun Circle(label: String, count: Int, on: Boolean, choose: () -> Unit, face: @Composable () -> Unit) =
    Column(Modifier.width(72.dp).clip(RoundedCornerShape(12.dp)).clickable(onClick = choose).semantics { selected = on }.padding(4.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Box {
            Box(Modifier.size(58.dp).border(2.dp, if (on) c.accent else Color.Transparent, CircleShape).padding(4.dp).clip(CircleShape)) { face() }
            if (count > 0) Text(if (count > 999) "999+" else "$count", Modifier.align(Alignment.TopEnd).offset(x = 6.dp).clip(CircleShape).background(c.paper).padding(2.dp).clip(CircleShape).background(c.ink).padding(horizontal = 6.dp, vertical = 1.dp),
                color = c.paper, fontSize = 11.sp, lineHeight = 14.sp, fontWeight = FontWeight.Bold)
        }
        Text(label, Modifier.padding(top = 2.dp), color = if (on) c.ink else c.muted, fontSize = 12.sp, lineHeight = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, fontWeight = if (on) FontWeight.Bold else null)
    }

@Composable fun Face(app: App, id: String, size: TextUnit = 17.sp) {
    val site = app.site(id); val logo = remember(site?.logo, app.logos, app.files) { site?.logo?.takeIf { app.store.has(it) } }
    if (logo != null) coil3.compose.AsyncImage(app.store.file(logo), null, Modifier.fillMaxSize().clip(CircleShape))
    else Box(Modifier.fillMaxSize().background(faceColor(id)), Alignment.Center) { Text(initials(site?.label ?: id), color = Color.White, fontFamily = Serif, fontWeight = FontWeight.Bold, fontSize = size) }
}

@Composable private fun Row(app: App, i: Item) {
    val a = i.article
    Swipe(onLeft = { app.setRead(listOf(i.id), !i.read) }, onRight = { app.setStarred(i.id, !i.starred) }, starred = i.starred, rowBackground = true) {
        Column(Modifier.background(c.paper).clickable { app.go(Screen.Read(i.id)) }.semantics {
            // What the swipes do, for a screen reader.
            customActions = listOf(CustomAccessibilityAction(if (i.read) t("Mark as unread") else t("Mark as read")) { app.setRead(listOf(i.id), !i.read); true }, CustomAccessibilityAction(if (i.starred) t("Unstar") else t("Star")) { app.setStarred(i.id, !i.starred); true })
        }.padding(horizontal = 16.dp)) {
            Row(Modifier.padding(vertical = 14.dp).graphicsLayer { alpha = if (i.read) .6f else 1f }, Arrangement.spacedBy(14.dp)) {
                Column(Modifier.weight(1f)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(app.site(a.siteId)?.label ?: a.siteId, Modifier.weight(1f, false), color = c.accent, fontSize = 13.sp, lineHeight = 18.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(ago(a.publishedAt) + " · " + lengthOf(a) + (if (app.chip == "recommended") app.votes.recommended[i.id]?.let { " · 👍 ${it.up}" } ?: "" else ""), color = c.muted, fontSize = 13.sp, lineHeight = 18.sp, maxLines = 1)
                        if (i.starred) Text("★", color = c.star, fontSize = 13.sp, lineHeight = 18.sp)
                    }
                    Text(a.title, Modifier.padding(top = 3.dp), fontFamily = Serif, fontWeight = FontWeight.Bold, fontSize = 18.sp, lineHeight = 23.sp, maxLines = 4, overflow = TextOverflow.Ellipsis)
                    a.excerpt?.takeIf { it.isNotBlank() }?.let { Text(it, Modifier.padding(top = 4.dp), color = c.muted, fontSize = 14.sp, lineHeight = 20.sp, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                }
                a.image?.takeIf { app.store.has(it) }?.let { Picture(app, it, Modifier.size(92.dp).clip(RoundedCornerShape(10.dp))) }
            }
            Line()
        }
    }
}

/** Swiped left: done (a tick). Swiped right: a star. Up and down scroll as usual. */
@Composable fun Swipe(onLeft: () -> Unit, onRight: () -> Unit, starred: Boolean, rowBackground: Boolean, content: @Composable () -> Unit) {
    val x = remember { Animatable(0f) }
    val scope = rememberCoroutineScope()
    val haptic = LocalHapticFeedback.current
    val left by rememberUpdatedState(onLeft); val right by rememberUpdatedState(onRight)
    Box {
        if (x.value != 0f) {
            val toStar = x.value > 0
            Box(Modifier.matchParentSize().background(if (!rowBackground) Color.Transparent else if (toStar) c.star else c.ok).padding(horizontal = 24.dp), if (toStar) Alignment.CenterStart else Alignment.CenterEnd) {
                Icon(if (toStar) (if (starred) Icons.star else Icons.starred) else Icons.tick, null, Modifier.size(28.dp), tint = if (rowBackground) Color.White else if (toStar) c.star else c.ok)
            }
        }
        Box(Modifier.graphicsLayer { translationX = x.value }.pointerInput(Unit) {
            val far = 72.dp.toPx()
            var at = 0f; var past = false
            detectHorizontalDragGestures(
                onDragStart = { at = x.value; past = false },
                onDragEnd = { scope.launch { if (at < -far) left() else if (at > far) right(); x.animateTo(0f) } },
                onDragCancel = { scope.launch { x.animateTo(0f) } },
            ) { change, d -> 
                change.consume(); at = (at + d).coerceIn(-far * 2, far * 2)
                // Felt when letting go would do it.
                if ((at < -far || at > far) != past) { past = !past; if (past) haptic.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate) }
                val to = at; scope.launch { x.snapTo(to) }
            }
        }) { content() }
    }
}

@Composable fun Toggle(on: Boolean, enabled: Boolean = true, change: (Boolean) -> Unit) = Switch(on, change, enabled = enabled,
    colors = SwitchDefaults.colors(checkedTrackColor = c.ok, checkedThumbColor = Color.White, uncheckedTrackColor = c.faint, uncheckedThumbColor = Color.White, uncheckedBorderColor = Color.Transparent))
