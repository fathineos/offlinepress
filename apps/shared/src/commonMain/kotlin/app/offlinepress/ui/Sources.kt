package app.offlinepress.ui

import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.*
import androidx.compose.ui.layout.layout
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.offlinepress.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What each source takes, and [needs], kept up to date while a page shows it. */
@Composable fun KeepSizes(app: App, needs: Boolean) {
    val s = app.settings
    LaunchedEffect(Unit) { app.refresh() }
    // What each source needs with these settings, asked again when one of them changes.
    if (needs) LaunchedEffect(app.catalog.map { it.id }, s.downloadMedia, s.quality, s.downloadImages, s.inlineImageDays, s.keepDays, s.keepEpisodes, s.keepVideos) { delay(150); app.askNeeds() }
    val idle by remember { derivedStateOf { app.progress == null } } // not every step of a download
    LaunchedEffect(app.items, app.files, idle) { if (idle) { delay(300); app.measure() } }
    val importing = app.catalog.any { it.importing }
    if (importing) LaunchedEffect(Unit) { while (true) { delay(15_000); app.refresh() } }
}

/** A source in a list: its icon, flag, name, address, what it is, how much of it is here, its own sync button and its switch. */
@Composable private fun SourceRow(app: App, x: Site, mine: Map<String, Int>, on: Boolean) = Option(x.flagged, null, { app.turn(listOf(x.id), !on) }, face = { Face(app, x.id) }, beside = x.host.takeIf { it != x.name }, below = {
    x.description?.let { Hint(it, size = 13.sp) }
    if (x.custom || x.limited) Hint(listOfNotNull(if (x.custom) t("Your source") else null, if (x.limited) t("Limited access") else null).joinToString(" · "), color = c.accent, size = 12.sp)
    if (x.importing) Importing(x) else {
        if (x.lastError != null) Hint(t("Server could not fetch this site recently"), color = c.accent, size = 12.sp)
        for (line in app.about(x, mine[x.id] ?: 0)) Hint(line, size = 12.sp)
    }
    if (x.isShow) Link(if (x.kind == "video") t("All videos ›") else t("All episodes ›"), size = 13.sp) { app.go(Screen.Show(x.id)) }
}) { Column(horizontalAlignment = Alignment.CenterHorizontally) { if (on && !x.importing) SyncOne(app, x); Toggle(on) { app.turn(listOf(x.id), it) } } }

/** With all the words of [text]: in its name or address first, then in what it's about. Accents and alphabet don't matter. */
fun pick(list: List<Site>, text: String): List<Site> {
    val words = Regex("[\\p{L}\\p{N}]+").findAll(latin(text)).map { it.value }.toList(); if (words.isEmpty()) return list
    val about = aboutIt(text, list)
    if (text.trim().startsWith("#")) return list.filter { it.id in about }
    fun has(vararg parts: String?) = latin(parts.filterNotNull().joinToString(" ")).let { all -> words.all { it in all } }
    val (named, others) = list.partition { has(it.name, it.short, it.host) }
    return named.sortedBy { x -> if (latin(x.name).startsWith(words[0]) || x.short?.let { latin(it).startsWith(words[0]) } == true) 0 else 1 } + others.filter { it.id in about || has(it.name, it.short, it.host, it.description) }
}

