package io.github.erezu1.epsilon

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlertDialog
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.URLUtil
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.max

/**
 * Epsilon in a full-screen WebView: the web app itself, with the back button going back in its history, links to
 * other sites opening in the browser, and the library's connection copied for the morning check (see [Library]).
 */
class MainActivity : ComponentActivity() {

    companion object {
        const val EXTRA_EXPLORE = "explore"
        const val EXTRA_PAPER = "paper"                   // an arXiv id: Explore at that paper, its abstract open
        private const val HOST = "erezu1.github.io"
        private const val BASE = "https://erezu1.github.io/epsilon/"
        private const val EXPLORE = BASE + "?v=new"          // the web app's own address for Explore (app.js wanted())
        private const val UI = "ui"

        /** The connection the web app keeps (app.js: localStorage "l2m-app"), read without throwing. */
        private const val READ_CONN =
            "(function(){try{return {ok:true,v:localStorage.getItem('l2m-app')}}catch(e){return {ok:false}}})()"

        /** Explore's tab in the web app's bar, clicked (as a tap would); false when the page has none. */
        private const val CLICK_EXPLORE =
            "(function(){var b=document.querySelector('[data-go=\"new\"]');if(!b)return false;b.click();return true})()"

        /** The height of env(safe-area-inset-top) in the page: more than 0 when this WebView passes the bars' insets on. */
        private const val PROBE_SAFE_AREA =
            "(function(){var d=document.createElement('div');d.style.cssText='position:fixed;left:0;top:0;width:1px;" +
                "visibility:hidden;pointer-events:none;height:env(safe-area-inset-top,0px)';" +
                "document.documentElement.appendChild(d);var h=d.getBoundingClientRect().height;d.remove();return h})()"

        /**
         * The page's ground color (prefs.js keeps meta theme-color at --ground), as "r,g,b", sent now and whenever it
         * changes (a theme or tone chosen in the app's settings, the system's light or dark).
         */
        private const val WATCH_COLORS = """(function(){
  if (window.__epsilonWatch) return; window.__epsilonWatch = 1;
  function rgb(c){ try { var x = document.createElement('canvas'); x.width = x.height = 1; var g = x.getContext('2d');
    g.fillStyle = '#000'; g.fillStyle = c; g.fillRect(0, 0, 1, 1); var d = g.getImageData(0, 0, 1, 1).data;
    return d[0] + ',' + d[1] + ',' + d[2]; } catch (e) { return ''; } }
  function ground(){ var ms = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < ms.length; i++) { var m = ms[i].getAttribute('media');
      if (!m || matchMedia(m).matches) return ms[i].getAttribute('content') || ''; }
    var c = getComputedStyle(document.documentElement).getPropertyValue('--ground').trim();
    return c || getComputedStyle(document.body).backgroundColor; }
  var t; function send(){ clearTimeout(t); t = setTimeout(function(){
    try { EpsilonAndroid.colors(rgb(ground())); } catch (e) {} }, 300); }
  new MutationObserver(send).observe(document.head, {subtree: true, attributes: true, attributeFilter: ['content', 'media']});
  new MutationObserver(send).observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme', 'data-tone']});
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', send);
  send();
})()"""
    }

