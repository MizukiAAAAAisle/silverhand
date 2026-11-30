package com.silverhand.android.banner;

import java.util.EnumSet;

/** Main-thread time budget. A replacement gets a new instance and an independent budget. */
final class BannerLifetime {
    static final long DURATION_MS = 8_000;

    enum Pause { TOUCH, KEYBOARD_FOCUS, ACCESSIBILITY_FOCUS, POINTER_HOVER, TOAST_HIDDEN }

    private final EnumSet<Pause> pauses = EnumSet.noneOf(Pause.class);
    private long remaining;
    private long runningSince;

    BannerLifetime(long now) {
        this(now, DURATION_MS);
    }

    BannerLifetime(long now, long duration) {
        renew(now, duration);
    }

    /** Renew a logical notice while its current pause owners remain active. */
    void renew(long now, long duration) {
        runningSince = now;
        remaining = duration;
    }

    void setPaused(Pause owner, boolean paused, long now) {
        if (paused) {
            if (pauses.isEmpty()) remaining = remainingAt(now);
            pauses.add(owner);
        } else if (pauses.remove(owner) && pauses.isEmpty()) {
            runningSince = now;
        }
    }

    long remainingAt(long now) {
        return pauses.isEmpty() ? Math.max(0, remaining - (now - runningSince)) : remaining;
    }

    boolean running() {
        return pauses.isEmpty();
    }
}
