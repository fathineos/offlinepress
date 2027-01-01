package app.offlinepress

import android.annotation.SuppressLint
import android.app.*
import android.app.job.*
import android.content.*
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.*
import android.provider.Settings
import android.view.ViewGroup
import android.webkit.*
import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.PredictiveBackHandler
import androidx.activity.compose.LocalActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.OptIn
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.app.PictureInPictureModeChangedInfo
import androidx.core.net.toUri
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.core.content.pm.PackageInfoCompat
import androidx.core.view.*
import androidx.media3.common.*
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.*
import androidx.media3.ui.PlayerView
import io.ktor.client.engine.okhttp.OkHttp
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import okio.Path
import okio.Path.Companion.toOkioPath
import java.io.File
import java.text.DateFormat
import java.text.Normalizer
import java.text.SimpleDateFormat
import java.util.*

class AndroidPlatform(private val context: Context) : Platform {
    /** Asks to show notifications, the first time a sync or an episode could use one. */
    var askForNotifications: () -> Unit = {}
    override val engine = OkHttp
    override val dataDir: Path = context.filesDir.toOkioPath()
    override val language: String get() = Locale.getDefault().language
    private val seen = MutableStateFlow(false)
    /** On the screen now, by the activity. */
    var visible: Boolean
        get() = seen.value
        set(v) { seen.value = v; if (v) context.getSystemService(NotificationManager::class.java).cancel(2) }
    override val chosenLanguage: String? get() = if (Build.VERSION.SDK_INT < 33) null else context.getSystemService(LocaleManager::class.java).applicationLocales.let { if (it.isEmpty) "auto" else if (it[0].language == "el") "el" else "en" }
    override fun chooseLanguage(language: String) { if (Build.VERSION.SDK_INT >= 33) context.getSystemService(LocaleManager::class.java).applicationLocales = if (language == "auto") LocaleList.getEmptyLocaleList() else LocaleList.forLanguageTags(language) }
    override val player = AndroidPlayer(context) { askForNotifications() }

    override fun connection(): Connection {
        val m = context.getSystemService(ConnectivityManager::class.java)
        val n = m.getNetworkCapabilities(m.activeNetwork) ?: return Connection.OFFLINE
        return when {
            !n.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) -> Connection.OFFLINE
            n.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || n.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> Connection.WIFI
            else -> Connection.CELLULAR
        }
    }
    override fun whenOnline(run: () -> Unit) = context.getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: android.net.Network) = run()
    })
    override fun syncing(text: String?, part: Float?) { if (text != null && SyncService.text == null) askForNotifications(); SyncService.show(context, text, part) }
    override fun syncAt(ms: Long?) = SyncJob.plan(context, ms)
    override fun synced(text: String) {
        if (visible) return
        val m = context.getSystemService(NotificationManager::class.java)
        m.createNotificationChannel(NotificationChannel("synced", t("Sync finished"), NotificationManager.IMPORTANCE_LOW))
        m.notify(2, NotificationCompat.Builder(context, "synced").setSmallIcon(android.R.drawable.stat_sys_download_done).setContentTitle(t("Sync finished")).setContentText(text).setAutoCancel(true).setContentIntent(openApp(context)).build())
    }
    /** Not for a build of our own, signed with another key, nor for one a store keeps up to date. */
    override val version: Version? by lazy {
        val store = runCatching { if (Build.VERSION.SDK_INT >= 30) context.packageManager.getInstallSourceInfo(context.packageName).installingPackageName else @Suppress("DEPRECATION") context.packageManager.getInstallerPackageName(context.packageName) }.getOrNull()
        if (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0 || store == "com.android.vending") null
        else context.packageManager.getPackageInfo(context.packageName, 0).let { Version(PackageInfoCompat.getLongVersionCode(it).toInt(), it.versionName ?: "") }
    }
    override val canInstall get() = context.getSystemService(UserManager::class.java).run { !hasUserRestriction(UserManager.DISALLOW_INSTALL_APPS) && !hasUserRestriction(UserManager.DISALLOW_INSTALL_UNKNOWN_SOURCES) && (Build.VERSION.SDK_INT < 29 || !hasUserRestriction(UserManager.DISALLOW_INSTALL_UNKNOWN_SOURCES_GLOBALLY)) }
    override fun mayInstall() = context.packageManager.canRequestPackageInstalls()
    override fun askToInstall() = start(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + context.packageName)))
    override suspend fun install(file: Path): String? {
        seen.first { it } // Android's question can't come up over other apps
        val installer = context.packageManager.packageInstaller
        val answers = Channel<Intent>(Channel.UNLIMITED)
        val hear = object : BroadcastReceiver() { override fun onReceive(c: Context, i: Intent) { answers.trySend(i) } }
        val name = context.packageName + ".installed"
        ContextCompat.registerReceiver(context, hear, IntentFilter(name), ContextCompat.RECEIVER_NOT_EXPORTED)
        var session = 0
        try {
            withContext(Dispatchers.IO) {
                installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } } // left from before
                session = installer.createSession(PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                    setAppPackageName(context.packageName)
                    if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED) // where Android agrees
                })
                installer.openSession(session).use { s ->
                    val apk = file.toFile()
                    s.openWrite("app", 0, apk.length()).use { out -> apk.inputStream().use { it.copyTo(out) }; s.fsync(out) }
                    s.commit(PendingIntent.getBroadcast(context, session, Intent(name).setPackage(context.packageName), PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0).intentSender)
                }
            }
            for (i in answers) when (i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
                PackageInstaller.STATUS_PENDING_USER_ACTION -> IntentCompat.getParcelableExtra(i, Intent.EXTRA_INTENT, Intent::class.java)?.let(::start)
                PackageInstaller.STATUS_SUCCESS, PackageInstaller.STATUS_FAILURE_ABORTED -> return null
                else -> return i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "?"
            }
            return null
        } finally { context.unregisterReceiver(hear); runCatching { installer.abandonSession(session) } }
    }
    override fun share(title: String, url: String) = start(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_SUBJECT, title).putExtra(Intent.EXTRA_TEXT, url), null))
    override fun open(url: String) { if (url.startsWith("http")) start(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }
    private fun start(i: Intent) { try { context.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: ActivityNotFoundException) { } }
    override fun date(ms: Long, language: String, dayOnly: Boolean): String {
        val l = Locale.forLanguageTag(if (language == "el") "el-GR" else "en-GB")
        return (if (dayOnly) SimpleDateFormat("EEEE d MMMM", l) else DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT, l)).format(Date(ms))
    }
}

