// Android half of the OpenAgentd mobile shell bridge. Called only from the
// shell's Rust code (see ../../../../src/android.rs), never from JavaScript.

package app.openagentd.shell

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.webkit.MimeTypeMap
import android.webkit.WebView
import androidx.activity.BackEventCompat
import androidx.activity.ComponentActivity
import androidx.appcompat.app.AppCompatActivity
import androidx.activity.result.ActivityResultCallback
import androidx.activity.result.ActivityResultCaller
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.contract.ActivityResultContract
import androidx.browser.auth.AuthTabIntent
import androidx.browser.customtabs.CustomTabsClient
import androidx.activity.OnBackPressedCallback
import androidx.core.content.FileProvider
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File
import kotlin.math.roundToInt

@InvokeArg
class ShareArgs {
    lateinit var path: String
}

@InvokeArg
class SecretArgs {
    lateinit var service: String
    lateinit var user: String
    var value: String? = null
}

@InvokeArg
class CloudKeyArgs {
    /** 0 identity, 1 box, 2 sign (`CloudKeyStore`). */
    var item: Int = -1
    var value: String? = null
    /** The line the system prompt shows when item 2 is read. */
    var reason: String? = null
}

@InvokeArg
class PushContextArgs {
    /** JSON, or null to forget it (signed out). */
    var json: String? = null
}

@InvokeArg
class SignInWindowArgs {
    lateinit var url: String
    lateinit var scheme: String
}

@InvokeArg
class ThemeArgs {
    /** "light", "dark", or "system", validated by the shell's `theme.rs`. */
    lateinit var preference: String
}

@InvokeArg
class BackStateArgs {
    /** The page has something of its own to go back to (a page, a sheet). */
    var inApp: Boolean = false
    /** The page is on its first screen: Back leaves the app, never the history. */
    var atRoot: Boolean = false
}

@TauriPlugin
class ShellPlugin(private val activity: Activity) : Plugin(activity) {
    companion object {
        /**
         * Largest system font scale the web UI follows: the same cap as iOS
         * Dynamic Type (`web/src/lib/dynamic-type.ts`), past which a phone
         * has too little width left for the layout.
         */
        const val MAX_FONT_SCALE = 1.25f

        /**
         * The intent extra the notification plugin (tauri-plugin-notification,
         * `NOTIFICATION_INTENT_KEY`) puts the tapped notification's id in.
         */
        const val NOTIFICATION_ID_EXTRA = "NotificationId"

        /**
         * The status bar height in CSS px (dp), measured by [fitInsideSystemBars].
         * The page reserves it with `--oa-safe-top` (web/src/lib/page/safe-area.ts):
         * the WebView draws under the bar, and its System WebView reports no
         * safe-area insets, so `env(safe-area-inset-top)` is 0 there.
         */
        @Volatile
        var safeAreaTopDp: Int = 0
            private set

        /**
         * The WebView `textZoom` (percent) for a system font scale. Like iOS
         * it never shrinks the UI below its design size, and it ignores a
         * scale that is not a usable number.
         */
        fun textZoomPercent(fontScale: Float): Int =
            if (!fontScale.isFinite() || fontScale <= 0f) 100
            else (fontScale.coerceIn(1f, MAX_FONT_SCALE) * 100).roundToInt()
    }

    private val secrets by lazy { KeystoreSecretStore(activity.applicationContext) }
    private val cloudKeys by lazy { CloudKeyStore(activity.applicationContext) }
    private val themePrefs by lazy {
        activity.applicationContext.getSharedPreferences("openagentd_theme", Activity.MODE_PRIVATE)
    }
    private var webView: WebView? = null

    /**
     * The id of the app's own notification whose tap started this activity.
     * The notification plugin reports that tap before the page listens, so
     * the shell reads it once with [takeLaunchNotification].
     */
    private var launchNotification: Int? = null

    /** Account push taps (`AccountNotifications`) the page has not read yet. */
    private val accountTaps = mutableListOf<String>()

