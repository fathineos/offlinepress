package app.offlinepress.ui

import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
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

/** Settings: the account, the sources and how they sync, as in the web app. */
@Composable fun Options(app: App) {
    val s = app.settings
    LaunchedEffect(Unit) { app.refresh() }
    // What each source needs with these settings, asked again when one of them changes.
    LaunchedEffect(app.catalog.map { it.id }, s.downloadMedia, s.quality, s.downloadImages, s.inlineImageDays, s.keepDays, s.keepEpisodes, s.keepVideos) { delay(150); app.askNeeds() }
    val idle by remember { derivedStateOf { app.progress == null } } // not every step of a download
    LaunchedEffect(app.items, app.files, idle) { if (idle) { delay(300); app.measure() } }
    val importing = app.catalog.any { it.importing }
    if (importing) LaunchedEffect(Unit) { while (true) { delay(15_000); app.refresh() } }
    Column(Modifier.fillMaxSize()) {
        TopBar(app, t("Settings")) { SyncButton(app) }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp + sides()).padding(bottom = 96.dp)) {
            Title(t("Account")); Account(app)
            if (app.user != null) { Title(t("Your sources")); OwnSources(app) }
            val mine = remember(app.items) { app.items.groupBy { it.article.siteId } }
            for ((kind, label) in KINDS) {
                val list = app.catalog.filter { it.kind == kind && (it.articles > 0 || it.listed > 0 || it.importing || it.id in s.sites) }
                if (list.isEmpty()) continue
                Row(verticalAlignment = Alignment.Bottom) {
                    Title(t(label), Modifier.weight(1f))
                    if (list.none { it.id in s.sites }) Link(t("Select all")) { app.turn(list.map { it.id }, true) }
                }
                Panel {
                    list.forEachIndexed { i, x ->
                        if (i > 0) Line()
                        Option(x.flagged, null, onClick = { app.turn(listOf(x.id), x.id !in s.sites) }, face = { Face(app, x.id) }, below = {
                            x.description?.let { Hint(it, size = 13.sp) }
                            if (x.custom || x.limited) Hint(listOfNotNull(if (x.custom) t("Your source") else null, if (x.limited) t("Limited access") else null).joinToString(" · "), color = c.accent, size = 12.sp)
                            if (x.importing) Importing(x) else if (x.lastError != null) Hint(t("Server could not fetch this site recently"), color = c.accent, size = 12.sp)
                            else Hint(listOf(x.host, app.about(x, mine[x.id] ?: emptyList())).filter { it.isNotEmpty() }.joinToString(" · "), size = 12.sp)
                            if (x.isShow) Link(if (kind == "video") t("All videos ›") else t("All episodes ›"), size = 13.sp) { app.go(Screen.Show(x.id)) }
                        }) { Column(horizontalAlignment = Alignment.CenterHorizontally) { if (x.id in s.sites && !x.importing) SyncOne(app, x); Toggle(x.id in s.sites) { app.turn(listOf(x.id), it) } } }
                    }
                }
            }
            if (app.catalog.isEmpty()) Hint(t("Could not load the site list."), Modifier.padding(top = 16.dp))

            Title(t("Syncing"))
            Panel {
                Choice(t("Sync automatically"), t("Also with the app closed. Android picks the moment. Without Wi-Fi, articles use mobile data"), listOf(0 to t("Off")) + listOf(1, 4, 12, 24).map { it to tn(it, "Every hour", "Every {n} hours") }, s.syncEvery) { app.save(s.copy(syncEvery = it)) }
                Switched(t("Download videos and podcasts"), t("An hour of video is about 100 MB on high quality, 70 MB on medium, 35 MB on low"), s.downloadMedia) { app.save(s.copy(downloadMedia = it)) }
                Choice(t("Download quality"), t("For images, videos and podcasts. Lower uses less data and storage. Applies to what downloads from now on"), listOf("high" to t("High"), "medium" to t("Medium"), "low" to t("Low")), s.quality) { app.save(s.copy(quality = it)) }
                Switched(t("Download images"), t("When off, a link in each article loads its images"), s.downloadImages) { app.save(s.copy(downloadImages = it)) }
                if (s.downloadImages) Choice(t("Pictures inside articles"), t("Older articles download only their main picture; the rest load when you’re online"), listOf(1 to t("Last day"), 2 to t("Last {n} days", "n" to 2), 3 to t("Last {n} days", "n" to 3), 7 to t("Last week"), 0 to t("All articles")), s.inlineImageDays) { app.save(s.copy(inlineImageDays = it)) }
                if (s.downloadImages) Switched(t("Lower image quality on mobile data"), null, s.lowImagesOnCellular) { app.save(s.copy(lowImagesOnCellular = it)) }
                Switched(t("Only on Wi-Fi"), t("Podcasts and videos"), s.wifiOnly) { app.save(s.copy(wifiOnly = it)) }
                Choice(t("Keep articles for"), null, listOf(2 to t("{n} days", "n" to 2), 3 to t("{n} days", "n" to 3), 7 to t("1 week"), 14 to t("{n} weeks", "n" to 2), 30 to t("1 month")), s.keepDays) { app.save(s.copy(keepDays = it)); app.pruneNow() }
                val few = listOf(1 to t("Latest only")) + listOf(2, 3, 5).map { it to t("Latest {n}", "n" to it) }
                Choice(t("Keep podcast episodes"), null, few, s.keepEpisodes) { app.save(s.copy(keepEpisodes = it)); app.pruneNow() }
                Choice(t("Keep videos"), null, few, s.keepVideos) { app.save(s.copy(keepVideos = it)); app.pruneNow() }
                Switched(t("Delete finished episodes"), t("Podcasts and videos you played to the end, unless starred"), s.deleteFinished, last = true) { app.save(s.copy(deleteFinished = it)); if (it) app.finishedNow() }
            }

            Title(t("Reading"))
            Panel {
                Choice(t("Theme"), null, listOf("auto" to t("Match system"), "light" to t("Light"), "dark" to t("Dark")), s.theme) { app.save(s.copy(theme = it)) }
                Choice(t("Text size"), null, listOf(.9f to t("Small"), 1f to t("Normal"), 1.15f to t("Large"), 1.3f to t("Extra large")), s.fontScale) { app.save(s.copy(fontScale = it)) }
                Switched(t("Stress-free"), t("Hides the unread totals. Each source still shows its own"), s.stressFree) { app.save(s.copy(stressFree = it)) }
                Choice(t("Language"), t("Changes the app’s own text. Articles stay in their own language."), listOf("auto" to t("Device language"), "en" to "English", "el" to "Ελληνικά"), s.language, last = true) { app.save(s.copy(language = it)) }
            }

            Title(t("Storage"))
            var used by remember { mutableStateOf<Long?>(null) }
            LaunchedEffect(app.items, idle) { used = app.store.bytesUsed() }
            used?.let { Hint(t("{size} used on this device", "size" to mb(it))) }
            var ask by remember { mutableStateOf<Pair<String, () -> Unit>?>(null) }
            val clear = t("Delete all downloaded articles, images and videos from this device? Your site choices are kept.")
            Btn(t("Delete offline data"), { ask = clear to { app.clearDownloads() } }, danger = true, modifier = Modifier.padding(top = 10.dp))

            if (app.user?.admin == true) {
                Title(t("Admin area"))
                Panel { Option(t("Admin area"), t("Usage, requested sources, and how each source syncs"), { app.openAdmin() }) { Icon(Icons.next, null, tint = c.muted) } }
            }

            Title(t("Server"))
            Hint(app.server?.substringAfter("://")?.trimEnd('/') ?: "")
            val leave = t("Use another server? Everything saved from this one is deleted from the device.")
            Link(t("Use another server")) { ask = leave to { app.leaveServer() } }
            app.platform.version?.let { mine ->
                val new = app.updates.found
                Title(t("App"))
                Panel { Option(t("Version {version}", "version" to mine.name), new?.let(app.updates::about), { if (new != null) app.updates.go() else app.updates.check(true) }) { Text(if (new != null) app.updates.button else t("Check for updates"), color = c.accent, fontSize = 14.sp) } }
            }
            ask?.let { (text, yes) ->
                Ask(text, { ask = null }) { ask = null; yes() }
            }
        }
    }
}

