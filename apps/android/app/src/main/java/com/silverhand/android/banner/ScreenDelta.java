package com.silverhand.android.banner;

/** Raw screen-coordinate anchor, independent of the moving Window's local coordinate frame. */
final class ScreenDelta {
    private final float slop;
    private float x, y, start;
    private boolean vertical, horizontal;
    ScreenDelta(float slop) { this.slop = slop; }
    void down(float rawX, float rawY, float currentOffset) {
        x=rawX; y=rawY; start=currentOffset; vertical=false; horizontal=false;
    }
    Float move(float rawX, float rawY) {
        if (horizontal) return null;
        float dx=rawX-x, dy=travelY(rawY);
        if (!vertical && Math.abs(dx)>slop && Math.abs(dx)>=Math.abs(dy)) { horizontal=true; return null; }
        if (!vertical && Math.abs(dy)>slop && Math.abs(dy)>Math.abs(dx)) vertical=true;
        return vertical ? start+dy : null;
    }
    float travelY(float rawY) { return rawY - y; }
    boolean vertical() { return vertical; }
    boolean horizontal() { return horizontal; }
}