    /**
     * Every Back. Added in [load], after Tauri's `AppPlugin` callback, so it
     * runs first and Tauri's never does: Tauri's finishes the activity at the
     * end of the history, and tearing the WebView down that way crashes the
     * process (a destroyed mutex in the Rust side), losing the app's state.
     *
     * While the page has something of its own to go back to ([setBackState]),
     * the gesture reaches the page (`openagentd:back` events,
     * `web/src/lib/back/back-button.ts`), which moves its top page with it, as
     * Android's predictive back does; the progress events need
     * `enableOnBackInvokedCallback` in the manifest
     * (`mobile/scripts/patch-android-theme.sh`). Otherwise Back goes back in
     * the WebView's history, or sends the app to the background as Android
     * does on a first screen.
     */
    private val backCallback = object : OnBackPressedCallback(true) {
        override fun handleOnBackStarted(backEvent: BackEventCompat) {
            if (backInApp) sendBack("start", 0f)
        }
        override fun handleOnBackProgressed(backEvent: BackEventCompat) {
            if (backInApp) sendBack("progress", backEvent.progress)
        }
        override fun handleOnBackCancelled() {
            if (backInApp) sendBack("cancel", 0f)
        }
        override fun handleOnBackPressed() {
            val view = webView
            when {
                backInApp -> sendBack("commit", 1f)
                !backAtRoot && view?.canGoBack() == true -> view.goBack()
                else -> host.moveTaskToBack(true)
            }
        }
    }

    /** The page's last [setBackState]. */
    private var backInApp = false
    private var backAtRoot = false

    /**
     * The activity the WebView lives in now. The plugin outlives an activity
     * Android recreates (a new navigation mode), so [activity] can be the
     * destroyed one.
     */
    private val host: Activity
        get() {
            var context = webView?.context
            while (context is android.content.ContextWrapper) {
                if (context is Activity) return context
                context = context.baseContext
            }
            return activity
        }