/** Continue, or not? */
@Composable fun Ask(text: String, no: () -> Unit, yes: () -> Unit) =
    AlertDialog(no, { TextButton(yes) { Text(t("Continue"), color = c.accent) } }, dismissButton = { TextButton(no) { Text(t("Cancel"), color = c.ink) } }, text = { Text(text) }, containerColor = c.card)

@Composable private fun Option(label: String, hint: String?, onClick: () -> Unit, face: (@Composable () -> Unit)? = null, below: @Composable () -> Unit = {}, control: @Composable () -> Unit) =
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 14.dp, vertical = 11.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        if (face != null) Box(Modifier.size(40.dp).clip(CircleShape)) { face() }
        Column(Modifier.weight(1f)) { Text(label, lineHeight = 21.sp); hint?.let { Hint(it, size = 13.sp) }; below() }
        control()
    }

/** Syncs only this source; turns while it does, or waits to. */
@Composable private fun SyncOne(app: App, x: Site) {
    val on = app.isSyncing(x.id)
    val turn = if (on) rememberInfiniteTransition().animateFloat(0f, 360f, infiniteRepeatable(tween(1200, easing = LinearEasing))) else null
    IconButton({ if (!on) app.syncOne(x.id) }, Modifier.size(40.dp)) { Icon(Icons.sync, t("Sync {name}", "name" to x.name), Modifier.size(20.dp).graphicsLayer { rotationZ = turn?.value ?: 0f }, tint = if (on) c.accent else c.muted) }
}

