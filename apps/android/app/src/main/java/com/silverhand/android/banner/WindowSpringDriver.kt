package com.silverhand.android.banner

import androidx.dynamicanimation.animation.FloatValueHolder
import androidx.dynamicanimation.animation.SpringAnimation
import androidx.dynamicanimation.animation.SpringForce

/** AndroidX supplies the spring solver/frame clock; only this property's Window position is animated. */
internal class WindowSpringDriver : BannerMotion.Driver {
    override fun start(from: Float, target: Float, velocity: Float, damping: Float, stiffness: Float,
                       min: Float, max: Float, frame: BannerMotion.Frame, end: Runnable): BannerMotion.Cancel {
        val animation = SpringAnimation(FloatValueHolder(from)).apply {
            spring = SpringForce(target).setDampingRatio(damping).setStiffness(stiffness)
            setStartValue(from)
            setStartVelocity(velocity)
            setMinValue(min)
            setMaxValue(max)
            setMinimumVisibleChange(.25f)
            addUpdateListener { _, value, speed -> frame.update(value, speed) }
            addEndListener { _, canceled, _, _ -> if (!canceled) end.run() }
        }
        animation.start()
        return BannerMotion.Cancel { animation.cancel() }
    }
}
