package com.silverhand.android.banner;

/** A toast starts spending its budget only after a visible draw. */
final class ToastLifetime {
    static final long FOREVER = -1;
    private final BannerLifetime budget;

    ToastLifetime(boolean error, boolean sticky, long now) {
        budget = sticky ? null : new BannerLifetime(now, error ? 4_500 : 3_000);
        setVisible(false, now);
    }

    void setVisible(boolean visible, long now) {
        setPaused(BannerLifetime.Pause.TOAST_HIDDEN, !visible, now);
    }

    void setPaused(BannerLifetime.Pause owner, boolean paused, long now) {
        if (budget != null) budget.setPaused(owner, paused, now);
    }

    boolean running() { return budget != null && budget.running(); }

    long remainingAt(long now) { return budget == null ? FOREVER : budget.remainingAt(now); }
}
