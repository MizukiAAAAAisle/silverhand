package com.silverhand.android.banner;

/** Both windows use coordinates relative to the same Activity window bounds. */
final class NoticePlacement {
    static final class Banner {
        final boolean pending;
        final int height;

        private Banner(boolean pending, int height) {
            this.pending = pending;
            this.height = height;
        }

        static Banner absent() { return new Banner(false, 0); }
        static Banner measuring() { return new Banner(true, 0); }
        static Banner measured(int height) { return new Banner(false, height); }
    }

    static final class Result {
        private final BannerPlacement.Frame banner;
        private final int toastTop;
        private final int toastWidth;
        private final int toastCenterOffset;
        private final boolean toastFits;

        Result(BannerPlacement.Frame banner, int toastTop, int toastWidth, int toastCenterOffset, boolean toastFits) {
            this.banner = banner;
            this.toastTop = toastTop;
            this.toastWidth = toastWidth;
            this.toastCenterOffset = toastCenterOffset;
            this.toastFits = toastFits;
        }

        BannerPlacement.Frame banner() { return banner; }
        int toastTop() { return toastTop; }
        int toastWidth() { return toastWidth; }
        int toastCenterOffset() { return toastCenterOffset; }
        boolean toastFits() { return toastFits; }
    }

    static Result calculate(int width, int height, int left, int top, int right, int bottom,
                            float density, Banner currentBanner, int toastHeight) {
        BannerPlacement.Frame banner = BannerPlacement.fit(width, height, left, top, right, bottom, density);
        int gap = Math.round(8 * density);
        int toastTop = (currentBanner.height > 0 ? banner.top + currentBanner.height : top) + gap;
        int toastWidth = Math.min(width - left - right - 2 * Math.round(16 * density), Math.round(480 * density));
        boolean fits = !currentBanner.pending && toastWidth > 0 && toastHeight > 0
                && toastTop + toastHeight <= height - bottom;
        return new Result(banner, toastTop, toastWidth, banner.centerOffset, fits);
    }
}
