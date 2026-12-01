package com.silverhand.android.banner

import android.animation.ValueAnimator
import android.database.ContentObserver
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.ViewTreeObserver
import android.view.WindowManager.LayoutParams.*
import android.view.accessibility.AccessibilityEvent
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.graphics.ColorUtils
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.doOnPreDraw
import com.silverhand.android.R
import java.util.function.Consumer
import kotlin.math.roundToInt

internal data class ForegroundToastContent(
    val title: String,
    val description: String?,
    val tone: String,
    val glyph: String?,
    val action: String?,
    val sticky: Boolean,
)

internal class ForegroundToastRenderer(
    private val activity: ComponentActivity,
    private val placement: NoticePlacementCoordinator,
    private val usesDarkMaterial: () -> Boolean,
) {
    private val main = Handler(Looper.getMainLooper())
    private val host: View get() = activity.window.decorView
    private val manager get() = activity.getSystemService(android.view.WindowManager::class.java)
    private val density get() = activity.resources.displayMetrics.density
    private var current: Presentation? = null
    private var yieldTab = false

    fun show(ticket: ToastOwnership.Ticket, notice: ForegroundToastContent, activate: () -> Unit, closed: () -> Unit) {
        if (current?.ticket?.id() == ticket.id()) {
            current?.replace(ticket, notice, activate, closed)
            return
        }
        hide()
        val card = Presentation(ticket, notice, activate, closed)
        current = card
        placement.toastNeedsPlacement = card::position
        try {
            card.show()
        } catch (error: Exception) {
            hide()
            throw error
        }
    }

    fun configurationChanged() { current?.apply { updateMaterial(); position() } }

    fun appearanceChanged() { current?.updateMaterial() }

    fun hide(): Long {
        val card = current ?: return 0
        val remaining = card.freeze()
        card.dialog.dismiss()
        check(!card.dialog.isShowing && !card.isAttached()) { "Toast window removal not confirmed" }
        current = null
        placement.toastNeedsPlacement = null
        card.dispose()
        return remaining
    }

    fun startKeyboardFocus(event: KeyEvent): Boolean {
        if (event.keyCode != KeyEvent.KEYCODE_TAB || event.action != KeyEvent.ACTION_DOWN ||
            event.repeatCount != 0 || event.isCtrlPressed || event.isAltPressed) return false
        if (yieldTab) {
            yieldTab = false
            return false
        }
        if (ViewCompat.getRootWindowInsets(host)?.isVisible(WindowInsetsCompat.Type.ime()) == true) return false
        return current?.takeKeyboardFocus(event.isShiftPressed) == true
    }

    fun isReturningKeyboardToPage() = yieldTab

    private inner class Presentation(
        var ticket: ToastOwnership.Ticket,
        notice: ForegroundToastContent,
        private var activate: () -> Unit,
        private var closed: () -> Unit,
    ) {
        private val content = mutableStateOf(notice)
        private val dark = mutableStateOf(false)
        private val background = GradientDrawable()
        private val transparent = android.graphics.drawable.ColorDrawable(Color.TRANSPARENT)
        private var shadow = BannerShadow(host, density, 22f)
        private var shadowDensity = density
        private val actionFocus = FocusRequester()
        private val closeFocus = FocusRequester()
        private var visible = false
        private var drawn = false
        private var awaitingLayout = true
        private var removed = false
        private var motion: BannerMotion? = null
        private var displayedOffset = 0
        private var focusOnClose = false
        private var keyboard = false
        private var hadFocus = false
        private val budget = ToastLifetime(notice.tone == "error", notice.sticky, now())
        private var frozen: Long? = null
        private var blur = Build.VERSION.SDK_INT >= 31 && manager.isCrossWindowBlurEnabled
        private val hostObserver = host.viewTreeObserver
        private val hostLayout = ViewTreeObserver.OnGlobalLayoutListener { position() }
        private val timeout = Runnable { finish() }
        private val focusTimeout = Runnable { if (!hadFocus) clearKeyboardFocus() }
        private val blurListener = Consumer<Boolean> { blur = it; updateMaterial() }
        private val scaleObserver = object : ContentObserver(main) {
            override fun onChange(selfChange: Boolean) {
                motion?.setReduced(!ValueAnimator.areAnimatorsEnabled())
                updateMaterial()
            }
        }
        private var observingBlur = false
        private var observingScale = false
        private var touchTicket: ToastOwnership.Ticket? = null

        val dialog: BannerDialog = BannerDialog(activity, R.style.ForegroundBannerWindow,
            canStart = { drawn && !removed && motion?.phase() != "exit" },
            currentOffset = { displayedOffset.toFloat() },
            touchPaused = { held ->
                if (held) touchTicket = ticket
                pause(BannerLifetime.Pause.TOUCH, held)
            },
            hoverPaused = { pause(BannerLifetime.Pause.POINTER_HOVER, it) },
            drag = { shift -> if (touchTicket == ticket) motion?.dragTo(shift) },
            release = { canceled, travelY, velocity ->
                if (touchTicket == ticket) motion?.release(canceled, travelY, velocity, ::finish)
            },
            canActivateTouch = { touchTicket == ticket },
        )
        private val window = requireNotNull(dialog.window)
        private val frame: FrameLayout = object : FrameLayout(dialog.context) {
            override fun onWindowFocusChanged(hasFocus: Boolean) {
                super.onWindowFocusChanged(hasFocus)
                if (!keyboard) return
                if (hasFocus) {
                    hadFocus = true
                    main.removeCallbacks(focusTimeout)
                    requestButton()
                } else if (hadFocus) clearKeyboardFocus()
            }

            override fun requestSendAccessibilityEvent(child: View, event: AccessibilityEvent): Boolean {
                if (!visible) return false
                when (event.eventType) {
                    AccessibilityEvent.TYPE_VIEW_ACCESSIBILITY_FOCUSED ->
                        pause(BannerLifetime.Pause.ACCESSIBILITY_FOCUS, true)
                    AccessibilityEvent.TYPE_VIEW_ACCESSIBILITY_FOCUS_CLEARED ->
                        pause(BannerLifetime.Pause.ACCESSIBILITY_FOCUS, false)
                }
                return super.requestSendAccessibilityEvent(child, event)
            }
        }.apply {
            visibility = View.INVISIBLE
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        }
        private val compose = ComposeView(dialog.context).apply {
            setContent {
                val theme = if (dark.value) darkColorScheme() else lightColorScheme()
                MaterialTheme(colorScheme = theme) {
                    ToastCard(content.value, actionFocus, closeFocus, { if (drawn) activate() }, ::finish)
                }
            }
        }

        fun show() {
            dialog.setOwnerActivity(activity)
            dialog.setCancelable(false)
            dialog.setCanceledOnTouchOutside(false)
            dialog.setOnKeyListener { _, key, event ->
                if (!keyboard || event.action != KeyEvent.ACTION_DOWN) false
                else when (key) {
                    KeyEvent.KEYCODE_ESCAPE -> { finish(); true }
                    KeyEvent.KEYCODE_TAB -> {
                        if (content.value.action == null || focusOnClose != event.isShiftPressed)
                            clearKeyboardFocus(returnTab = true)
                        else {
                            focusOnClose = !focusOnClose
                            requestButton()
                        }
                        true
                    }
                    else -> false
                }
            }
            window.attributes = window.attributes.apply { setTitle("Silverhand toast") }
            window.clearFlags(FLAG_DIM_BEHIND or FLAG_BLUR_BEHIND)
            window.addFlags(FLAG_NOT_FOCUSABLE or FLAG_NOT_TOUCH_MODAL or FLAG_NOT_TOUCHABLE or
                FLAG_LAYOUT_IN_SCREEN or FLAG_LAYOUT_NO_LIMITS)
            window.setSoftInputMode(SOFT_INPUT_STATE_UNCHANGED or SOFT_INPUT_ADJUST_NOTHING)
            WindowCompat.setDecorFitsSystemWindows(window, false)
            if (Build.VERSION.SDK_INT >= 30) window.attributes = window.attributes.apply { setFitInsetsTypes(0) }
            frame.addView(compose, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
            dialog.setContentView(frame)
            if (Build.VERSION.SDK_INT >= 29) window.decorView.isForceDarkAllowed = false
            window.decorView.setPadding(0, 0, 0, 0)
            window.decorView.clipToOutline = true
            position()
            dialog.show()
            window.decorView.setPadding(0, 0, 0, 0)
            frame.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
                awaitingLayout = false
                position()
            }
            hostObserver.addOnGlobalLayoutListener(hostLayout)
            if (Build.VERSION.SDK_INT >= 31) {
                manager.addCrossWindowBlurEnabledListener(activity.mainExecutor, blurListener)
                observingBlur = true
            }
            activity.contentResolver.registerContentObserver(
                Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE), false, scaleObserver)
            observingScale = true
        }

        fun replace(next: ToastOwnership.Ticket, notice: ForegroundToastContent, action: () -> Unit, close: () -> Unit) {
            if (keyboard && !focusOnClose && notice.action == null) clearKeyboardFocus()
            ticket = next
            activate = action
            closed = close
            motion?.appearAtRest()
            // Keep surviving Compose focus targets and all their pause owners through the update.
            // The layout listener checks the new measured size before the next draw.
            content.value = notice
            budget.renew(notice.tone == "error", notice.sticky, now())
            schedule()
        }

        fun position() {
            if (current !== this || removed) return
            val (bounds, result, visibleBottom, safeTop) = placement.calculate(frame.height)
            val width = result.toastWidth()
            val gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            val x = result.toastCenterOffset()
            val settledTop = result.toastTop()
            val offset = motion?.offset() ?: 0f
            val downRoom = (visibleBottom - bounds.top - settledTop - frame.height).coerceAtLeast(0)
            // Preserve the settled reservation. Limit the upward overlap to the
            // same edge overlap as a banner at the bottom of its drag envelope.
            val upLimit = maxOf(-(12 * density).roundToInt(), safeTop - settledTop)
            displayedOffset = offset.roundToInt().coerceIn(upLimit, downRoom)
            val top = settledTop + displayedOffset
            val opacity = if (ValueAnimator.areAnimatorsEnabled())
                (1 + offset / (48 * density)).coerceIn(.5f, 1f) else 1f
            val attributes = window.attributes
            val measuredForWidth = !awaitingLayout && frame.width == width
            if (attributes.width != width.coerceAtLeast(1) || attributes.y != top ||
                attributes.x != x || attributes.gravity != gravity || attributes.height != WRAP_CONTENT ||
                attributes.alpha != opacity) {
                window.attributes = attributes.apply {
                    this.gravity = gravity
                    this.x = x
                    this.y = top
                    this.width = width.coerceAtLeast(1)
                    height = WRAP_CONTENT
                    alpha = opacity
                }
            }
            setVisible(measuredForWidth && result.toastFits() && frame.isAttachedToWindow)
            if (visible) {
                if (shadowDensity != density) {
                    shadow.remove()
                    shadowDensity = density
                    shadow = BannerShadow(host, density, 22f)
                }
                shadow.move(bounds.left + (bounds.width() - width) / 2 + x, bounds.top + top, width, frame.height)
            }
        }

        private fun setVisible(show: Boolean) {
            if (show == visible) return
            if (!show && motion?.phase() == "exit") {
                finish()
                return
            }
            visible = show
            if (show) {
                updateMaterial()
                frame.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
                frame.visibility = View.VISIBLE
                window.clearFlags(FLAG_NOT_TOUCHABLE)
                frame.doOnPreDraw {
                    if (current === this && visible && !removed) {
                        drawn = true
                        motion = BannerMotion(WindowSpringDriver(), { _, _ -> position() },
                            density, (frame.height + 24 * density).coerceAtLeast(1f),
                            24 * density, !ValueAnimator.areAnimatorsEnabled())
                        motion?.appearAtRest()
                        budget.setVisible(true, now())
                        schedule()
                    }
                }
            } else {
                drawn = false
                motion?.dispose()
                motion = null
                displayedOffset = 0
                budget.setVisible(false, now())
                frame.visibility = View.INVISIBLE
                frame.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
                window.addFlags(FLAG_NOT_TOUCHABLE)
                updateMaterial()
                shadow.remove()
                dialog.releaseTouch()
                clearKeyboardFocus()
                pause(BannerLifetime.Pause.ACCESSIBILITY_FOCUS, false)
                pause(BannerLifetime.Pause.POINTER_HOVER, false)
                schedule()
            }
        }

        fun updateMaterial() {
            if (removed) return
            dark.value = usesDarkMaterial()
            val blurred = visible && blur && ValueAnimator.areAnimatorsEnabled()
            val tint = if (dark.value) 0xff1b212b.toInt() else 0xfff7f9fc.toInt()
            val stroke = if (dark.value) 0xff596372.toInt() else 0xffb7c1ce.toInt()
            background.cornerRadius = 22 * density
            background.setColor(ColorUtils.setAlphaComponent(tint, if (blurred) 191 else 255))
            background.setStroke(1, stroke)
            window.setBackgroundDrawable(if (visible) background else transparent)
            if (Build.VERSION.SDK_INT >= 31) window.setBackgroundBlurRadius(if (blurred) 32 else 0)
        }

        fun takeKeyboardFocus(shift: Boolean): Boolean {
            if (!drawn || keyboard || removed || motion?.phase() == "exit") return false
            keyboard = true
            hadFocus = false
            focusOnClose = shift || content.value.action == null
            pause(BannerLifetime.Pause.KEYBOARD_FOCUS, true)
            window.attributes = window.attributes.apply {
                flags = (flags or FLAG_ALT_FOCUSABLE_IM) and FLAG_NOT_FOCUSABLE.inv()
            }
            main.postDelayed(focusTimeout, 1000)
            return true
        }

        private fun requestButton() {
            compose.post {
                if (current !== this || !keyboard || !hadFocus || removed) return@post
                if (!(if (focusOnClose) closeFocus else actionFocus).requestFocus()) clearKeyboardFocus(returnTab = true)
            }
        }

        private fun clearKeyboardFocus(returnTab: Boolean = false) {
            if (!keyboard) return
            keyboard = false
            hadFocus = false
            yieldTab = returnTab
            main.removeCallbacks(focusTimeout)
            window.attributes = window.attributes.apply {
                flags = (flags or FLAG_NOT_FOCUSABLE) and FLAG_ALT_FOCUSABLE_IM.inv()
            }
            pause(BannerLifetime.Pause.KEYBOARD_FOCUS, false)
        }

        private fun now() = SystemClock.uptimeMillis()

        private fun pause(owner: BannerLifetime.Pause, enabled: Boolean) {
            if (current !== this || removed) return
            budget.setPaused(owner, enabled, now())
            schedule()
        }

        private fun schedule() {
            main.removeCallbacks(timeout)
            if (!removed && budget.running()) main.postDelayed(timeout, budget.remainingAt(now()))
        }

        private fun finish() {
            if (current !== this || removed) return
            hide()
            closed()
        }

        fun isAttached() = frame.isAttachedToWindow

        fun freeze(): Long {
            frozen?.let { return it }
            budget.setVisible(false, now())
            removed = true
            main.removeCallbacks(timeout)
            return budget.remainingAt(now()).also { frozen = it }
        }

        fun dispose() {
            main.removeCallbacks(focusTimeout)
            motion?.dispose()
            dialog.releaseTouch()
            shadow.remove()
            compose.disposeComposition()
            if (hostObserver.isAlive) hostObserver.removeOnGlobalLayoutListener(hostLayout)
            if (Build.VERSION.SDK_INT >= 31 && observingBlur)
                manager.removeCrossWindowBlurEnabledListener(blurListener)
            if (observingScale) activity.contentResolver.unregisterContentObserver(scaleObserver)
        }
    }
}

