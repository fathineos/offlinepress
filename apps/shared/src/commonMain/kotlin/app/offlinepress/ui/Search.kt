package app.offlinepress.ui

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.offlinepress.*
import kotlinx.coroutines.delay

/** Sources and articles: those on the device at once, the server's a moment after typing stops. */
@Composable fun Search(app: App) {
    var q by rememberSaveable { mutableStateOf("") }
    var found by remember { mutableStateOf<SearchAnswer?>(null) }
    var failed by remember { mutableStateOf(false) }
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { if (q.isEmpty()) focus.requestFocus() }
    LaunchedEffect(q) {
        found = null; failed = false
        if (q.trim().length < 3) return@LaunchedEffect
        delay(400)
        try { found = app.api.search(q.trim()) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) { failed = true }
    }
    val f = fold(q.trim()); val l = latin(q.trim())
    val sources = remember(f, app.catalog, found) { if (f.isEmpty()) emptyList() else app.catalog.filter { s -> fold(s.name).contains(f) || latin(s.name).contains(l) || s.id in (found?.sites ?: emptyList()) } }
    val mine = remember(f, app.items) { if (f.length < 3) emptyList() else app.items.filter { fold(it.article.title).contains(f) }.take(50) }
    val others = found?.let { r -> val ids = app.items.mapTo(HashSet()) { it.id }; (r.articles + r.episodes).filter { it.id !in ids } } ?: emptyList()

    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            IconBtn(Icons.back, t("Back")) { app.back() }
            OutlinedTextField(q, { q = it }, Modifier.weight(1f).padding(end = 10.dp).focusRequester(focus), placeholder = { Text(t("Search sources and articles"), color = c.muted) }, singleLine = true, shape = CircleShape,
                trailingIcon = if (q.isEmpty()) null else ({ IconBtn(Icons.close, t("Clear"), c.muted) { q = "" } }))
        }
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 16.dp + sides(), end = 16.dp + sides(), bottom = 80.dp)) {
            if (sources.isNotEmpty()) {
                item { Title(t("Sources")) }
                items(sources, { "s" + it.id }) { s ->
                    val on = s.id in app.settings.sites
                    Row(Modifier.fillMaxWidth().clickable(on) { app.chip = "unread"; app.source = s.id; app.back() }.padding(vertical = 8.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                        Box(Modifier.size(40.dp).clip(CircleShape)) { Face(app, s.id) }
                        Column(Modifier.weight(1f)) { Text(s.flagged, fontWeight = FontWeight.SemiBold); s.description?.let { Hint(it, size = 13.sp) } }
                        if (on) Icon(Icons.next, null, tint = c.muted) else Btn(t("Add"), { app.turn(listOf(s.id), true); app.say(t("Added {name} · downloading its latest", "name" to s.name)) })
                    }
                }
            }
            if (mine.isNotEmpty()) { item { Title(t("On this device")) }; items(mine, { it.id }) { Found(app, it.article) } }
            if (others.isNotEmpty()) { item { Title(t("On the server")) }; items(others, { it.id }) { Found(app, it) } }
            item {
                Hint(when {
                    q.isBlank() -> ""
                    q.trim().length < 3 -> t("Type at least 3 letters to search articles.")
                    failed -> t("Only this device was searched: the server can't be reached.")
                    found == null -> t("Searching…")
                    sources.isEmpty() && mine.isEmpty() && others.isEmpty() -> t("Nothing found.")
                    else -> ""
                }, Modifier.padding(vertical = 16.dp))
            }
        }
    }
}

@Composable private fun Found(app: App, a: Article) = Column(Modifier.fillMaxWidth().clickable { app.go(Screen.Read(a.id)) }) {
    Hint(app.siteName(a.siteId) + " · " + ago(a.publishedAt), Modifier.padding(top = 10.dp), size = 13.sp)
    Text(a.title, Modifier.padding(top = 2.dp, bottom = 10.dp), fontFamily = Serif, fontWeight = FontWeight.Bold, fontSize = 17.sp, lineHeight = 22.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
    Line()
}
