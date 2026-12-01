package com.silverhand.android.banner;

final class CardTouchRouteTest {
    private static final float BODY_X = 400, BODY_Y = 370;
    private static final float TOUCH_SLOP = 12, DISMISS = 76, TRAVEL = 498;

    private static final class ManualDriver implements BannerMotion.Driver {
        float target;
        Runnable complete;
        BannerMotion.Frame frame;
        @Override public BannerMotion.Cancel start(float from, float to, float velocity,
                float damping, float stiffness, float min, float max, BannerMotion.Frame frame, Runnable end) {
            target = to;
            this.frame = frame;
            complete = end;
            return () -> complete = null;
        }
        void finish() {
            Runnable pending = complete;
            complete = null;
            pending.run();
        }
    }

    private static final class Card {
        int clicks, cancels, dismissals;
        boolean pressed;
        final ManualDriver driver = new ManualDriver();
        final BannerMotion motion = new BannerMotion(driver, (px, phase) -> {}, 3, TRAVEL, DISMISS, false);
        final CardTouchRoute route = new CardTouchRoute(TOUCH_SLOP, motion::dragTo,
            (canceled, travel, velocity) -> motion.release(canceled, travel, velocity, () -> dismissals++));

        Card() {
            motion.enter();
            driver.finish();
        }
        void down() {
            route.down(BODY_X, BODY_Y, motion.offset());
            pressed = true;
        }
        boolean move(float dx, float dy) {
            return route.move(BODY_X + dx, BODY_Y + dy, this::cancelPress);
        }
        void up(float dx, float dy) {
            if (!route.up(BODY_X + dx, BODY_Y + dy, 0, this::cancelPress) && pressed) clicks++;
            pressed = false;
        }
        void cancelPress() {
            check(pressed, "Child press canceled more than once");
            pressed = false;
            cancels++;
        }
    }

    private static void check(boolean condition, String label) {
        if (!condition) throw new AssertionError(label);
    }

    private static void followsFromBody() {
        Card card = new Card();
        card.down();
        check(card.move(0, -24), "Vertical move past slop must be claimed from the body");
        check(card.motion.offset() == -24, "Window must use DOWN-relative screen displacement");
        card.move(0, -31);
        check(card.motion.offset() == -31 && card.cancels == 1, "Follow raw coordinates and cancel press once");
    }

    private static void shortDragReturns() {
        Card card = new Card();
        card.down();
        card.move(0, -30);
        card.up(0, -30);
        check(card.motion.phase().equals("return") && card.driver.target == 0, "Short drag returns");
        card.driver.finish();
        check(card.motion.offset() == 0 && card.dismissals == 0 && card.clicks == 0, "Returned without click or dismissal");
    }

    private static void thresholdDismisses() {
        Card card = new Card();
        card.down();
        card.move(0, -43);
        card.up(0, -80);
        check(card.motion.phase().equals("exit") && card.driver.target == -TRAVEL, "Release position crosses dismissal threshold");
        card.driver.finish();
        check(card.dismissals == 1 && card.clicks == 0, "Dismiss once without invoking the child action");
    }

    private static void movementCancelsChildButTapsStillWork() {
        Card card = new Card();
        card.down();
        check(!card.move(2, -3), "Jitter below slop stays with the child");
        card.up(2, -3);
        check(card.clicks == 1 && card.cancels == 0, "A normal tap still activates the child");
        card.down();
        card.move(0, -25);
        card.up(0, -2);
        card.driver.finish();
        check(card.clicks == 1 && card.cancels == 1, "Movement cannot turn back into a tap");
        card.down();
        card.move(30, -3);
        card.up(0, -2);
        check(card.clicks == 1 && card.cancels == 2 && card.motion.phase().equals("settled"), "Horizontal movement also cancels the tap");
        card.down();
        card.move(0, -95);
        card.route.interrupt(card::cancelPress);
        card.up(0, -95);
        card.driver.finish();
        check(card.dismissals == 0 && card.clicks == 1 && card.motion.offset() == 0, "Interrupted drag returns without swipe dismissal or click");
    }

    private static void regrabOnlyCountsTheNewTravel() {
        Card card = new Card();
        card.down();
        card.move(0, -54);
        card.up(0, -54);
        card.driver.frame.update(-48, 0);
        card.down();
        card.move(0, -54);
        check(card.motion.offset() == -102, "Drawing starts at the current rebound offset");
        card.up(0, -54);
        check(card.motion.phase().equals("return"), "The prior offset must not count toward this swipe");
        card.driver.finish();
        check(card.motion.offset() == 0 && card.dismissals == 0, "Short regrab settles without dismissal");
    }

    public static void main(String[] args) {
        followsFromBody();
        shortDragReturns();
        thresholdDismisses();
        regrabOnlyCountsTheNewTravel();
        movementCancelsChildButTapsStillWork();
        System.out.println("CardTouchRouteTest: 5 passed (follow, return, dismiss, regrab and preserve taps)");
    }
}
