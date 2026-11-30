package com.silverhand.android.banner

import android.animation.ValueAnimator
import android.content.res.Configuration
import android.database.ContentObserver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.util.Base64
import android.util.Log
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewTreeObserver
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.ViewCompositionStrategy
import androidx.compose.ui.unit.dp
import androidx.core.graphics.ColorUtils
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.doOnPreDraw
import com.silverhand.android.BuildConfig
import com.silverhand.android.R
import kotlinx.coroutines.*
import java.util.function.Consumer
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

/** Both edges use physical pixels relative to the WebView's screen origin. */
internal data class ForegroundBannerLayout(val bottomPx: Int, val viewportBottomPx: Int)

/** A single non-modal window scoped to the Activity and the current accepted notice. */
internal class ForegroundBannerRenderer(private val activity: ComponentActivity, private val webView: View) {
    private data class Placement(val bounds: Rect, val frame: BannerPlacement.Frame, val visibleBottom: Int)
    private enum class Palette(val tint: Int, val text: Int, val secondary: Int, val stroke: Int, val avatar: Int) {
        LIGHT(0xfff7f9fc.toInt(), 0xff20242a.toInt(), 0xff343d4a.toInt(), 0xffb7c1ce.toInt(), 0xffe5e7eb.toInt()),
        DARK(0xff1b212b.toInt(), 0xfff4f6fa.toInt(), 0xffcfd6e0.toInt(), 0xff596372.toInt(), 0xff333b47.toInt());
    }

    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val manager get() = activity.getSystemService(WindowManager::class.java)
    private val host get() = activity.window.decorView
    private var current: Presentation? = null

    fun configurationChanged() {
        current?.refreshConfiguration()
    }

    fun show(
        notice: ForegroundBannerContent,
        opened: () -> Unit,
        dismissed: () -> Unit,
        layoutChanged: (ForegroundBannerLayout?) -> Unit,
    ) {
        check(current == null)
        val card = Presentation(notice, opened, dismissed, layoutChanged)
        current = card
        try {
            card.show()
        } catch (error: Exception) {
            hide()
            throw error
        }
    }

    fun hide() {
        val card = current ?: return
        card.dialog.dismiss()
        check(!card.dialog.isShowing) { "Banner window remains visible" }
        current = null
        card.dispose()
        card.layoutChanged(null)
    }

    fun dispose() {
        try { hide() } finally { scope.cancel() }
    }

    fun startKeyboardFocus(event: KeyEvent): Boolean {
        if (event.keyCode != KeyEvent.KEYCODE_TAB) return false
        val card = current
        val imeVisible = ViewCompat.getRootWindowInsets(host)?.isVisible(WindowInsetsCompat.Type.ime()) == true
        val handled = card != null && event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0 &&
            !event.isCtrlPressed && !event.isAltPressed && !imeVisible && card.takeKeyboardFocus(event.isShiftPressed)
        if (BuildConfig.DEBUG)
            Log.d("SilverhandBannerKeyboard", "Renderer key=${event.keyCode} action=${event.action} card=${card != null} ime=$imeVisible handled=$handled")
        return handled
    }

    fun updateAvatar(encoded: String?) {
        val card = current ?: return
        card.avatarJob?.cancel()
        if (encoded.isNullOrEmpty() || encoded.length > (AvatarDecodePolicy.MAX_BYTES + 2) / 3 * 4) {
            card.loading.value = false
            return
        }
        val target = (activity.resources.displayMetrics.density * 36).roundToInt().coerceIn(1, 144)
        card.avatarJob = scope.launch {
            val bitmap = withContext(Dispatchers.Default) {
                runCatching {
                    val bytes = Base64.decode(encoded, Base64.NO_WRAP)
                    require(bytes.size <= AvatarDecodePolicy.MAX_BYTES)
                    val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
                    require(opts.outMimeType in setOf("image/png", "image/jpeg", "image/webp", "image/gif"))
                    opts.inSampleSize = AvatarDecodePolicy.sample(opts.outWidth, opts.outHeight, target)
                    opts.inJustDecodeBounds = false
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
                }.getOrNull()
            }
            if (current === card) {
                card.avatar.value = bitmap
                card.loading.value = false
            }
        }
    }

