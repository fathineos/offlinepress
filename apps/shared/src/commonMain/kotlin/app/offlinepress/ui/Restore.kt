package app.offlinepress.ui

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.offlinepress.*

/** Under the account, only when there is something to restore: what another device has on, and the stars missing here. */
@Composable fun RestorePanel(app: App) {
    val r = app.restore
    LaunchedEffect(app.user?.id) { r.entered() }
    val found = r.found ?: return
    if (app.user == null) return
    var ask by remember { mutableStateOf<Pair<String, () -> Unit>?>(null) }
    Spacer(Modifier.height(12.dp))
    Panel {
        Press(Icons.restore, t("Restore sources"), t("From another device, with your stars"), !r.busy, goes = false) { r.toggle() }
        if (!r.open) return@Panel
        val on = app.settings.sites; val list = r.list
        val more = list?.sites?.filter { it !in on } ?: emptyList(); val off = if (list != null) on.filter { it !in list.sites } else emptyList()
        for (l in found.lists) {
            Line(); OneList(app, l, if (found.lists.size > 1) l == list else null) { r.list = l }
            if (l == list) {
                Link(if (r.names) t("Hide sources") else t("Show sources"), Modifier.padding(start = 16.dp, bottom = 4.dp), 13.sp) { r.names = !r.names }
                if (r.names) { Line(); Names(app, listOf(Triple(t("Will be turned on"), more, if (c.dark) Color(0xFF6FC295) else c.ok), Triple(t("Already on"), l.sites.filter { it in on }, c.muted), Triple(t("Turned off by Overwrite"), off, c.accent))) }
            }
        }
        if (found.stars.isNotEmpty()) { Line(); Press(Icons.star, tn(found.stars.size, "Sync {n} missing star", "Sync {n} missing stars"), if (list == null) t("Episodes come without their file, until you download it") else null, !r.busy, c.star) { r.run(emptyList(), emptyList(), found.stars) } }
        if (more.isNotEmpty()) { Line(); Press(null, t("Merge"), tn(more.size, "Turns on {n} more source and keeps yours", "Turns on {n} more sources and keeps yours"), !r.busy) { r.run(more, emptyList(), found.stars) } }
        if (off.isNotEmpty()) { Line(); Press(null, t("Overwrite"), tn(off.size, "Leaves only these. Turns off {n} source", "Leaves only these. Turns off {n} sources"), !r.busy) {
            val names = if (off.size > 3) t("{n} sources", "n" to off.size) else off.joinToString(", ", transform = app::siteName)
            ask = t("Turn off {names}? Their articles and episodes are deleted from this device. Starred ones stay.", "names" to names) to { r.run(more, off, found.stars) }
        } }
    }
    ask?.let { (text, yes) -> Ask(text, { ask = null }) { ask = null; yes() } }
}

@Composable private fun Press(icon: ImageVector?, label: String, hint: String?, enabled: Boolean, tint: Color = c.ink, goes: Boolean = true, run: () -> Unit) =
    Row(Modifier.fillMaxWidth().clickable(enabled, role = Role.Button, onClick = run).padding(horizontal = 16.dp, vertical = 12.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        if (icon != null) Icon(icon, null, Modifier.size(20.dp), tint = tint)
        Column(Modifier.weight(1f)) { Text(label, lineHeight = 21.sp); hint?.let { Hint(it, size = 13.sp) } }
        if (goes) Icon(Icons.next, null, Modifier.size(20.dp), tint = c.muted)
    }

/** One device's: how many, since when, and the first icons. [chosen]: one of several, to choose from. */
@Composable private fun OneList(app: App, l: Restorable, chosen: Boolean?, choose: () -> Unit) =
    Row(Modifier.fillMaxWidth().then(if (chosen != null) Modifier.clickable(role = Role.RadioButton, onClick = choose) else Modifier).padding(horizontal = 16.dp, vertical = 12.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(tn(l.sites.size, "{n} source", "{n} sources"), lineHeight = 21.sp)
            Hint((if (l.kind == "android") t("Android app") else t("Browser")) + " · " + ago(l.at), size = 13.sp)
            if (l.gone > 0) Hint(tn(l.gone, "{n} is no longer offered", "{n} are no longer offered"), size = 13.sp)
            Row(Modifier.padding(top = 8.dp), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
                for (id in l.sites.take(6)) Box(Modifier.size(30.dp).clip(CircleShape)) { Face(app, id, 11.sp) }
                if (l.sites.size > 6) Hint("+${l.sites.size - 6}", size = 13.sp)
            }
        }
        if (chosen != null) RadioButton(chosen, null, colors = RadioButtonDefaults.colors(c.accent, c.muted))
    }

/** Every source of the list, by what would happen to it; a long one scrolls in its own box. */
@Composable private fun Names(app: App, groups: List<Triple<String, List<String>, Color>>) = LazyColumn(Modifier.fillMaxWidth().heightIn(max = 300.dp)) {
    for ((title, ids, color) in groups) if (ids.isNotEmpty()) {
        stickyHeader(title) { Text("$title (${ids.size})", Modifier.fillMaxWidth().background(c.paper).padding(horizontal = 16.dp, vertical = 6.dp).semantics { heading() }, color = color, fontWeight = FontWeight.Bold, fontSize = 13.sp, lineHeight = 18.sp) }
        items(ids, { "$title $it" }) { id ->
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 5.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                Box(Modifier.size(26.dp).clip(CircleShape)) { Face(app, id, 10.sp) }; Text(app.siteName(id), fontSize = 14.sp, lineHeight = 20.sp)
            }
        }
    }
}