/** Every source there is, each with its switch: by words, kind and country. Signed in, their own ones have a chip too. */
@Composable fun Sources(app: App) {
    KeepSizes(app, true)
    val (text, wanted, land, about) = app.picking; val kind = if (wanted == Picking.OWN && app.user == null) "" else wanted; val own = kind == Picking.OWN
    val on = app.settings.sites; val focus = LocalFocusManager.current
    val all = app.catalog.filter(app::offered)
    val lands = all.mapNotNull { it.land }.groupingBy { it }.eachCount().entries.sortedByDescending { it.value }
    val from = land.takeIf { l -> lands.any { it.key == l } } ?: ""
    val topics = remember(all) { topicsOf(all) }; val topic = about.takeIf { a -> topics.any { it.first.id == a } } ?: ""
    val found = remember(all, text, from, topic) { pick(all, text).filter { s -> (from.isEmpty() || s.land == from) && (topic.isEmpty() || s.topics.any { it.id == topic }) } }
    // Turned off while only those that are on show: it stays until the list is another, to turn on again.
    val kept = remember(text, kind, from, topic) { HashSet<String>() }.apply { addAll(on) }
    val groups = KINDS.filter { kind.isEmpty() || kind == Picking.ON || it.first == kind }.map { (k, label) -> label to found.filter { it.kind == k && (kind != Picking.ON || it.id in kept) } }.filter { it.second.isNotEmpty() }
    val mine = remember(app.items, app.files) { app.items.filter { app.here(it.article) }.groupingBy { it.article.siteId }.eachCount() }
    val place = rememberLazyListState()
    var shown by rememberSaveable { mutableStateOf("$text $kind $from $topic") } // the same after a page over it
    LaunchedEffect(text, kind, from, topic) { if (shown != "$text $kind $from $topic") { shown = "$text $kind $from $topic"; place.requestScrollToItem(0) } }
    Column(Modifier.fillMaxSize()) {
        TopBar(app, t("Edit sources"))
        LazyColumn(Modifier.fillMaxSize().imePadding(), place, contentPadding = PaddingValues(start = 16.dp + sides(), end = 16.dp + sides(), bottom = 96.dp)) {
            item("find") {
                OutlinedTextField(text, { app.picking = app.picking.copy(text = it, kind = if (own) "" else kind) /* the search is in all of them */ }, Modifier.fillMaxWidth().padding(top = 12.dp), placeholder = { Text(t("Search sources"), color = c.muted) }, singleLine = true, shape = RoundedCornerShape(12.dp),
                    leadingIcon = { Icon(Icons.search, null, Modifier.size(20.dp), tint = c.muted) }, trailingIcon = if (text.isEmpty()) null else ({ IconBtn(Icons.close, t("Clear"), c.muted) { app.picking = app.picking.copy(text = "") } }),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search, autoCorrectEnabled = false), keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }))
                OneLine(Modifier.padding(top = 10.dp)) {
                    if (lands.size > 1 && !own) Box {
                        var open by remember { mutableStateOf(false) }
                        Chip((if (from.isEmpty()) t("Country") else flag(from) + " " + countryName(from, language)) + " ▾", false) { open = true }
                        DropdownMenu(open, { open = false }, containerColor = c.card) {
                            DropdownMenuItem({ Text(t("All countries"), fontWeight = if (from.isEmpty()) FontWeight.Bold else null) }, { open = false; app.picking = app.picking.copy(land = "") })
                            lands.forEach { (l, n) -> DropdownMenuItem({ Text("${flag(l)} ${countryName(l, language)} ($n)", fontWeight = if (from == l) FontWeight.Bold else null) }, { open = false; app.picking = app.picking.copy(land = l) }) }
                        }
                    }
                    if (topics.isNotEmpty() && !own) Box {
                        var open by remember { mutableStateOf(false) }
                        Chip((topics.find { it.first.id == topic }?.first?.tag(language) ?: t("Topic")) + " ▾", false) { open = true }
                        DropdownMenu(open, { open = false }, containerColor = c.card) {
                            DropdownMenuItem({ Text(t("All topics"), fontWeight = if (topic.isEmpty()) FontWeight.Bold else null) }, { open = false; app.picking = app.picking.copy(topic = "") })
                            topics.forEach { (x, n) -> DropdownMenuItem({ Text("${x.tag(language)} ($n)", fontWeight = if (topic == x.id) FontWeight.Bold else null) }, { open = false; app.picking = app.picking.copy(topic = x.id) }) }
                        }
                    }
                    val chips = listOf("" to t("All"), Picking.ON to t("Enabled")) + KINDS.map { (k, label) -> k to t(label) } + (if (app.user != null) listOf(Picking.OWN to t("Yours")) else emptyList())
                    for ((k, label) in chips) Chip(label, kind == k) { app.picking = app.picking.copy(kind = k, text = if (k == Picking.OWN) "" else text) }
                }
            }
            if (own) { item("own") { Column(Modifier.padding(top = 14.dp)) { OwnSources(app) } }; return@LazyColumn }
            for ((label, list) in groups) {
                item(label) {
                    Row(verticalAlignment = Alignment.Bottom) {
                        Title(t(label), Modifier.weight(1f))
                        // None of these on yet: one press adds them all.
                        if (text.isBlank() && list.none { it.id in on }) Link(t("Select all")) { app.turn(list.map { it.id }, true) }
                    }
                }
                items(list.size, { list[it].id }) { i ->
                    val x = list[i]; val r = 14.dp
                    val shape = RoundedCornerShape(if (i == 0) r else 0.dp, if (i == 0) r else 0.dp, if (i == list.lastIndex) r else 0.dp, if (i == list.lastIndex) r else 0.dp)
                    Box(Modifier.clip(shape).background(c.card).border(1.dp, c.faint, shape)) { SourceRow(app, x, mine, x.id in on) }
                }
            }
            if (groups.isEmpty()) item("none") { Hint(if (app.catalog.isEmpty()) t("Could not load the site list.") else if (kind == Picking.ON && on.isEmpty()) t("No source is on yet") else t("Nothing found."), Modifier.padding(vertical = 24.dp)) }
        }
    }
}

/** One line that scrolls, from edge to edge of a page with 16 dp at its sides. */
@Composable fun OneLine(modifier: Modifier = Modifier, content: @Composable RowScope.() -> Unit) = Row(modifier.layout { it, c ->
    val edge = 16.dp.roundToPx(); val w = c.maxWidth + 2 * edge; val p = it.measure(c.copy(minWidth = w, maxWidth = w)); layout(c.maxWidth, p.height) { p.place(-edge, 0) }
}.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), Arrangement.spacedBy(8.dp), content = content)

