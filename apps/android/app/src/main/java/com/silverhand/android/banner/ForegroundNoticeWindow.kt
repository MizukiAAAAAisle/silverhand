package com.silverhand.android.banner

import android.content.DialogInterface
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager.LayoutParams.*
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.core.view.WindowCompat
import com.silverhand.android.R

/** Holds one window root for this notice type until its Activity is destroyed. */
internal class ForegroundNoticeWindow(activity: ComponentActivity, title: String) {
    private val dialog = BannerDialog(activity, R.style.ForegroundBannerWindow)
    val window = requireNotNull(dialog.window)
    val context get() = dialog.context
    val isShowing get() = dialog.isShowing
    private val content = FrameLayout(context)
    private val transparent = ColorDrawable(Color.TRANSPARENT)

    init {
        dialog.setOwnerActivity(activity)
        dialog.setCancelable(false)
        dialog.setCanceledOnTouchOutside(false)
        window.attributes = window.attributes.apply { setTitle(title) }
        window.clearFlags(FLAG_DIM_BEHIND or FLAG_BLUR_BEHIND)
        window.addFlags(FLAG_NOT_FOCUSABLE or FLAG_NOT_TOUCH_MODAL or FLAG_NOT_TOUCHABLE or
            FLAG_LAYOUT_IN_SCREEN or FLAG_LAYOUT_NO_LIMITS)
        window.setSoftInputMode(SOFT_INPUT_STATE_UNCHANGED or SOFT_INPUT_ADJUST_NOTHING)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        if (Build.VERSION.SDK_INT >= 30) window.attributes = window.attributes.apply { setFitInsetsTypes(0) }
        dialog.setContentView(content)
        if (Build.VERSION.SDK_INT >= 29) window.decorView.isForceDarkAllowed = false
        window.decorView.setPadding(0, 0, 0, 0)
        window.decorView.clipToOutline = true
    }

    fun attach(card: View, touch: BannerDialog.Touch, keys: DialogInterface.OnKeyListener) {
        check(content.childCount == 0)
        dialog.touch = touch
        dialog.setOnKeyListener(keys)
        content.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
        content.addView(card, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT))
    }

    fun show() {
        if (dialog.isShowing) return
        dialog.show()
        window.decorView.setPadding(0, 0, 0, 0)
    }

    fun releaseTouch() = dialog.releaseTouch()

    fun detachContent() {
        window.addFlags(FLAG_NOT_FOCUSABLE or FLAG_NOT_TOUCHABLE)
        window.clearFlags(FLAG_ALT_FOCUSABLE_IM)
        content.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        releaseTouch()
        dialog.touch = null
        dialog.setOnKeyListener(null)
        content.removeAllViews()
    }

    fun park() {
        val width = window.attributes.width
        val height = window.decorView.height
        detachContent()
        if (Build.VERSION.SDK_INT >= 31) window.setBackgroundBlurRadius(0)
        window.setBackgroundDrawable(transparent)
        // Keep a measured root while the card is absent. A zero-size root can lose its surface.
        if (dialog.isShowing) window.setLayout(width.coerceAtLeast(1), height.coerceAtLeast(1))
    }

    fun dispose() {
        dialog.dismiss()
    }
}