/** Android has put in a newer version, and closed the app for it: says so, to open it again. */
class Updated : BroadcastReceiver() {
    override fun onReceive(context: Context, i: Intent) {
        if (i.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        language = if (Locale.getDefault().language == "el") "el" else "en" // the app itself isn't open
        val m = context.getSystemService(NotificationManager::class.java)
        m.createNotificationChannel(NotificationChannel("updated", t("App updates"), NotificationManager.IMPORTANCE_LOW))
        m.notify(2, NotificationCompat.Builder(context, "updated").setSmallIcon(android.R.drawable.stat_sys_download_done).setContentTitle(t("OfflinePress was updated")).setContentText(t("Press to open it")).setAutoCancel(true).setContentIntent(openApp(context)).build())
    }
}

/** Keeps a sync going with the app closed or the screen off, and says how far it is in a notification. */
class SyncService : Service() {
    private var awake: PowerManager.WakeLock? = null
    override fun onBind(i: Intent?) = null
    override fun onCreate() {
        super.onCreate(); running = this
        awake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "offlinepress:sync").apply { acquire(3 * 3600_000L) }
        begin() // at once: a sync that ended by now stops this before onStartCommand, and Android closes an app that hasn't said it
    }
    override fun onDestroy() { running = null; awake?.takeIf { it.isHeld }?.release(); super.onDestroy() }
    override fun onStartCommand(i: Intent?, flags: Int, id: Int): Int {
        if (i?.action == "stop") { stop(); if (text == null) stopSelf(); return START_NOT_STICKY }
        begin()
        if (text == null) stopSelf()
        return START_NOT_STICKY
    }
    private fun begin() = ServiceCompat.startForeground(this, 1, notification(this, text ?: ""), if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0)
    /** Android gives such work a few hours a day. */
    override fun onTimeout(startId: Int, fgsType: Int) = stopSelf()

