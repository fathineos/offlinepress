package app.offlinepress.ui

import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import app.offlinepress.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map

@Composable fun OfflinePress(app: App) = Theme(app.settings.theme) {
    var place by rememberSaveable { mutableStateOf(emptyList<String>()) }
    remember { app.returnTo(place) }
    LaunchedEffect(Unit) { snapshotFlow { app.place() }.collect { place = it } }
    if (inSmallWindow()) { VideoSurface(app.player, Modifier.fillMaxSize().background(androidx.compose.ui.graphics.Color.Black), false) {}; return@Theme }
    if (app.fullscreen) {
        val playing by app.player.state.collectAsState()
        OnBack(true) { app.fullscreen = false }
        LaunchedEffect(playing.ended) { if (playing.ended) app.fullscreen = false }
        VideoSurface(app.player, Modifier.fillMaxSize().background(androidx.compose.ui.graphics.Color.Black), true) { app.fullscreen = it }
        return@Theme
    }
    Box(Modifier.fillMaxSize().background(c.paper).windowInsetsPadding(WindowInsets.safeDrawing)) {
        when {
            !app.ready -> {}
            app.server == null -> Welcome(app)
            else -> {
                val screen = app.stack.last()
                val playing by remember { app.player.state.map { it.id }.distinctUntilChanged() }.collectAsState(app.player.state.value.id) // not where it is, twice a second
                val under = app.stack.getOrNull(app.stack.lastIndex - 1)?.takeIf { it != screen }
                // Going back with the gesture: the screen follows the finger, with the one before it showing underneath.
                val pulled = remember { Animatable(0f) }
                val turn = remember { Turn(screen, app.stack.size) }
                var fromLeft by remember { mutableStateOf(true) }
                OnBack(app.stack.size == 1 && app.source != null) { app.source = null }
                OnBackGesture(app.stack.size > 1) { swipe ->
                    try {
                        swipe.collect { fromLeft = it.fromLeft; pulled.snapTo(it.part * .5f) }
                        if (pulled.value > 0f) pulled.animateTo(1f, tween(140))
                        turn.byFinger = pulled.value > 0f // already gone: it doesn't slide away once more
                        app.back(); pulled.snapTo(0f)
                    } catch (e: CancellationException) { withContext(NonCancellable) { pulled.animateTo(0f, tween(140)) }; throw e }
                }
                // Going on, the next page comes in from the right over this one; going back, this one leaves to the right.
                if (turn.to != screen) turn.to(screen, app.stack.size)
                val leaving = turn.from
                LaunchedEffect(turn.count) { if (turn.from != null) repeat(2) { withFrameNanos { } } /* the page is drawn first: that can take a moment */; turn.part.animateTo(1f, tween(300, easing = FastOutSlowInEasing)); turn.end() }
                // Each screen keeps its place (how far it was scrolled) while another is over it.
                val kept = rememberSaveableStateHolder()
                // Settings and the sources open at their top; coming back to them from a page over them is another matter.
                LaunchedEffect(app.stack.size, leaving) { for (s in listOf(Screen.Options, Screen.Sources)) if (s !in app.stack && s != leaving) kept.removeState(s.toString()) }
                Column(Modifier.fillMaxSize()) {
                    Box(Modifier.weight(1f).clipToBounds()) {
                        val moving by remember { derivedStateOf { pulled.value > 0f } }
                        for (s in listOfNotNull(under.takeIf { moving }, leaving, screen).distinct()) key(s.toString()) {
                            val top = s == screen
                            Box(Modifier.fillMaxSize().zIndex(if (leaving != null && top == turn.on) 1f else 0f).then(if (s == leaving && !top) Modifier.noTouch() else Modifier).graphicsLayer {
                                if (leaving != null && (top || s == leaving)) {
                                    // The page on top crosses the whole screen, the one under it a quarter of the way.
                                    val away = if (top) 1f - turn.part.value else turn.part.value
                                    translationX = if (top == turn.on) size.width * away else -size.width * .25f * away
                                    if (top == turn.on) shadowElevation = 12.dp.toPx() else alpha = 1f - away * .4f
                                }
                                val p = if (top) pulled.value else 0f
                                if (p > 0f) {
                                    scaleX = 1f - p * .12f; scaleY = scaleX; translationX = (if (fromLeft) 1 else -1) * size.width * (if (p <= .5f) p * .12f else .06f + (p - .5f) * 2f)
                                    shadowElevation = 12.dp.toPx(); shape = RoundedCornerShape(24.dp); clip = true
                                }
                            }.background(c.paper)) {
                                kept.SaveableStateProvider(s.toString()) {
                                    when (s) {
                                        Screen.Home -> Home(app)
                                        is Screen.Read -> Reader(app, s.id)
                                        Screen.Search -> Search(app)
                                        Screen.Options -> Options(app)
                                        Screen.Sources -> Sources(app)
                                        is Screen.Show -> Show(app, s.id)
                                        Screen.Admin -> Admin(app)
                                    }
                                }
                            }
                        }
                        NoteBars(app, Modifier.align(Alignment.BottomCenter).zIndex(2f))
                    }
                    if ((screen as? Screen.Read)?.id != playing) MiniPlayer(app)
                }
            }
        }
    }
}

