package com.silverhand.android.banner;

import java.util.Objects;
import java.util.UUID;
import java.util.function.LongSupplier;

/** Main-thread ownership and confirmed, retryable removal for a single Activity. */
public final class ToastOwnership {
    public static final class Ticket {
        private final String generation;
        private final int sequence;
        private final String id;

        public Ticket(String generation, int sequence, String id) {
            this.generation = generation;
            this.sequence = sequence;
            this.id = id;
        }

        public String generation() { return generation; }
        public int sequence() { return sequence; }
        public String id() { return id; }

        @Override public boolean equals(Object other) {
            if (!(other instanceof Ticket)) return false;
            Ticket ticket = (Ticket) other;
            return sequence == ticket.sequence && generation.equals(ticket.generation) && id.equals(ticket.id);
        }

        @Override public int hashCode() { return Objects.hash(generation, sequence, id); }
    }

    public static final class Mode {
        private final boolean enabled;
        private final Ticket ticket;
        private final long remaining;

        Mode(boolean enabled, Ticket ticket, long remaining) {
            this.enabled = enabled;
            this.ticket = ticket;
            this.remaining = remaining;
        }

        public boolean enabled() { return enabled; }
        public Ticket ticket() { return ticket; }
        public long remaining() { return remaining; }
    }

    private String generation;
    private int sequence;
    private int round;
    private boolean requested;
    private boolean enabled;
    private Ticket current;
    private Ticket removing;
    private Mode confirmed;

    public String connect(boolean configured) {
        invalidate();
        enabled = configured;
        generation = UUID.randomUUID().toString();
        return generation;
    }

    public void invalidate() {
        generation = null;
        sequence = 0;
        round = 0;
        enabled = false;
        current = null;
        removing = null;
        confirmed = null;
    }

    public boolean current(String candidate) { return generation != null && generation.equals(candidate); }
    public boolean enabled() { return enabled; }

    public boolean reserve(Ticket ticket) {
        if (!enabled || !current(ticket.generation()) || ticket.sequence() <= sequence) return false;
        sequence = ticket.sequence();
        current = ticket;
        return true;
    }

    public boolean owns(Ticket ticket) { return enabled && ticket.equals(current); }

    public boolean finish(Ticket ticket) {
        if (!owns(ticket)) return false;
        current = null;
        return true;
    }

    public boolean cancel(Ticket ticket) {
        if (!current(ticket.generation()) || ticket.sequence() < sequence) return false;
        if (current != null && ticket.sequence() == sequence && !ticket.equals(current)) return false;
        sequence = ticket.sequence(); // Also blocks a show that arrives after its cancellation.
        return current != null;
    }

    public void cleared() { current = null; }

    public Mode change(String candidate, int nextRound, boolean enable, LongSupplier remove) {
        if (!current(candidate) || nextRound <= 0 || nextRound < round) return null;
        if (nextRound == round) {
            if (requested != enable) return null;
            if (confirmed != null) return confirmed;
        } else {
            // An unconfirmed removal must be retried using its original round.
            if (round != 0 && confirmed == null) return null;
            round = nextRound;
            requested = enable;
            confirmed = null;
            if (!enable) {
                enabled = false;
                removing = current;
                current = null;
            }
        }
        long remaining = enable ? 0 : remove.getAsLong();
        enabled = enable;
        confirmed = new Mode(enable, removing, remaining);
        removing = null;
        return confirmed;
    }
}
