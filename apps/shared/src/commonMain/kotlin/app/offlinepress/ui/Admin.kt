package app.offlinepress.ui

import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.offlinepress.*

/** The web app's own admin area, under this app's header: one page to keep, and always the server's version of it. */
@Composable fun Admin(app: App) {
    val session by produceState<String?>(null) { value = app.store.meta("session") }
    var failed by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize()) {
        TopBar(app, t("Admin area"))
        val signedIn = session
        if (failed) Column(Modifier.padding(16.dp)) {
            Hint(if (app.platform.connection() == Connection.OFFLINE) t("The admin area needs a connection.") else t("Could not load it from the server."))
            Btn(t("Try again"), { failed = false }, modifier = Modifier.padding(top = 10.dp))
        } else if (signedIn != null) ServerPage(app.api.base, "?app&lang=$language&theme=${if (c.dark) "dark" else "light"}#/admin${if (app.adminTab.isEmpty()) "" else "/" + app.adminTab}", signedIn, Modifier.fillMaxSize()) { failed = true }
    }
}
