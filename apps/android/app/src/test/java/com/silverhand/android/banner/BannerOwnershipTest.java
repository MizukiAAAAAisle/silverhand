package com.silverhand.android.banner;

import static com.silverhand.android.banner.BannerOwnership.Cancellation.*;

public final class BannerOwnershipTest {
    public static void main(String[] args) {
        var owner = new BannerOwnership();
        String page = owner.connect();
        assert owner.reserve(page, 1);
        owner.enteredRenderer("A");
        assert owner.reserve(page, 2);
        owner.enteredRenderer("B");
        assert owner.cancel(page, 1) == SUPERSEDED;
        assert !owner.dismiss(page, 1, "A");
        assert owner.dismiss(page, 2, "B");
        assert !owner.dismiss(page, 2, "B");
        assert owner.cancel(page, 2) == MAY_HAVE_SHOWN;
        assert owner.cancel(page, 3) == NEVER_SHOWN;
        assert !owner.reserve(page, 3); // Late show cannot race the fallback.
        assert owner.reserve(page, 4);
        assert owner.cancel(page, 4) == NEVER_SHOWN;
        owner.invalidate();
        String newPage = owner.connect();
        assert !page.equals(newPage);
        assert !owner.reserve(page, 5);
        assert owner.cancel(page, 5) == SUPERSEDED;
        assert owner.reserve(newPage, 1);
        System.out.println("BannerOwnership: cancel, supersession, one-shot open and page fence passed");
    }
}