@Composable
private fun ToastCard(
    notice: ForegroundToastContent,
    actionFocus: FocusRequester,
    closeFocus: FocusRequester,
    act: () -> Unit,
    close: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val glyph = if (notice.glyph == "offline") "↯" else when (notice.tone) {
        "success" -> "✓"
        "error" -> "!"
        "warning" -> "⚠"
        else -> ""
    }
    val glyphColor = if (notice.tone == "error") colors.error else colors.onSurface
    BoxWithConstraints(Modifier.fillMaxWidth().heightIn(min = 44.dp).padding(horizontal = 12.dp)) {
        // Keep both controls reachable when a split window or enlarged text needs more rows.
        val stacked = maxWidth < 330.dp || LocalDensity.current.fontScale > 1.15f
        if (stacked) {
            Column {
                Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (glyph.isNotEmpty()) Text(glyph, Modifier.clearAndSetSemantics {}, color = glyphColor)
                    ToastText(notice)
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    ToastButtons(notice.action, actionFocus, closeFocus, act, close, constrainAction = true)
                }
            }
        } else {
            Row(verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (glyph.isNotEmpty()) Text(glyph, Modifier.clearAndSetSemantics {}, color = glyphColor)
                Column(Modifier.weight(1f).padding(vertical = 6.dp)) { ToastText(notice) }
                ToastButtons(notice.action, actionFocus, closeFocus, act, close)
            }
        }
    }
}

@Composable
private fun ToastText(notice: ForegroundToastContent) {
    Column(Modifier.semantics(mergeDescendants = true) { if (!notice.sticky) liveRegion = LiveRegionMode.Polite }) {
        Text(notice.title, color = MaterialTheme.colorScheme.onSurface, style = MaterialTheme.typography.titleSmall)
        notice.description?.let {
            Text(it, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun RowScope.ToastButtons(
    label: String?, actionFocus: FocusRequester, closeFocus: FocusRequester, act: () -> Unit, close: () -> Unit,
    constrainAction: Boolean = false,
) {
    if (label != null) {
        // The regular close control is measured first in a stacked layout. The action
        // uses only the available remainder and keeps its full accessible name.
        val share = if (constrainAction) Modifier.weight(1f, fill = false) else Modifier
        TextButton(onClick = act, modifier = share.sizeIn(minWidth = 48.dp, minHeight = 48.dp, maxWidth = 150.dp)
            .focusRequester(actionFocus)) {
            Text(label, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
    TextButton(onClick = close, modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp)
        .focusRequester(closeFocus).semantics { contentDescription = "Dismiss toast" }) { Text("×", Modifier.clearAndSetSemantics {}) }
}