@Composable fun Chip(label: String, on: Boolean, press: () -> Unit) = Text(label, Modifier.clip(CircleShape).background(if (on) c.ink else c.card).border(1.dp, if (on) c.ink else c.faint, CircleShape)
    .clickable(role = Role.Button, onClick = press).semantics { selected = on }.padding(horizontal = 14.dp, vertical = 7.dp), color = if (on) c.paper else c.ink, fontSize = 14.sp, lineHeight = 20.sp)

/** Syncs only this source; turns while it does, or waits to. */
@Composable private fun SyncOne(app: App, x: Site) {
    val on = app.isSyncing(x.id)
    val turn = if (on) rememberInfiniteTransition().animateFloat(0f, 360f, infiniteRepeatable(tween(1200, easing = LinearEasing))) else null
    IconButton({ if (!on) app.syncOne(x.id) }, Modifier.size(40.dp)) { Icon(Icons.sync, t("Sync {name}", "name" to x.name), Modifier.size(20.dp).graphicsLayer { rotationZ = turn?.value ?: 0f }, tint = if (on) c.accent else c.muted) }
}

/** Signed in: a source added by its link, the ones added, and the links that wait for the admin. */
@Composable private fun OwnSources(app: App) {
    val scope = rememberCoroutineScope()
    var link by rememberSaveable { mutableStateOf("") }
    var said by remember { mutableStateOf<App.Said?>(null) }
    var busy by remember { mutableStateOf(false) }
    var gone by remember { mutableStateOf(emptySet<String>()) } // being removed
    val full = app.sourcesFull
    val add = { anyway: Boolean -> if (!busy) { busy = true; said = null; scope.launch { val r = app.addSource(link, anyway); busy = false; said = r; if (r.done) link = "" } } }
    Hint(t("Add a website, an RSS feed, a podcast, or a YouTube channel or playlist") + " " + t("(works with most sites)"))
    Field(link, { link = it; if (said?.anyway == true) said = null }, if (full) t("Limit reached") else t("Paste a link"), KeyboardType.Uri, !busy && !full && Regex("""\S+\.\S+""").matches(link.trim()), t("Add source"), Icons.plus, !busy && !full) { add(false) }
    if (full) Hint(t("You have {n} of {n} sources (waiting ones count). Remove one to add another.", "n" to app.sourceMax), size = 12.sp)
    if (busy) Hint(t("Looking for its feed…"))
    said?.takeIf { it.text.isNotEmpty() }?.let { Hint(it.text, color = if (it.bad) c.accent else c.muted); if (it.anyway) Link(t("Add anyway")) { add(true) } }
    val own = app.ownSources; val asked = app.requests.filter { it.status == "pending" || it.status == "declined" }
    if (own.isEmpty() && asked.isEmpty()) return
    val remove = { id: String, run: suspend () -> Unit -> gone = gone + id; app.scope.launch { run(); gone = gone - id }; Unit }
    Spacer(Modifier.height(8.dp))
    Panel {
        own.forEachIndexed { i, x ->
            if (i > 0) Line()
            OwnRow(x.name, t("Remove"), x.id !in gone, { remove(x.id) { app.removeSource(x) } }) {
                if (x.importing) Importing(x) else Hint(listOfNotNull(x.url.substringAfter("://").removePrefix("www.").substringBefore('/'), if (x.limited) t("Limited access") else null,
                    if (app.requests.any { it.status == "added" && it.source == x.id }) t("approved") else null).joinToString(" · "), size = 12.sp)
            }
        }
        asked.forEachIndexed { i, r ->
            if (i > 0 || own.isNotEmpty()) Line()
            OwnRow(r.input, if (r.status == "pending") t("Cancel") else t("Dismiss"), r.id !in gone, { remove(r.id) { app.cancelRequest(r) } }, if (r.status == "pending") null else Icons.close, waits = r.status == "pending") {
                if (r.status == "pending") Hint(t("Waiting for approval"), size = 12.sp)
                else Hint(r.note?.let { t("Could not be added: {why}", "why" to it) } ?: t("Could not be added"), color = c.accent, size = 12.sp)
            }
        }
    }
}
@Composable private fun OwnRow(name: String, action: String, enabled: Boolean, run: () -> Unit, icon: ImageVector? = null, waits: Boolean = false, below: @Composable () -> Unit) =
    Row(Modifier.fillMaxWidth().background(if (waits) c.info else Color.Transparent).padding(horizontal = 14.dp, vertical = 9.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        if (waits) Icon(Icons.clock, null, Modifier.size(20.dp), tint = c.muted)
        Column(Modifier.weight(1f)) { Text(name, color = if (waits) c.muted else c.ink, fontStyle = if (waits) FontStyle.Italic else null, lineHeight = 21.sp, maxLines = 2, overflow = TextOverflow.Ellipsis); below() }
        if (icon != null) IconBtn(icon, action, c.muted, enabled, Modifier.align(Alignment.Top).offset(x = 12.dp, y = (-9).dp), run) else if (enabled) Link(action, onClick = run)
    }