/** From one page to another. */
private class Turn(var to: Screen, private var depth: Int) {
    /** The page being left, while it's still seen. */
    var from by mutableStateOf<Screen?>(null); private set
    /** Going on: the new page is the one on top. */
    var on = true; private set
    var count = 0; private set
    var part = Animatable(1f); private set
    /** The back gesture has just moved the page away itself. */
    var byFinger = false
    /** Said while drawing, so that the new page isn't seen in its place for a moment first. */
    fun to(screen: Screen, size: Int) {
        val animate = !byFinger; byFinger = false
        on = size >= depth; from = if (animate) to else null; part = Animatable(if (animate) 0f else 1f)
        to = screen; depth = size; count++
    }
    fun end() { from = null }
}
/** A page on its way out can't be pressed. */
private fun Modifier.noTouch() = pointerInput(Unit) { awaitPointerEventScope { while (true) awaitPointerEvent(PointerEventPass.Initial).changes.forEach { it.consume() } } }

@Composable fun Brand() = Text(buildAnnotatedString { append("Offline"); withStyle(SpanStyle(c.accent)) { append("Press") } }, fontFamily = Serif, fontWeight = FontWeight.Bold, fontSize = 21.sp)

@Composable fun TopBar(app: App, title: String? = null, actions: @Composable RowScope.() -> Unit = {}) {
    Column {
        Row(Modifier.fillMaxWidth().height(56.dp).padding(start = if (title == null) 16.dp else 6.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            if (title == null) Brand() else { IconBtn(Icons.back, t("Back")) { app.back() }; Text(title, Modifier.padding(start = 6.dp).semantics { heading() }, fontFamily = Serif, fontWeight = FontWeight.Bold, fontSize = 20.sp) }
            Spacer(Modifier.weight(1f)); actions()
        }
        Line()
    }
}

/** The sync button: it turns while syncing, and stops it. */
@Composable fun SyncButton(app: App) {
    val on = app.progress != null
    // Turned while drawing: the button isn't made again at every step.
    val turn = if (on) rememberInfiniteTransition().animateFloat(0f, 360f, infiniteRepeatable(tween(1200, easing = LinearEasing))) else null
    IconBtn(Icons.sync, if (on) t("Stop syncing") else t("Sync now"), if (on) c.accent else c.ink, modifier = Modifier.graphicsLayer { rotationZ = turn?.value ?: 0f }) { app.toggleSync() }
}

/** First opening: which server. */
@Composable private fun Welcome(app: App) {
    var address by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val go = { if (address.isNotBlank() && !busy) { busy = true; error = null; scope.launch { error = app.connect(address); busy = false } } }
    Column(Modifier.fillMaxSize().imePadding().verticalScroll(rememberScrollState()).padding(24.dp), verticalArrangement = Arrangement.Center) {
        Brand()
        Text(t("Your news, podcasts and videos, saved to read without a connection."), Modifier.padding(top = 8.dp, bottom = 24.dp), color = c.muted)
        OutlinedTextField(address, { address = it }, Modifier.fillMaxWidth(), label = { Text(t("Your server's address")) }, placeholder = { Text("example.com/news", color = c.muted) }, singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go, autoCorrectEnabled = false), keyboardActions = KeyboardActions(onGo = { go() }), isError = error != null, shape = RoundedCornerShape(12.dp))
        Hint(error ?: t("The address you open OfflinePress at in a browser."), Modifier.padding(vertical = 8.dp), if (error != null) c.accent else c.muted)
        Btn(if (busy) t("Connecting…") else t("Connect"), go, address.isNotBlank() && !busy, modifier = Modifier.padding(top = 8.dp))
    }
}

