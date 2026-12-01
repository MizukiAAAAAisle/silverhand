package com.silverhand.android.banner;

/** Keeps one press owner across the moving Window and its clickable Compose content. */
final class CardTouchRoute {
    interface Move { void to(float offset); }
    interface End { void release(boolean canceled, float travelY, float velocity); }

    private enum State { IDLE, PRESS, DRAG, SUPPRESSED }

    private final ScreenDelta coordinates;
    private final Move move;
    private final End end;
    private State state = State.IDLE;

    CardTouchRoute(float slop, Move move, End end) {
        coordinates = new ScreenDelta(slop);
        this.move = move;
        this.end = end;
    }

    boolean active() { return state != State.IDLE; }

    void down(float rawX, float rawY, float offset) {
        coordinates.down(rawX, rawY, offset);
        state = State.PRESS;
    }

    /** True when the child must not see the event. Cancel its press before changing the Window. */
    boolean move(float rawX, float rawY, Runnable cancelPress) {
        if (state == State.IDLE) return false;
        if (state == State.SUPPRESSED) return true;
        Float offset = coordinates.move(rawX, rawY);
        if (state == State.PRESS) {
            if (offset == null && !coordinates.horizontal()) return false;
            state = offset == null ? State.SUPPRESSED : State.DRAG;
            cancelPress.run();
        }
        if (offset != null) move.to(offset);
        return true;
    }

    boolean up(float rawX, float rawY, float velocity, Runnable cancelPress) {
        boolean consumed = move(rawX, rawY, cancelPress);
        boolean dragging = state == State.DRAG;
        float travelY = coordinates.travelY(rawY);
        reset();
        if (dragging) end.release(false, travelY, velocity);
        return consumed;
    }

    void interrupt(Runnable cancelPress) {
        State previous = state;
        state = State.SUPPRESSED;
        if (previous == State.PRESS) cancelPress.run();
        if (previous == State.DRAG) end.release(true, 0, 0);
    }

    void reset() { state = State.IDLE; }
}
