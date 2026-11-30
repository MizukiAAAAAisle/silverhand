package com.silverhand.android.banner;

public final class BannerPlacementTest {
    public static void main(String[] args) {
        var phone = BannerPlacement.fit(1080, 2376, 0, 123, 0, 54, 3);
        assert phone.width() == 994 && phone.top() == 159;
        var keyboard = BannerPlacement.fit(1080, 2376, 0, 123, 0, 720, 3);
        assert keyboard.top() == 159 && keyboard.maxHeight() == 1461;
        var landscape = BannerPlacement.fit(1920, 600, 108, 22, 36, 20, 2);
        assert landscape.width() == 960 && landscape.centerOffset() == 36 && landscape.top() == 46;
        var narrow = BannerPlacement.fit(320, 500, 8, 20, 12, 300, 2);
        assert narrow.width() == 252 && narrow.maxHeight() == 132;
        System.out.println("BannerPlacement: phone, IME, cutout and narrow window passed");
    }
}