/** The pop-up bars: what is downloading by hand, and the latest message. */
@Composable private fun NoteBars(app: App, modifier: Modifier) = Column(modifier.padding(16.dp).widthIn(max = 520.dp), Arrangement.spacedBy(8.dp)) {
    for ((id, f) in app.fetching.toMap()) if (!f.hidden) key(id) { Bar(f.text, { app.hideFetching(id) }, busy = true) }
    for ((kind, text) in app.waits.toMap()) key(kind) { Bar(text, { app.waits.remove(kind) }, busy = true) }
    // On an episode's own page: how far its download is.
    (app.stack.last() as? Screen.Read)?.id?.let { id ->
        var hidden by remember(id) { mutableStateOf(false) }
        app.picks.states[id]?.takeIf { it.state != Pick.State.FAILED && !hidden }?.let { Bar(it.text, { hidden = true }, busy = true) }
    }
    (app.stack.last() as? Screen.Read)?.id?.let { id -> if (app.loadingWhole[id] == true) Bar(t("Loading the whole article…"), { app.loadingWhole[id] = false }, busy = true) }
    app.updates.offered?.let { v -> Bar(app.updates.about(v), { app.updates.close() }, app.updates.button, { app.updates.go() }) }
    if (app.updates.asking) Ask(t("Android asks you once to let OfflinePress install its updates. Turn it on in the page that opens, then come back."), { app.updates.notAllowed() }) { app.updates.allow() }
    val left = app.note?.page?.let { it != app.stack.last() } == true
    if (left) LaunchedEffect(app.note) { app.note = null }
    val note = app.note.takeIf { !left }
    LaunchedEffect(note) { if (note != null && !note.stays) { delay(3500); if (app.note === note) app.note = null } }
    if (note != null) Bar(note.text, { app.note = null; note.closed() }, note.action, { app.note = null; note.run() })
}
@Composable private fun Bar(text: String, close: () -> Unit, action: String? = null, run: () -> Unit = {}, busy: Boolean = false) {
    Row(Modifier.fillMaxWidth().shadow(8.dp, RoundedCornerShape(10.dp)).clip(RoundedCornerShape(10.dp)).background(c.info).border(1.dp, c.infoLine, RoundedCornerShape(10.dp)).padding(start = 16.dp),
        verticalAlignment = Alignment.CenterVertically) {
        if (busy) CircularProgressIndicator(Modifier.padding(end = 10.dp).size(16.dp), color = c.accent, strokeWidth = 2.dp, trackColor = c.faint)
        val button = @Composable { action?.let { TextButton(run) { Text(capitals(it), color = c.accent, fontWeight = FontWeight.Bold, fontSize = 14.sp) } } }
        // Beside a short message, under a long one.
        val long = action != null && text.length + action.length > 42
        Column(Modifier.weight(1f)) {
            Text(text, Modifier.padding(top = 10.dp, bottom = if (long) 0.dp else 10.dp), fontSize = 14.sp, lineHeight = 20.sp)
            if (long) Box(Modifier.offset(x = (-12).dp)) { button() }
        }
        if (!long) button()
        IconBtn(Icons.close, t("Dismiss"), c.muted, onClick = close)
    }
}

/** What is playing, under the other screens. */
@Composable private fun MiniPlayer(app: App) {
    val p by app.player.state.collectAsState()
    val item = app.items.find { it.id == p.id } ?: return
    if (p.ended) return
    Column(Modifier.fillMaxWidth().background(c.card).clickable { app.go(Screen.Read(item.id)) }) {
        LinearProgressIndicator({ if (p.duration > 0) (p.position / p.duration).toFloat() else 0f }, Modifier.fillMaxWidth().height(2.dp), color = c.accent, trackColor = c.faint, drawStopIndicator = {})
        Row(Modifier.padding(start = 16.dp, end = 6.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text(item.article.title, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                Hint(app.siteName(item.article.siteId), size = 12.sp)
            }
            IconBtn(if (p.playing) Icons.pause else Icons.play, if (p.playing) t("Pause") else t("Play")) { app.player.toggle() }
            IconBtn(Icons.close, t("Close"), c.muted) { app.player.stop() }
        }
    }
}

/** A stored picture; one that isn't here yet is fetched when there's a connection, if it may ([load]). */
@Composable fun Picture(app: App, path: String, modifier: Modifier, crop: Boolean = true, label: String? = null, load: Boolean = true) {
    var here by remember(path) { mutableStateOf(app.store.has(path)) }
    var gone by remember(path) { mutableStateOf(false) }
    if (!here && !load) return
    if (!here) LaunchedEffect(path, app.items.size) { try { app.sync.picture(path); here = true } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { gone = true } }
    if (gone && !here) return
    if (here) coil3.compose.AsyncImage(app.store.file(path), label, modifier, contentScale = if (crop) androidx.compose.ui.layout.ContentScale.Crop else androidx.compose.ui.layout.ContentScale.FillWidth)
    else Box(modifier.heightIn(min = 40.dp).background(c.faint))
}