    companion object {
        private var running: SyncService? = null
        internal var text: String? = null; private set
        private var part: Float? = null
        private var shownAt = 0L
        /** The notification's Stop button. */
        var stop: () -> Unit = {}
        fun show(context: Context, now: String?, done: Float?) {
            val starting = text == null && now != null
            text = now; part = done
            // Android drops notifications that come too often.
            if (now != null && !starting && SystemClock.elapsedRealtime() - shownAt < 400) return
            shownAt = SystemClock.elapsedRealtime()
            if (starting && running == null) try { context.startForegroundService(Intent(context, SyncService::class.java)) } catch (_: IllegalStateException) { } // not from the background: the sync goes on without it
            else running?.let { if (now == null) it.stopSelf() else context.getSystemService(NotificationManager::class.java).notify(1, notification(context, now)) }
        }
        private fun notification(context: Context, text: String): Notification {
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel("sync", t("Syncing"), NotificationManager.IMPORTANCE_LOW))
            return NotificationCompat.Builder(context, "sync").setSmallIcon(android.R.drawable.stat_sys_download).setContentTitle("OfflinePress").setContentText(text).setOngoing(true).setOnlyAlertOnce(true).setContentIntent(openApp(context))
                .setProgress(1000, ((part ?: 0f) * 1000).toInt(), part == null)
                .addAction(0, t("Stop"), PendingIntent.getService(context, 0, Intent(context, SyncService::class.java).setAction("stop"), PendingIntent.FLAG_IMMUTABLE)).build()
        }
    }
}

/** "Sync automatically": Android starts this at about the time asked, with a connection, also after a restart. It gives it 10 minutes. */
class SyncJob : JobService() {
    private val scope = MainScope()
    override fun onStartJob(p: JobParameters): Boolean {
        running += p.jobId
        scope.launch { try { sync() } finally { running -= p.jobId; jobFinished(p, false) } }
        return true
    }
    /** Time's up, or the connection is gone. The app has planned the next one. */
    override fun onStopJob(p: JobParameters): Boolean { running -= p.jobId; cut(); return false }
    override fun onDestroy() { scope.cancel(); super.onDestroy() }

    companion object {
        var sync: suspend () -> Unit = {}
        var cut: () -> Unit = {}
        /** Planning a job under the number of one that runs would stop that one: the next takes another. */
        private val running = HashSet<Int>()
        fun plan(context: Context, at: Long?) {
            val jobs = context.getSystemService(JobScheduler::class.java)
            for (id in 1..3) if (id !in running) jobs.cancel(id)
            if (at != null) jobs.schedule(JobInfo.Builder((1..3).first { it !in running }, ComponentName(context, SyncJob::class.java)).setMinimumLatency((at - now()).coerceAtLeast(0))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setRequiresBatteryNotLow(true).setPersisted(true).build())
        }
    }
}

private fun openApp(context: Context): PendingIntent = PendingIntent.getActivity(context, 0, context.packageManager.getLaunchIntentForPackage(context.packageName), PendingIntent.FLAG_IMMUTABLE)

/** Lets Android show the player's controls and keep it playing in the background. */
class PlayerService : MediaSessionService() {
    override fun onGetSession(controller: MediaSession.ControllerInfo) = session
    companion object { internal var session: MediaSession? = null }
}

