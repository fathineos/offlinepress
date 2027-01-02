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
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.offlinepress.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Settings: the account, how the sources go and how they sync, as in the web app. */
@Composable fun Options(app: App) {
    val s = app.settings
    KeepSizes(app, false)
    var ask by remember { mutableStateOf<Pair<String, () -> Unit>?>(null) }
    Column(Modifier.fillMaxSize()) {
        TopBar(app, t("Settings")) { SyncButton(app) }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp + sides()).padding(bottom = 96.dp)) {
            Title(t("Account")); Account(app); RestorePanel(app)
            Title(t("Sources"))
            val clear = t("Delete all downloaded articles, images and videos from this device? Your site choices are kept.")
            Panel {
                Facts(app); Line()
                Act(Icons.pencil, t("Edit sources"), true) { app.go(Screen.Sources) }; Line()
                Act(Icons.trash, t("Delete offline data"), false, c.accent) { ask = clear to { app.clearDownloads() } }
            }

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
                Switched(t("Stress-free"), t("Hides how many unread you have"), s.stressFree) { app.save(s.copy(stressFree = it)) }
                Choice(t("Language"), t("Changes the app’s own text. Articles stay in their own language."), listOf("auto" to t("Device language"), "en" to "English", "el" to "Ελληνικά"), s.language, last = true) { app.save(s.copy(language = it)) }
            }

            if (app.user?.admin == true) {
                Title(t("Admin area"))
                Panel { Option(t("Admin area"), t("Usage, requested sources, and how each source syncs"), { app.openAdmin() }) { Icon(Icons.next, null, tint = c.muted) } }
            }

            Title(t("About"))
            val leave = t("Change server? Everything saved from this one is deleted from the device.")
            Panel {
                Option(t("Server"), app.server?.substringAfter("://")?.trimEnd('/'), { ask = leave to { app.leaveServer() } }) { Text(t("Change server"), color = c.accent, fontSize = 14.sp) }
                if (app.takesIdeas) { Line(); Suggest(app) }
                app.platform.version?.let { mine ->
                    val new = app.updates.found; Line()
                    Option(t("Version {version}", "version" to mine.name), new?.let(app.updates::about), { if (new != null) app.updates.go() else app.updates.check(true) }) { Text(if (new != null) app.updates.button else t("Check for updates"), color = c.accent, fontSize = 14.sp) }
                }
            }
            ask?.let { (text, yes) ->
                Ask(text, { ask = null }) { ask = null; yes() }
            }
        }
    }
}

/** What the app could do, in their own words, for whoever runs the server. */
@Composable private fun Suggest(app: App) {
    var open by remember { mutableStateOf(false) }
    val text = app.idea?.text ?: ""
    Option(t("Suggest a feature"), null, { open = !open }) { Icon(Icons.next, null, Modifier.rotate(if (open) 90f else 0f), tint = c.muted) }
    if (open) Column(Modifier.padding(start = 14.dp, end = 14.dp, bottom = 12.dp)) {
        OutlinedTextField(text, app::writeIdea, Modifier.fillMaxWidth(), readOnly = app.ideaGoes, placeholder = { Text(t("What would you like the app to do?"), color = c.muted) }, minLines = 4, shape = RoundedCornerShape(12.dp),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences))
        Row(Modifier.fillMaxWidth().padding(top = 8.dp), Arrangement.SpaceBetween, Alignment.CenterVertically) {
            Hint("${text.length} / $IDEA_MAX", color = if (text.length >= IDEA_MAX) c.accent else c.muted, size = 13.sp)
            Btn(t("Send"), { app.sendIdea { open = false } }, text.isNotBlank() && !app.ideaGoes)
        }
    }
}