    private fun reducedMotion(): Boolean {
        val resolver = activity.contentResolver
        val key = Settings.Global.ANIMATOR_DURATION_SCALE
        // Window creation may race the process-local settings cache and animator
        // callback after a system toggle. Sample the stored value before its first layout.
        val storedScale = runCatching {
            resolver.query(Settings.Global.getUriFor(key), arrayOf("value"), null, null, null)?.use {
                if (it.moveToFirst()) it.getString(0).toFloatOrNull() else null
            }
        }.getOrNull()
        return (storedScale ?: Settings.Global.getFloat(resolver, key, 1f)) == 0f ||
            !ValueAnimator.areAnimatorsEnabled()
    }

    private inner class Presentation(
        private val notice: ForegroundBannerContent,
        private val opened: () -> Unit,
        private val dismissed: () -> Unit,
        val layoutChanged: (ForegroundBannerLayout?) -> Unit,
    ) {
        private val density get() = activity.resources.displayMetrics.density
        private val shadow = BannerShadow(host, density)
        private val palette = mutableStateOf(Palette.LIGHT)
        private val maxHeight = mutableStateOf(1.dp)
        private val openFocus = FocusRequester()
        private val closeFocus = FocusRequester()
        private val background = GradientDrawable()
        private var lifetime: BannerLifetime? = null
        private var keyboardOwned = false
        private var keyboardHadFocus = false
        private var yieldNextPageTab = false
        private val keyboardHandoffTimeout = Runnable {
            if (current === this && !keyboardHadFocus) clearKeyboardFocus()
        }
        private var motion: BannerMotion? = null
        private var blurEnabled = Build.VERSION.SDK_INT >= 31 && manager.isCrossWindowBlurEnabled
        private var reduced = reducedMotion()
        private var offset = if (reduced) 0f else -activity.resources.displayMetrics.heightPixels.toFloat()
        private var travel = abs(offset).coerceAtLeast(1f)
        private var ending = false
        private val expiration = Runnable { if (current === this && !ending) finish(false) }
        private val blurListener = Consumer<Boolean> {
            if (current === this) { blurEnabled = it; updateMaterial() }
        }
        private val scaleListener = if (Build.VERSION.SDK_INT >= 33) {
            ValueAnimator.DurationScaleChangeListener { main.post { refreshScale() } }
        } else null
        private val scaleObserver = object : ContentObserver(main) {
            override fun onChange(selfChange: Boolean) { refreshScale() }
        }
        private var observingScale = false
        private var observingPlatformScale = false
        private var observingBlur = false
        private var lastLayout: ForegroundBannerLayout? = null
        private val webLocation = IntArray(2)
        private val cardLayoutListener = View.OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
            if (current === this) position()
        }
        private val layoutListener = ViewTreeObserver.OnGlobalLayoutListener { if (current === this) position() }
        private val hostObserver = host.viewTreeObserver

        var avatarJob: Job? = null
        val avatar = mutableStateOf<Bitmap?>(null)
        val loading = mutableStateOf(notice.avatarPending)

