package com.silverhand.android.banner

import android.graphics.Bitmap
import android.graphics.BlurMaskFilter
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.drawable.BitmapDrawable
import android.view.View
import kotlin.math.ceil

/** Draws the shadow behind the translucent probe dialog. */
internal class BannerShadow(private val host: View, private val density: Float, private val cornerDp: Float = 16f) {
    private val pad = ceil(density * 12).toInt()
    private val origin = IntArray(2)
    private var width = 0
    private var height = 0
    private var drawable: BitmapDrawable? = null

    fun move(leftOnScreen: Int, topOnScreen: Int, cardWidth: Int, cardHeight: Int) {
        if (cardWidth <= 0 || cardHeight <= 0) return
        if (drawable == null || width != cardWidth || height != cardHeight) {
            remove()
            width = cardWidth
            height = cardHeight
            val bitmap = Bitmap.createBitmap(width + 2 * pad, height + 2 * pad, Bitmap.Config.ARGB_8888)
            bitmap.density = Bitmap.DENSITY_NONE
            val canvas = Canvas(bitmap)
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = 0x42091626
                maskFilter = BlurMaskFilter(5 * density, BlurMaskFilter.Blur.NORMAL)
            }
            val x = pad.toFloat()
            val y = pad.toFloat()
            val radius = cornerDp * density
            val offset = 2 * density
            canvas.drawRoundRect(x, y + offset, x + width, y + height + offset, radius, radius, paint)

            // Leave the card interior available for the single tint and native window blur.
            paint.maskFilter = null
            paint.color = Color.BLACK
            paint.xfermode = PorterDuffXfermode(PorterDuff.Mode.DST_OUT)
            canvas.drawRoundRect(x, y, x + width, y + height, radius, radius, paint)
            drawable = BitmapDrawable(host.resources, bitmap).also { host.overlay.add(it) }
        }
        host.getLocationOnScreen(origin)
        val left = leftOnScreen - origin[0] - pad
        val top = topOnScreen - origin[1] - pad
        drawable?.setBounds(left, top, left + width + 2 * pad, top + height + 2 * pad)
    }

    fun remove() {
        drawable?.let { host.overlay.remove(it) }
        drawable = null
    }
}
