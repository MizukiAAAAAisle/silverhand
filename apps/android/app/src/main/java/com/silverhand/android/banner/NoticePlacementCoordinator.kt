package com.silverhand.android.banner

import android.graphics.Rect
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/** The host supplies one coordinate system for both windows. */
internal class NoticePlacementCoordinator(private val activity: ComponentActivity) {
    data class Placement(val bounds: Rect, val result: NoticePlacement.Result, val visibleBottom: Int, val safeTop: Int)
    private data class PlacementInsets(val safe: Insets, val imeBottom: Int)

    private var banner = NoticePlacement.Banner.absent()
    var bannerNeedsPlacement: (() -> Unit)? = null
    var toastNeedsPlacement: (() -> Unit)? = null
    private val host: View get() = activity.window.decorView
    private var lastDispatchedInsets: PlacementInsets? = null
    private var dispatchPending = false

    init {
        // Capacitor owns the decor listener and WebView padding. Observe dispatch
        // through a non-interactive child and read the original root Insets.
        val signal = View(activity).apply {
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            ViewCompat.setOnApplyWindowInsetsListener(this) { _, insets ->
                if (!dispatchPending) {
                    dispatchPending = true
                    host.post {
                        dispatchPending = false
                        if (!activity.isDestroyed) notifyInsetsChanged()
                    }
                }
                insets
            }
        }
        activity.findViewById<ViewGroup>(android.R.id.content).addView(signal, 0, ViewGroup.LayoutParams(0, 0))
        ViewCompat.requestApplyInsets(signal)
    }

    private fun readInsets(): PlacementInsets {
        val insets = ViewCompat.getRootWindowInsets(host)
        return PlacementInsets(
            insets?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()) ?: Insets.NONE,
            insets?.getInsets(WindowInsetsCompat.Type.ime())?.bottom ?: 0,
        )
    }

    private fun notifyInsetsChanged() {
        val next = readInsets()
        if (next == lastDispatchedInsets) return
        lastDispatchedInsets = next
        bannerNeedsPlacement?.invoke()
        toastNeedsPlacement?.invoke()
    }

    fun bannerPending() = updateBanner(NoticePlacement.Banner.measuring())
    fun bannerMeasured(height: Int) = updateBanner(NoticePlacement.Banner.measured(height))
    fun bannerClosed() = updateBanner(NoticePlacement.Banner.absent())

    private fun updateBanner(next: NoticePlacement.Banner) {
        if (banner.pending == next.pending && banner.height == next.height) return
        banner = next
        toastNeedsPlacement?.invoke()
    }

    fun calculate(toastHeight: Int = 0): Placement {
        val (safe, ime) = readInsets()
        val bounds = if (Build.VERSION.SDK_INT >= 30)
            activity.getSystemService(WindowManager::class.java).currentWindowMetrics.bounds
        else {
            val position = IntArray(2)
            host.getLocationOnScreen(position)
            Rect(position[0], position[1], position[0] + host.width, position[1] + host.height)
        }
        val bottom = maxOf(ime, safe.bottom)
        return Placement(bounds, NoticePlacement.calculate(bounds.width(), bounds.height(),
            safe.left, safe.top, safe.right, bottom,
            activity.resources.displayMetrics.density, banner, toastHeight), bounds.bottom - bottom, safe.top)
    }
}
