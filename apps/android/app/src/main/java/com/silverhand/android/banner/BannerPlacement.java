package com.silverhand.android.banner;

final class BannerPlacement {
    record Frame(int width, int maxHeight, int centerOffset, int top) {}

    static Frame fit(int width, int height, int left, int top, int right, int bottom, float density) {
        int available = width - left - right;
        float margin = Math.max(density * 12, available * .04f);
        int frameWidth = Math.min(Math.round(density * 480), Math.round(available - margin * 2));
        int frameHeight = height - top - bottom - Math.round(24 * density);
        return new Frame(frameWidth, frameHeight, (left - right) / 2, top + Math.round(12 * density));
    }
}