@Composable private fun Switched(label: String, hint: String?, on: Boolean, last: Boolean = false, set: (Boolean) -> Unit) { Option(label, hint, { set(!on) }) { Toggle(on, change = set) }; if (!last) Line() }

@Composable private fun <T> Choice(label: String, hint: String?, options: List<Pair<T, String>>, current: T, last: Boolean = false, set: (T) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Option(label, hint, { open = true }) {
        Box {
            Text((options.find { it.first == current }?.second ?: "$current") + " ▾", color = c.accent, fontSize = 14.sp)
            DropdownMenu(open, { open = false }, containerColor = c.card) { options.forEach { (v, text) -> DropdownMenuItem({ Text(text, fontWeight = if (v == current) FontWeight.Bold else null) }, { open = false; set(v) }) } }
        }
    }
    if (!last) Line()
}

@Composable private fun Account(app: App) = Panel {
    val scope = rememberCoroutineScope()
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val run = { block: suspend () -> String? -> if (!busy) { busy = true; error = null; scope.launch { error = block(); busy = false } } }
    Column(Modifier.padding(14.dp)) {
        val user = app.user; val pending = app.pendingLogin
        if (user != null) {
            Row(horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(46.dp).clip(CircleShape).background(c.accent), Alignment.Center) { Text((app.email ?: "?").take(1).uppercase(), color = androidx.compose.ui.graphics.Color.White, fontSize = 20.sp) }
                Column { Text(app.email ?: t("Signed in"), fontSize = 14.sp); Link(t("Sign out"), size = 13.sp) { app.logout() } }
            }
        } else if (pending != null) {
            var code by remember { mutableStateOf("") }
            val ok = code.count { it.isDigit() } == 6
            Text(t("We emailed a code to {email}. Type it here.", "email" to pending.email), fontSize = 14.sp, lineHeight = 20.sp)
            Field(code, { code = it }, "123456", KeyboardType.Number, ok && !busy, t("Sign in")) { run { app.verify(code) } }
            Row(horizontalArrangement = Arrangement.spacedBy(16.dp)) { Link(t("Send a new code"), size = 13.sp) { run { app.login(pending.email) } }; Link(t("Use another address"), size = 13.sp) { app.forgetLogin() } }
        } else {
            var address by remember { mutableStateOf("") }
            val ok = Regex("""[^\s@]+@[^\s@]+\.[^\s@]{2,}""").matches(address.trim())
            Text(t("Sign up / Sign in"), fontSize = 14.sp)
            Field(address, { address = it }, t("you@example.com"), KeyboardType.Email, ok && !busy, t("Email me a code")) { run { app.login(address) } }
            Hint(t("The server does not keep your email address, only a scrambled form of it to find your account. It keeps which articles you have read, for up to 30 days, so that your other devices show them as read too. What you star stays on this device."), size = 12.sp)
        }
        error?.let { Hint(it, Modifier.padding(top = 6.dp), c.accent) }
    }
}

@Composable private fun Importing(s: Site) = Hint(if (s.kind == "news") t("Importing: its first articles are on their way…") else t("Importing: its first episodes are on their way. Videos can take a few minutes."), size = 12.sp)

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

@Composable private fun Field(value: String, set: (String) -> Unit, hint: String, type: KeyboardType, ok: Boolean, label: String, icon: ImageVector = Icons.send, enabled: Boolean = true, go: () -> Unit) =
    OutlinedTextField(value, set, Modifier.fillMaxWidth().padding(vertical = 8.dp), enabled, placeholder = { Text(hint, color = c.muted) }, singleLine = true, shape = RoundedCornerShape(12.dp),
        keyboardOptions = KeyboardOptions(keyboardType = type, imeAction = ImeAction.Go, autoCorrectEnabled = false), keyboardActions = KeyboardActions(onGo = { if (ok) go() }),
        trailingIcon = { IconBtn(icon, label, c.accent, ok, onClick = go) })
