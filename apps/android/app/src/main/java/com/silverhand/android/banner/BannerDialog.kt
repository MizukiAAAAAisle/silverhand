package com.silverhand.android.banner

import android.content.Context
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.ViewConfiguration
import androidx.activity.ComponentDialog

/** Owns the whole card's treatment of touch before Compose can turn release into a click. */
internal class BannerDialog(
    context: Context,
    theme: Int,
    private val canStart: (MotionEvent) -> Boolean,
    private val currentOffset: () -> Float,
    private val touchPaused: (Boolean) -> Unit,
    private val hoverPaused: (Boolean) -> Unit,
    drag: CardTouchRoute.Move,
    release: CardTouchRoute.End,
    private val canActivateTouch: () -> Boolean = { true },
) : ComponentDialog(context, theme) {
    private val route = CardTouchRoute(ViewConfiguration.get(context).scaledTouchSlop.toFloat(), drag, release)
    private var velocity: VelocityTracker? = null

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
            releaseTouch()
            if (!canStart(event)) return super.dispatchTouchEvent(event)
            route.down(event.rawX, event.rawY, currentOffset())
            touchPaused(true)
            velocity = VelocityTracker.obtain()
            trackRaw(event)
            super.dispatchTouchEvent(event)
            return true
        }
        if (!route.active()) return super.dispatchTouchEvent(event)
        val cancelPress = Runnable { cancelChildPress(event) }
        when (event.actionMasked) {
            MotionEvent.ACTION_MOVE -> {
                trackRaw(event)
                if (!route.move(event.rawX, event.rawY, cancelPress)) super.dispatchTouchEvent(event)
            }
            MotionEvent.ACTION_UP -> {
                trackRaw(event)
                velocity?.computeCurrentVelocity(1000)
                val consumed = route.up(event.rawX, event.rawY, velocity?.yVelocity ?: 0f, cancelPress)
                val held = event.eventTime - event.downTime >= ViewConfiguration.getLongPressTimeout()
                val discardTap = held || !canActivateTouch()
                if (discardTap && !consumed) cancelChildPress(event)
                touchPaused(false)
                releaseTouch()
                if (!consumed && !discardTap) super.dispatchTouchEvent(event)
            }
            MotionEvent.ACTION_CANCEL -> {
                route.interrupt(cancelPress)
                releaseTouch()
            }
            MotionEvent.ACTION_POINTER_DOWN -> {
                route.interrupt(cancelPress)
                recycleVelocity()
            }
        }
        return true
    }

    override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_HOVER_ENTER -> hoverPaused(true)
            MotionEvent.ACTION_HOVER_EXIT -> hoverPaused(false)
        }
        return super.dispatchGenericMotionEvent(event)
    }

    fun releaseTouch() {
        if (route.active()) touchPaused(false)
        route.reset()
        recycleVelocity()
    }

    private fun recycleVelocity() {
        velocity?.recycle()
        velocity = null
    }

    private fun cancelChildPress(event: MotionEvent) {
        val cancel = MotionEvent.obtain(event)
        try {
            cancel.action = MotionEvent.ACTION_CANCEL
            super.dispatchTouchEvent(cancel)
        } finally {
            cancel.recycle()
        }
    }

    private fun trackRaw(event: MotionEvent) {
        val tracker = velocity ?: return
        val raw = MotionEvent.obtain(event)
        try {
            raw.offsetLocation(event.rawX - event.x, event.rawY - event.y)
            tracker.addMovement(raw)
        } finally {
            raw.recycle()
        }
    }
}