    private fun sendBack(phase: String, progress: Float) {
        val p = if (progress.isFinite()) progress.coerceIn(0f, 1f) else 0f
        webView?.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('openagentd:back',{detail:{phase:'$phase',progress:$p}}))",
            null,
        )
    }

    /** Queues the account tap `intent` carries, if this app posted it. */
    private fun queueAccountTap(intent: Intent?): Boolean {
        val tap = intent?.getStringExtra(AccountNotifications.TAP_EXTRA) ?: return false
        val key = intent.getStringExtra(AccountNotifications.TAP_KEY_EXTRA)
        intent.removeExtra(AccountNotifications.TAP_EXTRA)
        intent.removeExtra(AccountNotifications.TAP_KEY_EXTRA)
        // Another app can start this activity with any extras; only a
        // notification posted here knows the key.
        if (key == null || key != AccountNotifications.tapKey(activity.applicationContext)) return false
        synchronized(accountTaps) { accountTaps.add(tap) }
        return true
    }

    /** The boot page's paper tone (web/index.html) for an appearance. */
    private fun paper(dark: Boolean): Int =
        if (dark) 0xFF15110D.toInt() else 0xFFFBF9F5.toInt()

    private fun systemIsDark(): Boolean =
        (activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES

    /** The web UI's last theme pick, or the system appearance without one. */
    private fun isDark(preference: String?): Boolean = when (preference) {
        "dark" -> true
        "light" -> false
        else -> systemIsDark()
    }

    override fun load(webView: WebView) {
        super.load(webView)
        launchNotification = activity.intent
            ?.takeIf { it.action == Intent.ACTION_MAIN }
            ?.getIntExtra(NOTIFICATION_ID_EXTRA, Int.MIN_VALUE)
            ?.takeIf { it != Int.MIN_VALUE }
        queueAccountTap(activity.intent)
        attach(webView)
        applyFontScale(activity.resources.configuration.fontScale)
    }

    /**
     * Fit, paint and take Back for [webView]. Tauri calls [load] once per
     * plugin, but Android recreates the activity, with a fresh WebView, for
     * changes the manifest cannot opt out of (a new navigation mode). Without
     * this the plugin kept the destroyed WebView: the new page sat under the
     * system bars and Back finished the activity, which crashes (see
     * [backCallback]). [onResume] calls it again for the new WebView. The
     * back state is the page's to set ([setBackState]): the new page sends
     * its own as it starts, possibly before this runs.
     */
    private fun attach(webView: WebView) {
        this.webView = webView
        // The page gives its own haptics (a long press's medium tap); the
        // WebView's HEAVY_CLICK on the same press made it vibrate twice.
        webView.isHapticFeedbackEnabled = false
        fitInsideSystemBars(webView)
        backCallback.remove()
        (host as? ComponentActivity)?.let { it.onBackPressedDispatcher.addCallback(it, backCallback) }
        // Tauri applies the config's single (light) backgroundColor right
        // after this hook. Repaint once it has, in the theme the page will
        // paint, so a dark launch shows dark paper until the page does. A
        // recreated activity may attach the WebView only after this hook, so
        // the bars are fitted again then.
        val dark = isDark(themePrefs.getString("preference", null))
        webView.post {
            fitInsideSystemBars(webView)
            paint(dark)
        }
    }

    override fun onResume(activity: AppCompatActivity) {
        super.onResume(activity)
        val content = activity.findViewById<android.view.ViewGroup>(android.R.id.content) ?: return
        val found = findWebView(content)
        if (found != null) {
            if (found !== webView) rebind(found, activity)
            return
        }
        // A recreated activity gets its WebView from wry (`setContentView`)
        // only after it resumes. Attach the moment it is added, before its
        // first layout and insets: a WebView that saw the bars itself keeps
        // them as a safe area, and the page then counts the top bar twice.
        content.setOnHierarchyChangeListener(object : android.view.ViewGroup.OnHierarchyChangeListener {
            override fun onChildViewAdded(parent: android.view.View, child: android.view.View) {
                val added = findWebView(child) ?: return
                content.setOnHierarchyChangeListener(null)
                rebind(added, activity)
            }
            override fun onChildViewRemoved(parent: android.view.View, child: android.view.View) {}
        })
    }

    private fun rebind(webView: WebView, activity: Activity) {
        attach(webView)
        applyFontScale(activity.resources.configuration.fontScale)
    }

    private fun findWebView(view: android.view.View): WebView? {
        if (view is WebView) return view
        val group = view as? android.view.ViewGroup ?: return null
        for (i in 0 until group.childCount) findWebView(group.getChildAt(i))?.let { return it }
        return null
    }

    /**
     * The WebView, the bands around it (system bars, cutout) and the bar
     * icons in the theme's paper. Android's own scrim behind a 3-button
     * navigation bar is turned off: it follows the system's theme, not the
     * app's, so it showed as a seam and, with the two themes opposite, left
     * the buttons too faint to see.
     */
    private fun paint(dark: Boolean) {
        webView?.setBackgroundColor(paper(dark))
        (webView?.parent as? android.view.View)?.setBackgroundColor(paper(dark))
        val window = host.window
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.isNavigationBarContrastEnforced = false
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    /**
     * Keep the WebView inside the system bars, the display cutout and the
     * soft keyboard, except the status bar: the WebView draws under it, so a
     * sheet's dim covers the strip behind it with the page (the page's scrim
     * cannot reach a band the WebView is not laid out in). The activity draws
     * edge to edge (`enableEdgeToEdge`, target SDK 35+), so Android no longer
     * resizes the window for the keyboard, and a WebView that does not report
     * these insets to the page (System WebView 124 reports none:
     * `env(safe-area-inset-*)` is 0) left the composer under the keyboard and
     * the gesture bar, and the header under the status bar and, in landscape,
     * the cutout.
     *
     * The WebView's parent takes the cutout, the gesture bar and the keyboard
     * as padding (painted paper, [paint]), so the page is laid out inside
     * them and its viewport shrinks for the keyboard as on iOS. The status
     * bar height is remembered for [safeAreaTop]: the page reserves it
     * above its header, because the WebView does not report it as a
     * safe-area inset.
     */
    private fun fitInsideSystemBars(webView: WebView) {
        val parent = webView.parent as? android.view.View ?: return
        val bars = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        ViewCompat.setOnApplyWindowInsetsListener(parent) { view, insets ->
            val edges = insets.getInsets(bars)
            val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            view.setPadding(edges.left, 0, edges.right, maxOf(edges.bottom, keyboard))
            safeAreaTopDp = (edges.top / view.resources.displayMetrics.density).roundToInt()
            WindowInsetsCompat.Builder(insets)
                .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
                .setInsets(bars, Insets.NONE)
                .build()
        }
        ViewCompat.requestApplyInsets(parent)
    }

    /**
     * Android's WebView ignores the system font size unless the app sets
     * `textZoom` (it is 100 by default, and neither wry's `RustWebView` nor
     * Tauri touches it), so the page stayed at design size however large the
     * user's text was. Zoom it by the system scale, capped at
     * [MAX_FONT_SCALE].
     *
     * `textZoom` is the page's only system-size factor: iOS's Dynamic Type
     * hook (`useDynamicType`) is iOS-only, and the app's own Text size is CSS
     * (`--oa-text-scale`) applied before the zoom. So the result is system
     * scale x Text size, each counted once.
     *
     * The manifest lists `fontScale` in `configChanges`
     * (`mobile/scripts/patch-android-theme.sh`): recreating the activity for
     * a new font size left the keyboard over the composer, so
     * [onConfigurationChanged] applies it in place.
     */
    private fun applyFontScale(fontScale: Float) {
        val view = webView ?: return
        val percent = textZoomPercent(fontScale)
        // WebSettings belong to the UI thread; posting also queues this ahead
        // of the page load Tauri posts after `load`, so the first paint is
        // already zoomed.
        view.post { view.settings.textZoom = percent }
    }

    /**
     * A tapped account notification while the app runs. The page reads taps
     * when it becomes visible; the app may already be in front, so it is
     * told as it would be on resume.
     */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (!queueAccountTap(intent)) return
        webView?.post {
            webView?.evaluateJavascript("document.dispatchEvent(new Event('visibilitychange'))", null)
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        applyFontScale(newConfig.fontScale)
    }

    override fun onDestroy(activity: AppCompatActivity) {
        val old = findWebView(activity.window.decorView)
        if (old != null && old === webView) webView = null
        // wry builds a new WebView for a recreated activity and never
        // destroys the old one, which kept its page and open streams. After
        // a few recreations they held all six connections Chromium allows
        // per host and the live page could not reach the server. A finishing
        // activity is left to wry's own teardown.
        if (old != null && !activity.isFinishing) {
            old.stopLoading()
            old.loadUrl("about:blank")
            (old.parent as? android.view.ViewGroup)?.removeView(old)
            old.destroy()
        }
        super.onDestroy(activity)
    }

    /** Share a file from the app cache directory through the system chooser. */
    @Command
    fun shareFile(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(ShareArgs::class.java)
            val file = File(args.path).canonicalFile
            val cacheDir = activity.cacheDir.canonicalFile
            // The FileProvider only maps the cache directory; refuse anything
            // else up front with a clear error instead of an opaque exception.
            if (!file.path.startsWith(cacheDir.path + File.separator) || !file.isFile) {
                invoke.reject("Only downloaded files in the app cache can be shared")
                return
            }
            val uri = FileProvider.getUriForFile(
                activity,
                "${activity.packageName}.openagentd.fileprovider",
                file,
            )
            val mime = MimeTypeMap.getSingleton()
                .getMimeTypeFromExtension(file.extension.lowercase())
                ?: "application/octet-stream"
            val send = Intent(Intent.ACTION_SEND).apply {
                type = mime
                putExtra(Intent.EXTRA_STREAM, uri)
                // ClipData carries the read grant through the chooser.
                clipData = ClipData.newRawUri(file.name, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            activity.runOnUiThread {
                try {
                    activity.startActivity(Intent.createChooser(send, file.name))
                    invoke.resolve()
                } catch (ex: Exception) {
                    invoke.reject(ex.message ?: "Could not open the share sheet")
                }
            }
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "Could not share the file")
        }
    }

    @Command
    fun secretGet(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SecretArgs::class.java)
            val result = JSObject()
            secrets.get(args.service, args.user)?.let { result.put("value", it) }
            invoke.resolve(result)
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "Credential store unavailable")
        }
    }

    @Command
    fun secretSet(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SecretArgs::class.java)
            val value = args.value
            if (value == null) {
                invoke.reject("Missing secret value")
                return
            }
            secrets.set(args.service, args.user, value)
            invoke.resolve()
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "Credential store unavailable")
        }
    }

    @Command
    fun secretDelete(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(SecretArgs::class.java)
            val result = JSObject()
            result.put("deleted", secrets.delete(args.service, args.user))
            invoke.resolve(result)
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "Credential store unavailable")
        }
    }

    /** Whether this phone can hold account keys: `{ api, secureLock, hardware }`. */
    @Command
    fun cloudKeysAvailability(invoke: Invoke) {
        try {
            val a = cloudKeys.availability()
            val result = JSObject()
            result.put("api", a.api)
            result.put("secureLock", a.secureLock)
            result.put("hardware", a.hardware)
            invoke.resolve(result)
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "Keystore unavailable")
        }
    }

    @Command
    fun cloudKeySet(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(CloudKeyArgs::class.java)
            val value = args.value ?: return invoke.reject("Missing key value")
            cloudKeys.set(args.item, value)
            invoke.resolve()
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "Keystore unavailable")
        }
    }

    /**
     * `{ status, value?, message? }`. Reading item 2 shows the system prompt
     * (fingerprint or screen lock) and answers once the person is done.
     */
    @Command
    fun cloudKeyGet(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(CloudKeyArgs::class.java)
        } catch (ex: Exception) {
            return invoke.reject(ex.message ?: "Invalid key item")
        }
        val answer = { read: CloudKeyStore.Read ->
            val result = JSObject()
            result.put("status", read.status)
            read.value?.let { result.put("value", it) }
            read.message?.let { result.put("message", it) }
            invoke.resolve(result)
        }
        try {
            if (args.item != CloudKeyStore.SIGN) return answer(cloudKeys.get(args.item))
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
                return answer(CloudKeyStore.Read("error", message = "Accounts need Android 11 or later."))
            }
            cloudKeys.unlockSign(activity, args.reason ?: "", answer)
        } catch (ex: Exception) {
            answer(CloudKeyStore.Read("error", message = ex.message ?: ex.javaClass.simpleName))
        }
    }

    /** Signing out: every account key item and both Keystore keys. `{ left }` */
    @Command
    fun cloudKeysClear(invoke: Invoke) {
        try {
            cloudKeys.clear()
            val result = JSObject()
            result.put("left", cloudKeys.hasAnyKey())
            invoke.resolve(result)
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "Keystore unavailable")
        }
    }

    /**
     * Send the app to the background, as Back does on a root activity. The
     * web UI owns Back, so it calls this on its first screen instead of
     * finishing the activity.
     */
    @Command
    fun moveTaskToBack(invoke: Invoke) {
        host.runOnUiThread {
            host.moveTaskToBack(true)
            invoke.resolve()
        }
    }

    /**
     * What Back does next ([backCallback]): the page's own, or, on the first
     * screen, leave the app rather than walk back through the chats shown
     * before.
     */
    @Command
    fun setBackState(invoke: Invoke) {
        val args = try {
            invoke.parseArgs(BackStateArgs::class.java)
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "Invalid back state")
            return
        }
        host.runOnUiThread {
            backInApp = args.inApp
            backAtRoot = args.atRoot
            invoke.resolve()
        }
    }

    /**
     * Whether the default browser has Auth Tab. Without it the system would
     * open a Custom Tab, whose link another app may claim.
     */
    @Command
    fun signInWindowAvailable(invoke: Invoke) {
        val browser = CustomTabsClient.getPackageName(host, emptyList())
        val answer = JSObject()
        answer.put("available", browser != null && CustomTabsClient.isAuthTabSupported(host, browser))
        invoke.resolve(answer)
    }

    /**
     * The status bar height in CSS px, which the page reserves above its
     * header: the WebView draws under the bar (see [fitInsideSystemBars]) and
     * its System WebView reports no safe-area insets of its own.
     */
    @Command
    fun safeAreaTop(invoke: Invoke) {
        val result = JSObject()
        result.put("top", safeAreaTopDp)
        invoke.resolve(result)
    }

    /** Shows the sign-in page; answers `{ link? }` when it closes, with the link the page went to. */
    @Command
    fun openSignInWindow(invoke: Invoke) {
        val args = invoke.parseArgs(SignInWindowArgs::class.java)
        host.runOnUiThread {
            val owner = host as? ComponentActivity
                ?: return@runOnUiThread invoke.reject("The sign-in page did not open")
            // Registered per use: the plugin outlives an activity, and the
            // library's own way must run before the activity starts.
            var launcher: ActivityResultLauncher<Intent>? = null
            val caller = object : ActivityResultCaller {
                override fun <I, O> registerForActivityResult(contract: ActivityResultContract<I, O>, callback: ActivityResultCallback<O>) =
                    registerForActivityResult(contract, owner.activityResultRegistry, callback)
                override fun <I, O> registerForActivityResult(contract: ActivityResultContract<I, O>, registry: ActivityResultRegistry, callback: ActivityResultCallback<O>) =
                    registry.register("openagentd-sign-in", contract, callback)
            }
            try {
                launcher = AuthTabIntent.registerActivityResultLauncher(caller) { result ->
                    launcher?.unregister()
                    val answer = JSObject()
                    if (result.resultCode == AuthTabIntent.RESULT_OK) result.resultUri?.let { answer.put("link", it.toString()) }
                    invoke.resolve(answer)
                }
                AuthTabIntent.Builder().build().launch(launcher, Uri.parse(args.url), args.scheme)
            } catch (ex: Exception) {
                launcher?.unregister()
                invoke.reject(ex.message ?: "The sign-in page did not open")
            }
        }
    }

    /**
     * The notification tap that started the app, once, and the account push
     * taps since the last call: `{ id?, taps? }` (`taps` a JSON array).
     */
    @Command
    fun takeLaunchNotification(invoke: Invoke) {
        val result = JSObject()
        launchNotification?.let { result.put("id", it) }
        launchNotification = null
        val taps = synchronized(accountTaps) { accountTaps.toList().also { accountTaps.clear() } }
        if (taps.isNotEmpty()) result.put("taps", taps.joinToString(",", "[", "]"))
        invoke.resolve(result)
    }

    /** What the push service needs to open letters (`Push.setContext`). */
    @Command
    fun setPushContext(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(PushContextArgs::class.java)
            Push.setContext(activity.applicationContext, args.json)
            invoke.resolve()
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "Could not keep the push context")
        }
    }

    /** `{ configured, enabled, token?, error? }`: waits for Firebase's token. */
    @Command
    fun pushState(invoke: Invoke) {
        val context = activity.applicationContext
        val result = JSObject()
        result.put("configured", Push.configured())
        result.put("enabled", Push.notificationsEnabled(context))
        if (!Push.configured()) return invoke.resolve(result)
        Push.token(context) { token, error ->
            token?.let { result.put("token", it) }
            error?.let { result.put("error", it) }
            invoke.resolve(result)
        }
    }

    /**
     * Match the status and navigation bar icons and the webview background
     * to the web UI's theme, not the system's, and remember the pick for the
     * next launch's background (see [load]).
     */
    @Command
    fun setAppTheme(invoke: Invoke) {
        val preference = try {
            invoke.parseArgs(ThemeArgs::class.java).preference
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "Invalid theme")
            return
        }
        themePrefs.edit().putString("preference", preference).apply()
        host.runOnUiThread {
            paint(isDark(preference))
            invoke.resolve()
        }
    }

    /**
     * Open the system installer for an update APK the shell downloaded into
     * the cache directory (and checked against the feed's SHA-256). Android
     * itself refuses it unless it is signed with the installed app's key.
     * Until the user allows installs from OpenAgentd, this opens that
     * setting and rejects, so the UI can ask them to try again.
     */
    @Command
    fun installApk(invoke: Invoke) {
        try {
            val args = invoke.parseArgs(ShareArgs::class.java)
            val file = File(args.path).canonicalFile
            val cacheDir = activity.cacheDir.canonicalFile
            if (!file.path.startsWith(cacheDir.path + File.separator) || !file.isFile || file.extension != "apk") {
                invoke.reject("Only a downloaded update in the app cache can be installed")
                return
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                !activity.packageManager.canRequestPackageInstalls()
            ) {
                val settings = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${activity.packageName}"),
                )
                activity.runOnUiThread { activity.startActivity(settings) }
                invoke.reject("Allow OpenAgentd to install apps, then tap Install again")
                return
            }
            val uri = FileProvider.getUriForFile(
                activity,
                "${activity.packageName}.openagentd.fileprovider",
                file,
            )
            val install = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            activity.runOnUiThread {
                try {
                    activity.startActivity(install)
                    invoke.resolve()
                } catch (ex: Exception) {
                    invoke.reject(ex.message ?: "Could not open the installer")
                }
            }
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "Could not install the update")
        }
    }
}
