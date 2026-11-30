package com.silverhand.android.banner;

public final class ToastOwnershipTest {
    public static void main(String[] args) {
        ToastOwnership owner = new ToastOwnership();
        String generation = owner.connect(true);
        var pending = new ToastOwnership.Ticket(generation, 1, "same");
        expect(owner.reserve(pending));

        int[] removals = {0};
        var first = owner.change(generation, 1, false, () -> { removals[0]++; return 3000; });
        expect(first.ticket().equals(pending) && first.remaining() == 3000);
        expect(owner.change(generation, 1, false, () -> { throw new AssertionError(); }).equals(first));
        expect(!owner.owns(pending) && removals[0] == 1);
        expect(!owner.reserve(new ToastOwnership.Ticket(generation, 2, "same")));

        expect(owner.change(generation, 2, true, () -> { throw new AssertionError(); }).enabled());
        expect(owner.change(generation, 1, false, () -> { throw new AssertionError(); }) == null);
        var update = new ToastOwnership.Ticket(generation, 2, "same");
        expect(owner.reserve(update) && !owner.owns(pending));
        expect(!owner.finish(pending) && owner.owns(update));

        try {
            owner.change(generation, 3, false, () -> { throw new IllegalStateException(); });
            throw new AssertionError("Unconfirmed removal must not issue a handoff");
        } catch (IllegalStateException expected) {
            expect(!owner.owns(update));
        }
        var retry = owner.change(generation, 3, false, () -> 1400);
        expect(retry.ticket().equals(update) && retry.remaining() == 1400);
        expect(owner.change(generation, 3, true, () -> 0) == null);

        String successor = owner.connect(true);
        expect(!successor.equals(generation));
        expect(owner.change(generation, 4, false, () -> 0) == null);
        expect(owner.reserve(new ToastOwnership.Ticket(successor, 1, "same")));
        var future = new ToastOwnership.Ticket(successor, 2, "same");
        expect(owner.cancel(future));
        owner.cleared();
        expect(!owner.reserve(future));
        expect(owner.reserve(new ToastOwnership.Ticket(successor, 3, "same")));
        expect(!owner.cancel(future));
        System.out.println("ToastOwnershipTest passed");
    }

    private static void expect(boolean condition) {
        if (!condition) throw new AssertionError();
    }
}
