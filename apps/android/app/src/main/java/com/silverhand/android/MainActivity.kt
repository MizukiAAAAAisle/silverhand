package com.silverhand.android

import android.content.res.Configuration
import android.os.Bundle
import android.view.KeyEvent
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import android.util.Log
import androidx.activity.BackEventCompat
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.silverhand.android.banner.NoticePlacementCoordinator
import com.getcapacitor.BridgeActivity
import com.getcapacitor.WebViewListener

class MainActivity : BridgeActivity() {
    internal val noticePlacement by lazy(LazyThreadSafetyMode.NONE) { NoticePlacementCoordinator(this) }
    private var backPending = false
    private val clientPlugin get() = bridge?.getPlugin("SilverhandClient")?.instance as? SilverhandClientPlugin

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        clientPlugin?.updateForegroundNoticeConfiguration()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        val plugin = clientPlugin
        val handled = plugin?.giveForegroundNoticeKeyboardFocus(event) == true
        if (BuildConfig.DEBUG && event.keyCode == KeyEvent.KEYCODE_TAB)
            Log.d("SilverhandBannerKeyboard", "Activity key=${event.keyCode} action=${event.action} plugin=${plugin != null} handled=$handled")
        return handled || super.dispatchKeyEvent(event)
    }
    override fun onCreate(state: Bundle?) {
        registerPlugin(SilverhandClientPlugin::class.java)
        // The builder installs its own listener list after eagerly loading plugins.
        bridgeBuilder.addWebViewListener(object : WebViewListener() {
            override fun onPageStarted(webView: WebView) { clientPlugin?.resetForegroundNotices() }

            override fun onRenderProcessGone(webView: WebView, detail: RenderProcessGoneDetail): Boolean {
                clientPlugin?.resetForegroundNotices()
                return false
            }
        })
        super.onCreate(state)
        // Capacitor SystemBars owns insets. Do not add a second WebView padding handler.
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            private fun trace(event: String) {
                if (BuildConfig.ACCEPTANCE) Log.i("SilverhandBack", "$event activity=${System.identityHashCode(this@MainActivity)}")
            }
            override fun handleOnBackStarted(backEvent: BackEventCompat) { trace("gesture-start") }
            override fun handleOnBackCancelled() { trace("gesture-cancel") }
            override fun handleOnBackPressed() {
                trace("commit")
                // Usually the IME consumes Back before the Activity. Keep that
                // ordering when a keyboard routes the committed request here.
                val decor = window.decorView
                if (ViewCompat.getRootWindowInsets(decor)?.isVisible(WindowInsetsCompat.Type.ime()) == true) {
                    WindowCompat.getInsetsController(window, decor).hide(WindowInsetsCompat.Type.ime())
                    return
                }
                if (backPending || isFinishing || isDestroyed) return
                val view = bridge?.webView
                if (view == null) { moveTaskToBack(true); return }
                backPending = true
                view.evaluateJavascript(
                    "window.dispatchEvent(new Event('silverhand:system-back', {cancelable:true}))"
                ) { unconsumed ->
                    backPending = false
                    // A reply to a destroyed Activity cannot navigate its replacement.
                    if (!isFinishing && !isDestroyed && unconsumed != "false") {
                        trace("root-background")
                        moveTaskToBack(true)
                    }
                }
            }
        })
    }
}