/** What the sources take on this device by kind, how many sync, and when that last went well. */
@Composable private fun Facts(app: App) {
    val kinds = KINDS.map { it.first }
    val size = LongArray(kinds.size).also { for ((id, n) in app.takes) it[kinds.indexOf(app.site(id)?.kind).coerceAtLeast(0)] += n }; val all = size.sum()
    // An episode without its file isn't here.
    val here = remember(app.items, app.files) { kinds.map { k -> app.items.count { it.article.kind == k && app.here(it.article) } } }
    val says = listOf(tn(here[0], "{n} article", "{n} articles"), tn(here[1], "{n} podcast", "{n} podcasts"), tn(here[2], "{n} video", "{n} videos"))
    val colors = if (c.dark) listOf(Color(0xFF338CED), Color(0xFFE76624), Color(0xFF00A888)) else listOf(Color(0xFF257DE0), Color(0xFFF47230), Color(0xFF00B894))
    Column(Modifier.padding(16.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(if (all == 0L && app.items.isNotEmpty()) "…" else mb(if (all == 0L) 0 else maxOf(all, 104_858)), Modifier.alignByBaseline(), fontFamily = Serif, fontWeight = FontWeight.Bold, fontSize = 26.sp); Hint(t("on this device"), Modifier.alignByBaseline())
        }
        Row(Modifier.padding(top = 10.dp, bottom = 10.dp).fillMaxWidth().height(12.dp).clip(RoundedCornerShape(6.dp)).then(if (all == 0L) Modifier.background(c.faint) else Modifier), Arrangement.spacedBy(2.dp)) {
            size.forEachIndexed { i, n -> if (n > 0) Box(Modifier.weight((n.toFloat() / all).coerceAtLeast(.015f)).fillMaxHeight().background(colors[i])) }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            says.forEachIndexed { i, text -> Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) { Box(Modifier.size(10.dp).clip(RoundedCornerShape(3.dp)).background(colors[i])); Text(text, fontSize = 14.sp) } }
        }
        Text(tn(app.catalog.count { it.id in app.settings.sites }, "{n} source gets synced", "{n} sources get synced"), Modifier.padding(top = 12.dp), fontSize = 14.sp)
        Text(t("Last successful sync") + ": " + (app.goodSync?.let(::ago) ?: t("None yet")), Modifier.padding(top = 4.dp), fontSize = 14.sp)
    }
}

@Composable private fun Act(icon: ImageVector, label: String, goes: Boolean, tint: Color = c.ink, run: () -> Unit) =
    Row(Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = run).padding(horizontal = 16.dp, vertical = 13.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Icon(icon, null, Modifier.size(20.dp), tint = tint); Text(label, Modifier.weight(1f), color = tint); if (goes) Icon(Icons.next, null, Modifier.size(20.dp), tint = c.muted)
    }

/** Continue, or not? */
@Composable fun Ask(text: String, no: () -> Unit, yes: () -> Unit) =
    AlertDialog(no, { TextButton(yes) { Text(t("Continue"), color = c.accent) } }, dismissButton = { TextButton(no) { Text(t("Cancel"), color = c.ink) } }, text = { Text(text) }, containerColor = c.card)

@Composable fun Option(label: String, hint: String?, onClick: (() -> Unit)?, face: (@Composable () -> Unit)? = null, beside: String? = null, below: @Composable () -> Unit = {}, control: @Composable () -> Unit) =
    Row(Modifier.fillMaxWidth().then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier).padding(horizontal = 14.dp, vertical = 11.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        if (face != null) Box(Modifier.size(40.dp).clip(CircleShape)) { face() }
        Column(Modifier.weight(1f)) {
            // Under a label too long to have it beside it.
            FlowRow(horizontalArrangement = Arrangement.spacedBy(7.dp)) { Text(label, Modifier.alignByBaseline(), lineHeight = 21.sp); if (beside != null) Hint(beside, Modifier.alignByBaseline(), size = 12.sp) }
            hint?.let { Hint(it, size = 13.sp) }; below() }
        control()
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
                Text(app.email ?: t("Signed in"), Modifier.weight(1f), fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                IconBtn(Icons.leave, t("Sign out"), c.muted) { app.logout() }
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
            Hint(t("The server does not keep your email address, only a scrambled form of it to find your account. It keeps which articles you read, for up to 30 days, to show them as read on your other devices and to count them, what you starred, and which sources each device has on, to restore them. Without an account, what you read is kept under a random number for this device, and what you star stays on this device."), size = 12.sp)
        }
        error?.let { Hint(it, Modifier.padding(top = 6.dp), c.accent) }
    }
}

@Composable fun Importing(s: Site) = Hint(if (s.kind == "news") t("Importing: its first articles are on their way…") else t("Importing: its first episodes are on their way. Videos can take a few minutes."), size = 12.sp)

@Composable fun Field(value: String, set: (String) -> Unit, hint: String, type: KeyboardType, ok: Boolean, label: String, icon: ImageVector = Icons.send, enabled: Boolean = true, go: () -> Unit) =
    OutlinedTextField(value, set, Modifier.fillMaxWidth().padding(vertical = 8.dp), enabled, placeholder = { Text(hint, color = c.muted) }, singleLine = true, shape = RoundedCornerShape(12.dp),
        keyboardOptions = KeyboardOptions(keyboardType = type, imeAction = ImeAction.Go, autoCorrectEnabled = false), keyboardActions = KeyboardActions(onGo = { if (ok) go() }),
        trailingIcon = { IconBtn(icon, label, c.accent, ok, onClick = go) })
