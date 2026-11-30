package com.silverhand.android.banner;

public final class NoticePlacementTest {
    public static void main(String[] args) {
        var normal = NoticePlacement.calculate(1080, 2376, 0, 123, 0, 914, 3,
                NoticePlacement.Banner.measured(303), 144);
        check(normal.banner().top == 159, "banner spacing keeps its existing baseline");
        check(normal.toastTop() == 486 && normal.toastFits(), "toast follows measured banner edge");
        check(normal.toastWidth() == 984, "toast has 16dp side margins");
        check(normal.toastTop() - (normal.banner().top + 303) == 24, "rest gap is 8dp");
        check(normal.toastTop() - (normal.banner().top + 303 + 36) == -12,
                "worst case banner motion overlaps only a 4dp edge");

        var pending = NoticePlacement.calculate(1080, 2376, 0, 123, 0, 914, 3,
                NoticePlacement.Banner.measuring(), 144);
        check(!pending.toastFits(), "waiting for the replacement measurement protects the occupied area");

        var tooShort = NoticePlacement.calculate(1080, 700, 0, 123, 0, 100, 3,
                NoticePlacement.Banner.measured(303), 144);
        check(!tooShort.toastFits(), "fits are based on the entire toast, not just its top");
        var closed = NoticePlacement.calculate(1080, 700, 0, 123, 0, 100, 3,
                NoticePlacement.Banner.absent(), 144);
        check(closed.toastTop() == 147 && closed.toastFits(), "clear restores the independent position");
        check(!NoticePlacement.calculate(1080, 700, 0, 123, 0, 100, 3,
                NoticePlacement.Banner.absent(), 0).toastFits(), "first measurement precedes display");
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }
}