@OptIn(UnstableApi::class)
class AndroidPlayer(private val context: Context, private val first: () -> Unit) : Player {
    override val state = MutableStateFlow(Playing())
    private val scope = CoroutineScope(Dispatchers.Main)
    private var controller: Any? = null
    internal val exo: ExoPlayer by lazy {
        ExoPlayer.Builder(context).setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_SPEECH).build(), true)
            .setHandleAudioBecomingNoisy(true).setWakeMode(C.WAKE_MODE_NETWORK).setSeekBackIncrementMs(15_000).setSeekForwardIncrementMs(30_000).build().also { p ->
                p.addListener(object : androidx.media3.common.Player.Listener { override fun onEvents(player: androidx.media3.common.Player, events: androidx.media3.common.Player.Events) { tell(); if (p.isPlaying) tick(p) } })
                PlayerService.session = MediaSession.Builder(context, p).setSessionActivity(openApp(context)).setMediaButtonPreferences(listOf(
                    CommandButton.Builder(CommandButton.ICON_SKIP_BACK_15).setDisplayName(t("Back 15 seconds")).setPlayerCommand(androidx.media3.common.Player.COMMAND_SEEK_BACK).setSlots(CommandButton.SLOT_BACK).build(),
                    CommandButton.Builder(CommandButton.ICON_SKIP_FORWARD_30).setDisplayName(t("Forward 30 seconds")).setPlayerCommand(androidx.media3.common.Player.COMMAND_SEEK_FORWARD).setSlots(CommandButton.SLOT_FORWARD).build())).build()
            }
    }
    private var ticking: Job? = null
    /** Where it is, only while it plays. */
    private fun tick(p: ExoPlayer) { if (ticking?.isActive != true) ticking = scope.launch { while (p.isPlaying) { delay(500); tell() } } }
    private fun tell() {
        val id = exo.currentMediaItem?.mediaId
        state.value = if (id == null) Playing() else Playing(id, exo.playWhenReady && exo.playbackState != androidx.media3.common.Player.STATE_ENDED && exo.playerError == null, exo.currentPosition / 1000.0,
            exo.duration.takeIf { it > 0 }?.div(1000.0) ?: 0.0, exo.playbackState == androidx.media3.common.Player.STATE_ENDED, exo.playerError != null)
    }
    override fun play(item: Item, source: String, artwork: String?, siteName: String, from: Double) {
        first()
        val info = MediaMetadata.Builder().setTitle(item.article.title).setArtist(siteName)
        artwork?.let { path -> runCatching { File(path).readBytes() }.getOrNull()?.takeIf { it.size < 500_000 }?.let { info.setArtworkData(it, MediaMetadata.PICTURE_TYPE_FRONT_COVER) } }
        exo.setMediaItem(MediaItem.Builder().setMediaId(item.id).setUri(if (source.startsWith("/")) Uri.fromFile(File(source)) else Uri.parse(source)).setMediaMetadata(info.build()).build(), (from * 1000).toLong())
        exo.prepare(); exo.play()
        // A connected controller is what starts the service.
        if (controller == null) controller = MediaController.Builder(context, SessionToken(context, ComponentName(context, PlayerService::class.java))).buildAsync()
    }
    override fun toggle() { if (exo.isPlaying) exo.pause() else exo.play() }
    override fun seek(to: Double) { exo.seekTo((to * 1000).toLong().coerceAtLeast(0)); tell() }
    override fun stop() { if (controller != null) { exo.pause(); tell(); exo.stop(); exo.clearMediaItems() } }
}

