package com.silverhand.android.banner

import android.content.Context
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.ViewConfiguration
import androidx.activity.ComponentDialog

/** Owns the whole card's treatment of touch before Compose can turn release into a click. */
internal class BannerDialog(context: Context, theme: Int) : ComponentDialog(context, theme) {
    class Touch(
        val canStart: (MotionEvent) -> Boolean,
        val currentOffset: () -> Float,
        val touchPaused: (Boolean) -> Unit,
        val hoverPaused: (Boolean) -> Unit,
        val drag: CardTouchRoute.Move,
        val release: CardTouchRoute.End,
        val canActivateTouch: () -> Boolean = { true },
    )

    var touch: Touch? = null
    private val route = CardTouchRoute(ViewConfiguration.get(context).scaledTouchSlop.toFloat(),
        { offset -> touch?.drag?.to(offset) },
        { canceled, travelY, speed -> touch?.release?.release(canceled, travelY, speed) })
    private var velocity: VelocityTracker? = null

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        val card = touch ?: return super.dispatchTouchEvent(event)
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
            releaseTouch()
            if (!card.canStart(event)) return super.dispatchTouchEvent(event)
            route.down(event.rawX, event.rawY, card.currentOffset())
            card.touchPaused(true)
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
                if (touch !== card) return true
                val held = event.eventTime - event.downTime >= ViewConfiguration.getLongPressTimeout()
                val discardTap = held || !card.canActivateTouch()
                if (discardTap && !consumed) cancelChildPress(event)
                card.touchPaused(false)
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
            MotionEvent.ACTION_HOVER_ENTER -> touch?.hoverPaused?.invoke(true)
            MotionEvent.ACTION_HOVER_EXIT -> touch?.hoverPaused?.invoke(false)
        }
        return super.dispatchGenericMotionEvent(event)
    }

    fun releaseTouch() {
        if (route.active()) touch?.touchPaused?.invoke(false)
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