        val dialog = BannerDialog(activity, R.style.ForegroundBannerWindow,
            canStart = {
                val phase = motion?.phase()
                !ending && phase != null && phase != "exit" && phase != "hidden" &&
                    it.x >= 0 && it.y >= 0 && it.x < content.width && it.y < content.height
            },
            currentOffset = { motion?.offset() ?: 0f },
            touchPaused = { pause(BannerLifetime.Pause.TOUCH, it) },
            hoverPaused = { pause(BannerLifetime.Pause.POINTER_HOVER, it) },
            drag = { motion?.dragTo(it) },
            release = { canceled, velocity -> motion?.release(canceled, velocity) { finish(false) } },
        )
        private val window = requireNotNull(dialog.window)
        private val content: ComposeView = ComposeView(dialog.context).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
            setViewCompositionStrategy(ViewCompositionStrategy.DisposeOnDetachedFromWindow)
            setContent {
                val color = palette.value
                val scheme = if (color == Palette.DARK) darkColorScheme() else lightColorScheme()
                MaterialTheme(colorScheme = scheme.copy(
                    surface = Color(color.tint), onSurface = Color(color.text), onSurfaceVariant = Color(color.secondary),
                    outline = Color(color.stroke), surfaceVariant = Color(color.avatar),
                )) {
                    Column(Modifier.fillMaxWidth().heightIn(max = maxHeight.value).verticalScroll(rememberScrollState())) {
                        ForegroundBannerCard(notice, avatar.value, loading.value, openFocus, closeFocus,
                            focused = { node ->
                                if (BuildConfig.DEBUG) Log.d("SilverhandBannerKeyboard", "Compose focused=$node")
                            },
                            opened = { dismissAnimated(true) }, closed = { dismissAnimated(false) })
                    }
                }
            }
        }
        private val frame = object : FrameLayout(dialog.context) {
            override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
                super.onWindowFocusChanged(hasWindowFocus)
                if (current !== this@Presentation || !keyboardOwned) return
                if (BuildConfig.DEBUG) Log.d("SilverhandBannerKeyboard", "Window focused=$hasWindowFocus")
                if (hasWindowFocus) {
                    keyboardHadFocus = true
                    main.removeCallbacks(keyboardHandoffTimeout)
                    requestKeyboardFocus(keyboardOnClose)
                } else if (keyboardHadFocus) {
                    clearKeyboardFocus()
                }
            }

            override fun requestSendAccessibilityEvent(child: View, event: AccessibilityEvent): Boolean {
                when (event.eventType) {
                    AccessibilityEvent.TYPE_VIEW_ACCESSIBILITY_FOCUSED -> pause(BannerLifetime.Pause.ACCESSIBILITY_FOCUS, true)
                    AccessibilityEvent.TYPE_VIEW_ACCESSIBILITY_FOCUS_CLEARED -> pause(BannerLifetime.Pause.ACCESSIBILITY_FOCUS, false)
                }
                return super.requestSendAccessibilityEvent(child, event)
            }
        }

        fun show() {
            dialog.setOwnerActivity(activity)
            dialog.setCancelable(false)
            dialog.setCanceledOnTouchOutside(false)
            dialog.setOnKeyListener { _, key, event ->
                if (event.action != KeyEvent.ACTION_DOWN || !keyboardOwned) false
                else when (key) {
                    KeyEvent.KEYCODE_TAB -> {
                        if (keyboardOnClose != event.isShiftPressed) clearKeyboardFocus(returnTabToPage = true)
                        else requestKeyboardFocus(!keyboardOnClose)
                        true
                    }
                    KeyEvent.KEYCODE_ESCAPE, KeyEvent.KEYCODE_BACK -> { clearKeyboardFocus(); true }
                    KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_SPACE, KeyEvent.KEYCODE_DPAD_CENTER -> {
                        dismissAnimated(!keyboardOnClose)
                        true
                    }
                    else -> false
                }
            }
            window.setTitle("Silverhand notification banner")
            window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND or WindowManager.LayoutParams.FLAG_BLUR_BEHIND)
            window.addFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS)
            window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_UNCHANGED or WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING)
            WindowCompat.setDecorFitsSystemWindows(window, false)
            if (Build.VERSION.SDK_INT >= 30) window.attributes = window.attributes.apply { setFitInsetsTypes(0) }
            frame.addView(content, FrameLayout.LayoutParams(-1, -2))
            dialog.setContentView(frame)
            if (Build.VERSION.SDK_INT >= 29) window.decorView.isForceDarkAllowed = false
            window.decorView.setPadding(0, 0, 0, 0)
            window.decorView.clipToOutline = true
            // Set geometry, material and opacity from the same decision before attaching.
            refreshScale()
            check(position()) { "No visible space for banner" }
            dialog.show()
            window.decorView.setPadding(0, 0, 0, 0)
            window.decorView.addOnLayoutChangeListener(cardLayoutListener)
            hostObserver.addOnGlobalLayoutListener(layoutListener)
            if (Build.VERSION.SDK_INT >= 31) {
                manager.addCrossWindowBlurEnabledListener(activity.mainExecutor, blurListener)
                observingBlur = true
            }
            activity.contentResolver.registerContentObserver(
                Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE), false, scaleObserver)
            observingScale = true
            if (Build.VERSION.SDK_INT >= 33 && scaleListener != null)
                observingPlatformScale = ValueAnimator.registerDurationScaleChangeListener(scaleListener)
            window.decorView.doOnPreDraw { view ->
                if (current !== this || ending) return@doOnPreDraw
                travel = (view.height + layout().frame.top + 24 * density).coerceAtLeast(1f)
                refreshScale()
                motion = BannerMotion(WindowSpringDriver(), { px, _ ->
                    if (current === this) { offset = px; position(publishLayout = false) }
                }, density, travel, max(24 * density, view.height * .25f), reduced)
                lifetime = BannerLifetime(SystemClock.uptimeMillis())
                scheduleTimeout()
                motion?.enter()
            }
        }

        private var keyboardOnClose = false

        fun takeKeyboardFocus(shift: Boolean): Boolean {
            if (yieldNextPageTab) {
                yieldNextPageTab = false
                return false
            }
            if (ending || !dialog.isShowing || keyboardOwned) return false
            keyboardOwned = true
            pause(BannerLifetime.Pause.KEYBOARD_FOCUS, true)
            keyboardOnClose = shift
            keyboardHadFocus = false
            window.attributes = window.attributes.apply {
                flags = (flags or WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM) and
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE.inv()
            }
            main.postDelayed(keyboardHandoffTimeout, 1000)
            return true
        }

        private fun requestKeyboardFocus(close: Boolean) {
            keyboardOnClose = close
            content.post {
                if (current !== this || !keyboardOwned || !keyboardHadFocus || keyboardOnClose != close) return@post
                val accepted = (if (close) closeFocus else openFocus).requestFocus()
                if (BuildConfig.DEBUG) Log.d("SilverhandBannerKeyboard", "Compose requestedClose=$close accepted=$accepted")
                if (!accepted) clearKeyboardFocus(returnTabToPage = true)
            }
        }

        private fun clearKeyboardFocus(returnTabToPage: Boolean = false) {
            if (!keyboardOwned) return
            keyboardOwned = false
            // Preserve WebView's Tab order after leaving the last native focus target.
            yieldNextPageTab = returnTabToPage
            keyboardHadFocus = false
            main.removeCallbacks(keyboardHandoffTimeout)
            window.attributes = window.attributes.apply {
                flags = (flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE) and
                    WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM.inv()
            }
            pause(BannerLifetime.Pause.KEYBOARD_FOCUS, false)
        }

        private fun pause(owner: BannerLifetime.Pause, enabled: Boolean) {
            if (current !== this || ending) return
            lifetime?.setPaused(owner, enabled, SystemClock.uptimeMillis())
            scheduleTimeout()
        }

        private fun scheduleTimeout() {
            main.removeCallbacks(expiration)
            val budget = lifetime ?: return
            if (budget.running()) main.postDelayed(expiration, budget.remainingAt(SystemClock.uptimeMillis()))
        }

        private fun dismissAnimated(open: Boolean) {
            if (current !== this || ending) return
            ending = true
            main.removeCallbacks(expiration)
            motion?.close { finish(open) } ?: finish(open)
        }

        private fun finish(open: Boolean) {
            if (current !== this) return
            hide()
            if (open) opened() else dismissed()
        }

        private fun refreshScale() {
            if (current !== this) return
            reduced = reducedMotion()
            updateMaterial()
            if (reduced && motion == null) {
                offset = 0f
                position()
            }
            motion?.setReduced(reduced)
        }

        fun refreshConfiguration() {
            lastLayout = null
            updateMaterial()
            position()
        }

        fun updateMaterial() {
            val isDark = (activity.applicationContext.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
                Configuration.UI_MODE_NIGHT_YES
            val colors = if (isDark) Palette.DARK else Palette.LIGHT
            val blurred = blurEnabled && !reduced
            palette.value = colors
            background.cornerRadius = 16 * density
            background.setColor(ColorUtils.setAlphaComponent(colors.tint, if (blurred) 191 else 255))
            background.setStroke(1, colors.stroke)
            window.setBackgroundDrawable(background)
            if (Build.VERSION.SDK_INT >= 31) window.setBackgroundBlurRadius(if (blurred) 32 else 0)
        }

        private fun layout(): Placement {
            val insets = ViewCompat.getRootWindowInsets(host)
            val safe = insets?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets?.getInsets(WindowInsetsCompat.Type.ime())?.bottom ?: 0
            val bounds = if (Build.VERSION.SDK_INT >= 30) manager.currentWindowMetrics.bounds
                else Rect(0, 0, host.width, host.height)
            val bottomInset = max(ime, safe?.bottom ?: 0)
            val frame = BannerPlacement.fit(bounds.width(), bounds.height(), safe?.left ?: 0, safe?.top ?: 0,
                safe?.right ?: 0, bottomInset, density)
            return Placement(bounds, frame, bounds.bottom - bottomInset)
        }

        fun position(publishLayout: Boolean = true): Boolean {
            val (bounds, frame, visibleBottom) = layout()
            if (frame.width <= 0 || frame.maxHeight <= 0) return false
            maxHeight.value = (frame.maxHeight / density).dp
            val x = frame.centerOffset
            val y = frame.top + offset.roundToInt()
            val phase = motion?.phase() ?: "entry"
            val opacity = if (phase == "entry" || phase == "exit") (1 - abs(offset) / travel).coerceIn(0f, 1f) else 1f
            val settings = window.attributes
            val gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            if (settings.gravity != gravity || settings.x != x || settings.y != y || settings.alpha != opacity ||
                settings.width != frame.width || settings.height != WindowManager.LayoutParams.WRAP_CONTENT) {
                window.attributes = settings.apply {
                    this.gravity = gravity
                    this.x = x
                    this.y = y
                    alpha = opacity
                    width = frame.width
                    height = WindowManager.LayoutParams.WRAP_CONTENT
                }
            }
            shadow.move(bounds.left + (bounds.width() - frame.width) / 2 + x, bounds.top + y,
                frame.width, window.decorView.height)
            if (publishLayout) publishToastPlacement(bounds.top + frame.top, visibleBottom)
            return true
        }

        private fun publishToastPlacement(bannerTop: Int, visibleBottom: Int) {
            val decor = window.decorView
            if (current !== this || !decor.isAttachedToWindow || decor.height <= 0 || !webView.isAttachedToWindow) return
            webView.getLocationOnScreen(webLocation)
            val webTop = webLocation[1]
            // Reserve the settled card position throughout its motion, including the exit.
            val next = ForegroundBannerLayout(
                bannerTop + decor.height - webTop,
                minOf(visibleBottom - webTop, webView.height),
            )
            if (next != lastLayout) {
                lastLayout = next
                layoutChanged(next)
            }
        }

        fun dispose() {
            main.removeCallbacks(expiration)
            main.removeCallbacks(keyboardHandoffTimeout)
            avatarJob?.cancel()
            dialog.releaseTouch()
            motion?.dispose()
            shadow.remove()
            content.disposeComposition()
            window.decorView.removeOnLayoutChangeListener(cardLayoutListener)
            if (hostObserver.isAlive) hostObserver.removeOnGlobalLayoutListener(layoutListener)
            if (Build.VERSION.SDK_INT >= 31 && observingBlur) manager.removeCrossWindowBlurEnabledListener(blurListener)
            if (observingScale) activity.contentResolver.unregisterContentObserver(scaleObserver)
            if (Build.VERSION.SDK_INT >= 33 && observingPlatformScale && scaleListener != null)
                ValueAnimator.unregisterDurationScaleChangeListener(scaleListener)
        }
    }
}
