package com.silverhand.android.banner;

import static com.silverhand.android.banner.BannerLifetime.Pause.*;

public final class BannerLifetimeTest {
    public static void main(String[] args) {
        var lifetime = new BannerLifetime(100);
        assert lifetime.remainingAt(2_100) == 6_000;
        lifetime.setPaused(TOUCH, true, 2_100);
        lifetime.setPaused(KEYBOARD_FOCUS, true, 10_000);
        lifetime.setPaused(ACCESSIBILITY_FOCUS, true, 11_000);
        lifetime.setPaused(TOUCH, false, 16_000);
        lifetime.setPaused(TOUCH, false, 17_000);
        lifetime.setPaused(KEYBOARD_FOCUS, false, 18_000);
        assert !lifetime.running();
        assert lifetime.remainingAt(19_000) == 6_000;
        lifetime.setPaused(ACCESSIBILITY_FOCUS, false, 20_000);
        assert lifetime.running();
        assert lifetime.remainingAt(25_999) == 1;
        assert lifetime.remainingAt(26_000) == 0;
        assert new BannerLifetime(25_999).remainingAt(25_999) == 8_000;
        System.out.println("BannerLifetime: running, multi-source pause, resume and replacement passed");
    }
}
