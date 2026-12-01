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
        sticky.setPaused(BannerLifetime.Pause.KEYBOARD_FOCUS, true, 25000);
        sticky.setPaused(BannerLifetime.Pause.ACCESSIBILITY_FOCUS, true, 25001);
        sticky.renew(false, false, 25002);
        check(!sticky.running() && sticky.remainingAt(30000) == 3000, "sticky to normal retains both focus owners");
        sticky.setPaused(BannerLifetime.Pause.KEYBOARD_FOCUS, false, 30500);
        check(!sticky.running() && sticky.remainingAt(34000) == 3000, "accessibility still owns the pause");
        sticky.setPaused(BannerLifetime.Pause.ACCESSIBILITY_FOCUS, false, 34000);
        check(sticky.running() && sticky.remainingAt(36999) == 1 && sticky.remainingAt(37000) == 0,
                "new normal lifetime starts after the last focus owner leaves");

        var updated = new ToastLifetime(false, false, 0);
        updated.setVisible(true, 0);
        updated.setPaused(BannerLifetime.Pause.TOUCH, true, 500);
        updated.renew(true, false, 600);
        check(!updated.running() && updated.remainingAt(6000) == 4500, "normal to error renews under a held touch");
        updated.setVisible(false, 6500);
        updated.setPaused(BannerLifetime.Pause.TOUCH, false, 6600);
        check(!updated.running() && updated.remainingAt(12000) == 4500, "deferral owns the pause after release");
        updated.setVisible(true, 12000);
        check(updated.remainingAt(16499) == 1 && updated.remainingAt(16500) == 0, "error budget resumes unchanged");
        updated.renew(false, true, 17000);
        check(!updated.running() && updated.remainingAt(25000) == ToastLifetime.FOREVER, "finite to sticky cancels expiry");

        var dragged = new ToastLifetime(false, false, 0);
        dragged.setVisible(true, 0);
        dragged.setPaused(BannerLifetime.Pause.TOUCH, true, 700);
        check(dragged.remainingAt(4700) == 2300, "dragging pauses the unused budget");
        dragged.setPaused(BannerLifetime.Pause.TOUCH, false, 4700);
        check(dragged.remainingAt(6999) == 1 && dragged.remainingAt(7000) == 0,
                "releasing a short drag resumes the same budget through the spring return");
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }
}