    private lateinit var frame: FrameLayout
    private lateinit var web: WebView
    private var pageReady = false
    private var padBars = false                 // true: the bars get the page's color, the page sits between them
    private var probed = false
    private var lastInsets: WindowInsetsCompat? = null

    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            if (web.canGoBack()) web.goBack()
            else {
                isEnabled = false
                onBackPressedDispatcher.onBackPressed()
            }
        }
    }
    private val askNotify = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        // edge to edge when this WebView hands the bars' insets to the page's env(safe-area-inset-*), as Chrome
        // does (the page leaves room for them itself); otherwise the page between the bars, the bars in its color
        padBars = ui().getString(safeAreaKey(), null) == "no"
        frame = FrameLayout(this)
        frame.setBackgroundColor(ContextCompat.getColor(this, R.color.page_bg))
        setContentView(frame)
        web = buildWeb()
        ViewCompat.setOnApplyWindowInsetsListener(frame) { _, insets ->
            lastInsets = insets
            applyInsets()
            insets                                       // passed on: the WebView reads them for the page
        }
        onBackPressedDispatcher.addCallback(this, back)
        val restored = savedInstanceState != null && web.restoreState(savedInstanceState) != null
        if (!restored) web.loadUrl(paperUrl(intent) ?: if (intent?.getBooleanExtra(EXTRA_EXPLORE, false) == true) EXPLORE else BASE)
        else back.isEnabled = web.canGoBack()
        maybeAskNotifications()
        Updates.onLaunch(this)                           // (a new version from GitHub: asked once per version)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun buildWeb(): WebView {
        val w = WebView(this)
        w.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            @Suppress("DEPRECATION")
            databaseEnabled = true
            useWideViewPort = true
            loadWithOverviewMode = false
            builtInZoomControls = true                   // pinch to zoom, as in the browser
            displayZoomControls = false
            setSupportMultipleWindows(false)             // target=_blank links come to shouldOverrideUrlLoading
            javaScriptCanOpenWindowsAutomatically = false
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = true
        }
        CookieManager.getInstance().setAcceptCookie(true)
        w.webViewClient = Client()
        w.webChromeClient = WebChromeClient()
        w.addJavascriptInterface(Bridge(), "EpsilonAndroid")
        w.setDownloadListener { url, ua, disposition, mime, _ -> download(url, ua, disposition, mime) }
        w.overScrollMode = WebView.OVER_SCROLL_NEVER
        frame.addView(w, 0, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        return w
    }

    private fun ui() = getSharedPreferences(UI, Context.MODE_PRIVATE)

    /** The probe's answer belongs to one WebView version (an update may bring the insets). */
    private fun safeAreaKey() = "safeArea@" + (WebView.getCurrentWebViewPackage()?.versionName ?: "?")

    private fun applyInsets() {
        val i = lastInsets ?: return
        val bars = i.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        val ime = i.getInsets(WindowInsetsCompat.Type.ime())
        if (padBars) frame.setPadding(bars.left, bars.top, bars.right, max(bars.bottom, ime.bottom))
        else frame.setPadding(0, 0, 0, ime.bottom)         // (the keyboard: the page above it, as in Chrome)
    }

    /** Once per WebView version: does the page see the status bar's height? If not, the page goes between the bars. */
    private fun probeSafeArea(attempt: Int = 0) {
        if (padBars || probed || ui().contains(safeAreaKey())) return
        val top = lastInsets?.getInsets(WindowInsetsCompat.Type.statusBars())?.top ?: 0
        if (top <= 0) return
        web.evaluateJavascript(PROBE_SAFE_AREA) { r ->
            val h = r?.toFloatOrNull() ?: 0f
            when {
                h > 0.5f -> { probed = true; ui().edit { putString(safeAreaKey(), "yes") } }
                attempt == 0 -> web.postDelayed({ probeSafeArea(1) }, 1500)
                else -> {
                    probed = true
                    ui().edit { putString(safeAreaKey(), "no") }
                    padBars = true
                    applyInsets()
                }
            }
        }
    }

    /** The page's ground: behind the bars when the page sits between them, and the bars' icons dark or light on it. */
    private fun pageColour(rgb: String?) {
        val p = rgb?.split(',')?.mapNotNull { it.trim().toIntOrNull() } ?: return
        if (p.size != 3) return
        val c = Color.rgb(p[0], p[1], p[2])
        frame.setBackgroundColor(c)
        val light = (0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]) / 255.0 > 0.5
        WindowCompat.getInsetsController(window, frame).apply {
            isAppearanceLightStatusBars = light
            isAppearanceLightNavigationBars = light
        }
    }

    private inner class Bridge {
        @JavascriptInterface
        fun colors(rgb: String?) {
            runOnUiThread { pageColour(rgb) }
        }
    }

    /** The web app's library connection, kept for the morning check. */
    private fun syncLibrary() {
        if (!pageReady || !inApp(web.url?.let(Uri::parse))) return
        web.evaluateJavascript(READ_CONN) { r -> Thread { Library.syncFromPage(applicationContext, r) }.start() }
    }

    private fun inApp(u: Uri?): Boolean {
        if (u == null || u.scheme != "https" || u.host != HOST) return false
        val path = u.path ?: ""
        return path == "/epsilon" || path.startsWith("/epsilon/")
    }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            if (!request.isForMainFrame) return false
            val u = request.url
            if (inApp(u)) return false
            if (u.scheme in setOf("about", "blob", "data", "javascript")) return false
            openOutside(u)                                // arxiv.org, inspirehep.net, doi.org, github.com...
            return true
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            pageReady = false
        }

        override fun onPageFinished(view: WebView, url: String?) {
            pageReady = true
            syncLibrary()
            view.evaluateJavascript(WATCH_COLORS, null)
            view.postDelayed({ probeSafeArea() }, 600)
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
            back.isEnabled = view.canGoBack()
            syncLibrary()
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            // the page's process ended (memory): a new WebView at the same address, not a crash of the app
            val url = view.url
            frame.removeView(view)
            view.destroy()
            web = buildWeb()
            web.loadUrl(url ?: BASE)
            return true
        }
    }

    private fun openOutside(u: Uri) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (e: ActivityNotFoundException) {
            Toast.makeText(this, R.string.no_app_for_link, Toast.LENGTH_SHORT).show()
        }
    }

    /** Downloads go to the system's Downloads (Android 10 and later), or else to the browser. */
    private fun download(url: String, ua: String?, disposition: String?, mime: String?) {
        val u = Uri.parse(url)
        if ((u.scheme == "https" || u.scheme == "http") && Build.VERSION.SDK_INT >= 29) {
            try {
                val name = URLUtil.guessFileName(url, disposition, mime)
                val r = DownloadManager.Request(u)
                    .setMimeType(mime)
                    .setTitle(name)
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
                if (!ua.isNullOrEmpty()) r.addRequestHeader("User-Agent", ua)
                CookieManager.getInstance().getCookie(url)?.let { r.addRequestHeader("Cookie", it) }
                getSystemService(DownloadManager::class.java).enqueue(r)
                Toast.makeText(this, name, Toast.LENGTH_SHORT).show()
                return
            } catch (e: Exception) {
                // fall through to the browser
            }
        }
        openOutside(u)
    }

    private fun openExplore() {
        if (!pageReady) {
            web.loadUrl(EXPLORE)
            return
        }
        web.evaluateJavascript(CLICK_EXPLORE) { r -> if (r != "true") web.loadUrl(EXPLORE) }
    }

    /** The web app's address for the paper a notification named (Picks.exploreAt); null when it names none. */
    private fun paperUrl(i: Intent?): String? =
        i?.getStringExtra(EXTRA_PAPER)?.let { Picks.exploreAt(it) }?.let { BASE + it }

    /** Explore at the paper: the open page asked (app.js L2M_showNew, no reload), else its address loaded. */
    private fun openPaper(id: String, url: String) {
        if (!pageReady) {
            web.loadUrl(url)
            return
        }
        // (the id is checked by Picks.PAPER_ID: letters, digits, '.', '/', '-' and '_' only, safe in a JS string)
        web.evaluateJavascript("(function(){return !!(window.L2M_showNew && L2M_showNew('$id'))})()") { r ->
            if (r != "true") web.loadUrl(url)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val url = paperUrl(intent)
        val id = intent.getStringExtra(EXTRA_PAPER)
        if (url != null && id != null) openPaper(id, url)
        else if (intent.getBooleanExtra(EXTRA_EXPLORE, false)) openExplore()
    }

    private fun maybeAskNotifications() {
        if (Build.VERSION.SDK_INT < 33) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
        if (ui().getBoolean("askedNotify", false)) return
        ui().edit { putBoolean("askedNotify", true) }
        AlertDialog.Builder(this)
            .setTitle(R.string.notif_ask_title)
            .setMessage(R.string.notif_ask_text)
            .setPositiveButton(R.string.notif_ask_ok) { _, _ -> askNotify.launch(Manifest.permission.POST_NOTIFICATIONS) }
            .setNegativeButton(R.string.notif_ask_no, null)
            .show()
    }

    override fun onResume() {
        super.onResume()
        web.onResume()
    }

    override fun onPause() {
        syncLibrary()                                    // (connected in Settings just now, then left: kept)
        web.onPause()
        super.onPause()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onDestroy() {
        frame.removeView(web)
        web.destroy()
        super.onDestroy()
    }
}
