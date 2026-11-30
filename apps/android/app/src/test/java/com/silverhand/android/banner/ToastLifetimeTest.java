package com.silverhand.android.banner;

public final class ToastLifetimeTest {
    public static void main(String[] args) {
        var normal = new ToastLifetime(false, false, 0);
        check(!normal.running() && normal.remainingAt(4000) == 3000, "waiting does not use lifetime");
        normal.setVisible(true, 4000);
        normal.setVisible(false, 5000);
        check(normal.remainingAt(7000) == 2000, "hiding freezes only the unused budget");
        normal.setVisible(true, 7000);
        normal.setVisible(false, 7500);
        normal.setVisible(true, 9500);
        check(normal.remainingAt(10999) == 1 && normal.remainingAt(11000) == 0,
                "two deferrals do not extend the original 3000ms");

        var error = new ToastLifetime(true, false, 0);
        error.setVisible(true, 5000);
        error.setPaused(BannerLifetime.Pause.TOUCH, true, 6000);
        error.setPaused(BannerLifetime.Pause.KEYBOARD_FOCUS, true, 6100);
        error.setPaused(BannerLifetime.Pause.ACCESSIBILITY_FOCUS, true, 6500);
        error.setPaused(BannerLifetime.Pause.TOUCH, false, 7000);
        error.setPaused(BannerLifetime.Pause.KEYBOARD_FOCUS, false, 7500);
        check(!error.running() && error.remainingAt(8000) == 3500, "overlapping causes pause independently");
        error.setPaused(BannerLifetime.Pause.ACCESSIBILITY_FOCUS, false, 8000);
        check(error.running() && error.remainingAt(11500) == 0, "error spends only 4500ms onscreen");

        var sticky = new ToastLifetime(true, true, 0);
        sticky.setVisible(true, 0);
        check(!sticky.running() && sticky.remainingAt(25000) == ToastLifetime.FOREVER, "sticky has no timer");
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }
}
