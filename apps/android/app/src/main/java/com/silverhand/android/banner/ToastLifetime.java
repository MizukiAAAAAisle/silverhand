package com.silverhand.android.banner;

/** A toast starts spending its budget only after a visible draw. */
final class ToastLifetime {
    static final long FOREVER = -1;
    private final BannerLifetime budget;
    private boolean sticky;

    ToastLifetime(boolean error, boolean sticky, long now) {
        budget = new BannerLifetime(now, duration(error));
        this.sticky = sticky;
        setVisible(false, now);
    }

    void renew(boolean error, boolean sticky, long now) {
        this.sticky = sticky;
        budget.renew(now, duration(error));
    }

    private static long duration(boolean error) { return error ? 4_500 : 3_000; }

    void setVisible(boolean visible, long now) {
        setPaused(BannerLifetime.Pause.TOAST_HIDDEN, !visible, now);
    }

    void setPaused(BannerLifetime.Pause owner, boolean paused, long now) {
        budget.setPaused(owner, paused, now);
    }

    boolean running() { return !sticky && budget.running(); }

    long remainingAt(long now) { return sticky ? FOREVER : budget.remainingAt(now); }
}
