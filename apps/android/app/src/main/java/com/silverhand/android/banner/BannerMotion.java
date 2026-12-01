package com.silverhand.android.banner;

/** One owner/position for the actual Window; no Compose-only translation. Main thread only. */
final class BannerMotion {
    interface Cancel { void cancel(); }
    interface Frame { void update(float position, float velocity); }
    interface Driver {
        Cancel start(float from, float target, float velocity, float damping, float stiffness,
                     float min, float max, Frame frame, Runnable end);
    }
    interface Sink { void position(float px, String phase); }
    private final Driver driver;
    private final Sink sink;
    private final float density, dismissThreshold;
    private float travel;
    private boolean reduced, disposed;
    private long generation;
    private Cancel running;
    private Runnable completed;
    private float offset, target, velocity;
    private String phase = "hidden";

    BannerMotion(Driver driver, Sink sink, float density, float travel, float dismissThreshold, boolean reduced) {
        if (!(density > 0) || !(travel > 0) || !(dismissThreshold > 0)) throw new IllegalArgumentException("Invalid geometry");
        this.driver = driver; this.sink = sink; this.density = density; this.travel = travel; this.dismissThreshold = dismissThreshold;
        this.reduced = reduced;
    }
    private void cancelRun() {
        generation++; // Invalidate before cancel: a native cancel may synchronously invoke end.
        Cancel old = running; running = null; completed = null;
        if (old != null) old.cancel();
    }
    private void publish(float value) {
        offset = Math.max(-travel, Math.min(12 * density, value));
        sink.position(offset, phase);
    }
    void enter() {
        if (disposed) return;
        cancelRun(); velocity = 0;
        if (reduced) {
            phase = "settled";
            publish(0);
            return;
        }
        phase = "entry"; publish(-travel);
        animate(0, .78f, 500, 0, null);
    }
    void appearAtRest() {
        if (disposed) return;
        cancelRun(); velocity = 0; phase = "settled"; publish(0);
    }
    void dragTo(float px) {
        if (disposed || phase.equals("exit") || phase.equals("hidden")) return;
        cancelRun(); phase = "drag"; publish(px);
    }
    void release(boolean canceled, float travelY, float releasedVelocity, Runnable dismissed) {
        if (disposed || !phase.equals("drag")) return;
        velocity = canceled ? 0 : releasedVelocity;
        if (!canceled && Math.abs(travelY) >= dismissThreshold) {
            closeTo(travelY > 0 ? 12 * density : -travel, dismissed);
            return;
        }
        animate(0, .65f, 450, velocity, null);
    }
    void close(Runnable end) { closeTo(-travel, end); }
    private void closeTo(float destination, Runnable end) {
        if (disposed || phase.equals("exit") || phase.equals("hidden")) return;
        cancelRun(); phase = "exit";
        animate(destination, 1f, 700, velocity, end);
    }
    private void animate(float to, float damping, float stiffness, float velocity, Runnable end) {
        cancelRun(); target = to; completed = end;
        if (phase.equals("drag")) phase = "return";
        final long owner = generation;
        if (reduced) { finish(owner); return; }
        running = driver.start(offset, target, velocity, damping, stiffness,
            -travel, 12 * density,
            (value, speed) -> { if (!disposed && generation == owner) { this.velocity = speed; publish(value); } },
            () -> finish(owner));
    }
    private void finish(long owner) {
        if (disposed || generation != owner) return;
        running = null;
        velocity = 0; publish(target);
        Runnable action = completed; completed = null;
        phase = phase.equals("exit") ? "hidden" : "settled";
        if (action != null) action.run();
    }
    void setReduced(boolean value) {
        if (disposed || reduced == value) return;
        reduced = value;
        if (value && running != null) {
            Runnable action = completed;
            float destination = target;
            cancelRun(); target = destination; completed = action;
            finish(generation);
        }
    }
    void dispose() { cancelRun(); disposed = true; phase = "disposed"; }
    void setTravel(float value) { travel = value; }
    float offset() { return offset; }
    String phase() { return phase; }
}
