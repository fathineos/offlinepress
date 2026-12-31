package app.offlinepress.android

import android.Manifest
import android.app.Application
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import app.offlinepress.AndroidPlatform
import app.offlinepress.App
import app.offlinepress.SyncJob
import app.offlinepress.SyncService
import app.offlinepress.ui.OfflinePress

/** One [App] for as long as the process runs: a sync or an episode goes on with the screen closed. */
class OfflinePressApplication : Application() {
    val platform by lazy { AndroidPlatform(this) }
    val app by lazy { App(platform).also { SyncService.stop = it::stopAll } }
    override fun onCreate() {
        super.onCreate()
        SyncJob.sync = { app.syncBySelf() }
        SyncJob.cut = { if (!platform.visible) app.cutSync() }
    }
}

class MainActivity : ComponentActivity() {
    private val notifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    override fun onCreate(savedInstanceState: Bundle?) {
        val splash = installSplashScreen()
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        if (Build.VERSION.SDK_INT >= 29) window.isNavigationBarContrastEnforced = false // the page's own colour under the buttons
        val a = application as OfflinePressApplication
        a.platform.askForNotifications = { if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) notifications.launch(Manifest.permission.POST_NOTIFICATIONS) }
        splash.setKeepOnScreenCondition { !a.app.ready }
        a.app.languageFromSystem() // changed in Android's settings: the activity starts again
        if (savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) shortcut(intent)
        setContent { OfflinePress(a.app) }
    }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); shortcut(intent) }
    private fun shortcut(i: Intent) { i.action?.removePrefix("app.offlinepress.")?.takeIf { it != i.action }?.let((application as OfflinePressApplication).app::open) }
    override fun onStart() { super.onStart(); (application as OfflinePressApplication).run { platform.visible = true; app.cameBack() } }
    override fun onStop() { (application as OfflinePressApplication).platform.visible = false; super.onStop() }
    override fun onDestroy() { (application as OfflinePressApplication).platform.askForNotifications = {}; super.onDestroy() }
}
