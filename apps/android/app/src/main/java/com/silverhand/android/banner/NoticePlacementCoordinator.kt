package com.silverhand.android.banner

import android.graphics.Rect
import android.os.Build
import android.view.View
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/** The host supplies one coordinate system for both windows. */
internal class NoticePlacementCoordinator(private val activity: ComponentActivity) {
    data class Placement(val bounds: Rect, val result: NoticePlacement.Result, val visibleBottom: Int)
    private var banner = NoticePlacement.Banner.absent()
    var toastNeedsPlacement: (() -> Unit)? = null
    private val host: View get() = activity.window.decorView

    fun bannerPending() = updateBanner(NoticePlacement.Banner.measuring())
    fun bannerMeasured(height: Int) = updateBanner(NoticePlacement.Banner.measured(height))
    fun bannerClosed() = updateBanner(NoticePlacement.Banner.absent())

    private fun updateBanner(next: NoticePlacement.Banner) {
        if (banner.pending == next.pending && banner.height == next.height) return
        banner = next
        toastNeedsPlacement?.invoke()
    }

    fun calculate(toastHeight: Int = 0): Placement {
        val insets = ViewCompat.getRootWindowInsets(host)
        val safe = insets?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        val ime = insets?.getInsets(WindowInsetsCompat.Type.ime())?.bottom ?: 0
        val bounds = if (Build.VERSION.SDK_INT >= 30)
            activity.getSystemService(WindowManager::class.java).currentWindowMetrics.bounds
        else {
            val position = IntArray(2)
            host.getLocationOnScreen(position)
            Rect(position[0], position[1], position[0] + host.width, position[1] + host.height)
        }
        val bottom = maxOf(ime, safe?.bottom ?: 0)
        return Placement(bounds, NoticePlacement.calculate(bounds.width(), bounds.height(),
            safe?.left ?: 0, safe?.top ?: 0, safe?.right ?: 0, bottom,
            activity.resources.displayMetrics.density, banner, toastHeight), bounds.bottom - bottom)
    }
}
