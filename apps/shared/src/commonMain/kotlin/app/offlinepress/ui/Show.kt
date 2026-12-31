package app.offlinepress.ui

import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.offlinepress.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

/** Every episode a show has, as in the web app: one by one, or all of them. */
@Composable fun Show(app: App, id: String) {
    val s = app.site(id); val video = s?.kind == "video"
    var list by remember { mutableStateOf<List<Episode>?>(null) }
    var failed by remember { mutableStateOf(false) }
    var again by remember { mutableStateOf(0) }
    LaunchedEffect(id, again) {
        failed = false
        val bar = "list$id"
        try {
            var answer = try { app.api.episodes(id) } catch (e: CancellationException) { throw e } catch (_: Exception) { failed = true; return@LaunchedEffect }
            if (answer.episodes.isEmpty() && answer.listing) {
                // The server reads the list now: asked again every few seconds.
                app.waits[bar] = if (video) t("Loading videos…") else t("Loading episodes…")
                for (i in 1..40) {
                    delay(3000)
                    answer = try { app.api.episodes(id) } catch (e: CancellationException) { throw e } catch (_: Exception) { continue }
                    if (answer.episodes.isNotEmpty() || !answer.listing) break
                }
                if (answer.episodes.isNotEmpty()) {
                    app.say(if (video) t("The list of videos is ready.") else t("The list of episodes is ready."), t("Reload"), stays = true) { if (app.stack.last() == Screen.Show(id)) again++ else app.go(Screen.Show(id)) }
                    return@LaunchedEffect
                }
            }
            list = answer.episodes
        } finally { app.waits.remove(bar) }
    }
    val quality = app.settings.quality
    val sizes = remember(list, quality) { sizesOf(list ?: emptyList(), video, quality) }
    val here = remember(app.items, app.files) { app.items.filter { i -> i.article.siteId == id && i.article.media?.url?.let { app.store.has(it) } == true }.mapTo(HashSet()) { it.id } }
    var asking by remember { mutableStateOf<List<Episode>?>(null) }
    Column(Modifier.fillMaxSize()) {
        TopBar(app, s?.flagged ?: id)
        val all = list
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 16.dp + sides(), end = 16.dp + sides(), top = 12.dp, bottom = 110.dp)) {
            s?.description?.let { item { Hint(it, Modifier.padding(bottom = 10.dp)) } }
            if (failed) item { Hint(if (app.platform.connection() == Connection.OFFLINE) t("The full list of episodes needs a connection.") else t("Could not load the episodes from the server.")) }
            if (all == null) return@LazyColumn
            if (all.isEmpty()) { item { Hint(if (video) t("No videos listed yet.") else t("No episodes listed yet.")) }; return@LazyColumn }
            val missing = all.filter { it.id !in here && it.id !in app.picks.states }
            item("all") {
                Btn(if (missing.isEmpty()) t("All episodes are on this device") else t("Download all {n} (about {size})", "n" to missing.size, "size" to gb(missing.sumOf { sizes[it.id] ?: 0 })), { asking = missing }, missing.isNotEmpty())
                Hint(listOf(if (video) tn(all.size, "{n} video", "{n} videos") else tn(all.size, "{n} episode", "{n} episodes"), t("{n} on this device", "n" to here.size),
                    when (quality) { "low" -> t("Low"); "medium" -> t("Medium"); else -> t("High") }).joinToString(" · "), Modifier.padding(top = 8.dp, bottom = 6.dp), size = 13.sp)
                Line()
            }
            items(all, { it.id }) { e -> EpisodeRow(app, e, sizes[e.id] ?: 0, e.id in here) }
        }
    }
    asking?.let { some ->
        AlertDialog({ asking = null }, { TextButton({ asking = null; app.picks.pick(some.map { it.id }) }) { Text(t("Download"), color = c.accent) } }, dismissButton = { TextButton({ asking = null }) { Text(t("Cancel"), color = c.ink) } }, containerColor = c.card,
            text = { Text(t("Download {n} episodes (about {size}) to this device? Older episodes are fetched by the server first, one at a time, so this can take a while.", "n" to some.size, "size" to gb(some.sumOf { sizes[it.id] ?: 0 }))) })
    }
}

@Composable private fun EpisodeRow(app: App, e: Episode, size: Long, here: Boolean) {
    val pick = app.picks.states[e.id]
    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Column(Modifier.weight(1f).clickable { app.go(Screen.Read(e.id)) }) {
            Text(e.title, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, lineHeight = 20.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
            Hint(listOfNotNull(e.publishedAt?.let { app.platform.date(it, language, false).replace(TIME, "") }, e.duration?.let(::clock), "~" + mb(size)).joinToString(" · "), size = 12.sp)
            val state = when (pick?.state) {
                null -> if (here) t("✓ On device") else null
                Pick.State.WAITING -> t("Waiting for a connection")
                Pick.State.PREPARING -> if (pick.position > 1) t("Server: {pos} in line", "pos" to pick.position) else t("Server is getting it…")
                Pick.State.DOWNLOADING -> t("Downloading {pct}%", "pct" to ((pick.part ?: 0f) * 100).toInt())
                Pick.State.FAILED -> t("Failed")
            }
            state?.let { Hint(it, color = if (pick == null) c.ok else if (pick.state == Pick.State.FAILED) c.accent else c.muted, size = 12.sp) }
        }
        when {
            pick != null && pick.state != Pick.State.FAILED -> Link(t("Cancel")) { app.picks.drop(listOf(e.id)) }
            here && pick == null -> Link(t("Remove")) { app.removeEpisode(e.id) }
            else -> Small(if (pick != null) t("Retry") else t("Download")) {
                if (app.platform.connection() == Connection.OFFLINE) app.say(t("Connect to the internet to download")) else app.picks.pick(listOf(e.id))
            }
        }
    }
    Line()
}

@Composable private fun Small(text: String, run: () -> Unit) = Text(text, Modifier.clip(RoundedCornerShape(10.dp)).border(1.dp, c.muted.copy(alpha = .5f), RoundedCornerShape(10.dp)).clickable(role = Role.Button, onClick = run).padding(horizontal = 14.dp, vertical = 9.dp), fontSize = 14.sp, lineHeight = 18.sp, fontWeight = FontWeight.SemiBold)

private val TIME = Regex(""",?\s+\d{1,2}:\d{2}.*$""") // only the day
private fun gb(bytes: Long) = if (bytes > 1L shl 30) (bytes * 10 / (1L shl 30)).let { "${it / 10}.${it % 10} GB" } else mb(bytes)

/** Sizes at this quality, by the web app's sums: the feed gives the full size, or only the length; else the show's average. */
private fun sizesOf(list: List<Episode>, video: Boolean, quality: String): Map<String, Long> {
    val lengths = list.mapNotNull { it.duration ?: it.bytes?.let { b -> b / 16000.0 } }
    val average = if (lengths.isEmpty()) 3600.0 else lengths.average()
    return list.associate { e ->
        val seconds = e.duration ?: e.bytes?.let { it / 16000.0 } ?: average
        e.id to when {
            video -> e.bytes ?: (seconds * when (quality) { "low" -> 17000; "medium" -> 32000; else -> 48000 }).toLong()
            quality == "high" -> e.bytes ?: (seconds * 16000).toLong()
            else -> (seconds * if (quality == "medium") 8000 else 4000).toLong()
        }
    }
}
