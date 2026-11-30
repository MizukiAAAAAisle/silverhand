package com.silverhand.android.banner;

final class BannerPlacement {
    static final class Frame {
        final int width;
        final int maxHeight;
        final int centerOffset;
        final int top;

        Frame(int width, int maxHeight, int centerOffset, int top) {
            this.width = width;
            this.maxHeight = maxHeight;
            this.centerOffset = centerOffset;
            this.top = top;
        }
    }

    static Frame fit(int width, int height, int left, int top, int right, int bottom, float density) {
        int available = width - left - right;
        float margin = Math.max(density * 12, available * .04f);
        int frameWidth = Math.min(Math.round(density * 480), Math.round(available - margin * 2));
        int frameHeight = height - top - bottom - Math.round(24 * density);
        return new Frame(frameWidth, frameHeight, (left - right) / 2, top + Math.round(12 * density));
    }
}