@OptIn(UnstableApi::class)
@Composable actual fun VideoSurface(player: Player, modifier: Modifier, full: Boolean, setFull: (Boolean) -> Unit) {
    val activity = LocalActivity.current
    if (full && activity != null) DisposableEffect(Unit) {
        val bars = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
        activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE; bars.hide(WindowInsetsCompat.Type.systemBars())
        onDispose { activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED; bars.show(WindowInsetsCompat.Type.systemBars()) }
    }
    val exo = (player as AndroidPlayer).exo
    val now by player.state.collectAsState()
    var place by remember { mutableStateOf<android.graphics.Rect?>(null) }
    SmallWindow(exo, now.playing, place)
    AndroidView({ PlayerView(it).apply { this.player = exo; keepScreenOn = true; useController = full; setShowNextButton(false); setShowPreviousButton(false); setFullscreenButtonClickListener { setFull(!full) } } }, modifier.onGloballyPositioned { l -> if (!activity.let { it?.isInPictureInPictureMode == true }) place = l.boundsInWindow().run { android.graphics.Rect(left.toInt(), top.toInt(), right.toInt(), bottom.toInt()) } }, onRelease = { it.player = null })
}
/** Leaving the app while a video plays: it goes on in a small window. */
@Composable private fun SmallWindow(exo: ExoPlayer, playing: Boolean, place: android.graphics.Rect?) {
    val activity = LocalActivity.current as? ComponentActivity ?: return
    if (!activity.packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) return
    val size = exo.videoSize
    val params = remember(playing, place, size) {
        PictureInPictureParams.Builder().apply {
            // Android takes shapes between 1:2.39 and 2.39:1.
            if (size.width > 0 && size.height > 0) setAspectRatio(android.util.Rational((size.width * 1000f / size.height).toInt().coerceIn(420, 2380), 1000))
            if (place != null) setSourceRectHint(place)
            if (Build.VERSION.SDK_INT >= 31) setAutoEnterEnabled(playing).setSeamlessResizeEnabled(true)
        }.build()
    }
    LaunchedEffect(params) { activity.setPictureInPictureParams(params) }
    if (Build.VERSION.SDK_INT >= 31) DisposableEffect(activity) { onDispose { activity.setPictureInPictureParams(PictureInPictureParams.Builder().setAutoEnterEnabled(false).build()) } }
    else if (playing) DisposableEffect(params) {
        val leave = Runnable { runCatching { activity.enterPictureInPictureMode(params) } }
        activity.addOnUserLeaveHintListener(leave); onDispose { activity.removeOnUserLeaveHintListener(leave) }
    }
}
@Composable actual fun inSmallWindow(): Boolean {
    val activity = LocalActivity.current as? ComponentActivity ?: return false
    var small by remember { mutableStateOf(activity.isInPictureInPictureMode) }
    DisposableEffect(activity) {
        val change = androidx.core.util.Consumer<PictureInPictureModeChangedInfo> {
            small = it.isInPictureInPictureMode
            // Closed with its ×, not made large again.
            if (!small && !activity.lifecycle.currentState.isAtLeast(androidx.lifecycle.Lifecycle.State.STARTED)) PlayerService.session?.player?.pause()
        }
        activity.addOnPictureInPictureModeChangedListener(change); onDispose { activity.removeOnPictureInPictureModeChangedListener(change) }
    }
    return small
}
@SuppressLint("SetJavaScriptEnabled") // the server's own page, as in a browser: nothing of the app is given to it
@Composable actual fun ServerPage(server: String, page: String, session: String, modifier: Modifier, failed: () -> Unit) {
    val paper = app.offlinepress.ui.c.paper.toArgb(); val fail by rememberUpdatedState(failed)
    var chosen by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }
    var asked by remember { mutableStateOf<Pair<String, JsResult>?>(null) }
    asked?.let { (text, answer) -> app.offlinepress.ui.Ask(text, { asked = null; answer.cancel() }) { asked = null; answer.confirm() } }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { chosen?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(it.resultCode, it.data)); chosen = null }
    // Signed in only while it's open.
    DisposableEffect(Unit) { onDispose { CookieManager.getInstance().removeAllCookies(null); WebStorage.getInstance().deleteAllData() } }
    key(page) {
        AndroidView({ context ->
            WebView(context).apply {
                layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
                setBackgroundColor(paper)
                settings.javaScriptEnabled = true; settings.domStorageEnabled = true; settings.allowFileAccess = false; settings.allowContentAccess = false
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                        if (request.url.toString().startsWith(server)) return false
                        if (request.url.scheme == "https" || request.url.scheme == "http") runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, request.url)) }
                        return true
                    }
                    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) { if (request.isForMainFrame) fail() }
                    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) { if (request.isForMainFrame) fail() }
                    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean { fail(); return true }
                }
                webChromeClient = object : WebChromeClient() {
                    override fun onShowFileChooser(view: WebView, done: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                        chosen?.onReceiveValue(null); chosen = done
                        return runCatching { picker.launch(params.createIntent()) }.onFailure { chosen = null }.isSuccess
                    }
                    override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult): Boolean {
                        asked = message to result
                        return true
                    }
                }
                val path = server.toUri().path?.ifEmpty { null } ?: "/"
                CookieManager.getInstance().setCookie(server, "op_session=$session; Path=$path; HttpOnly; SameSite=Lax" + if (server.startsWith("https:")) "; Secure" else "") { loadUrl(server + page) }
            }
        }, modifier, onRelease = { it.destroy() })
    }
}
@Composable actual fun OnBackGesture(enabled: Boolean, back: suspend (Flow<BackSwipe>) -> Unit) =
    PredictiveBackHandler(enabled) { events -> back(events.map { BackSwipe(it.progress, it.swipeEdge == BackEventCompat.EDGE_LEFT) }) }
@Composable actual fun OnBack(enabled: Boolean, back: () -> Unit) = BackHandler(enabled, back)
actual fun now() = System.currentTimeMillis()
actual fun startOfDay(ms: Long): Long = Calendar.getInstance().run { timeInMillis = ms; set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0); timeInMillis }
actual fun newId(): String = UUID.randomUUID().toString()
actual fun countryName(code: String, language: String): String = Locale.Builder().setRegion(code).build().getDisplayCountry(Locale.forLanguageTag(language))
actual fun stripAccents(text: String): String = Normalizer.normalize(text, Normalizer.Form.NFD).replace(Regex("\\p{M}+"), "")
