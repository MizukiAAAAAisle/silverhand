package com.silverhand.android.banner;
import java.util.*;

/** Controls race/lifecycle ownership with deliberately late driver callbacks; not a physics/render test. */
public final class BannerMotionTest {
    static class Run {
        BannerMotion.Frame frame; Runnable end; float damping, stiffness, max, target, velocity;
        boolean canceled;
    }
    static class Driver implements BannerMotion.Driver {
        final List<Run> runs = new ArrayList<>();
        public BannerMotion.Cancel start(float from,float target,float velocity,float damping,float stiffness,
                                        float min,float max,BannerMotion.Frame frame,Runnable end) {
            Run r=new Run(); r.frame=frame; r.end=end; r.velocity=velocity; r.damping=damping; r.stiffness=stiffness; r.max=max; r.target=target;
            runs.add(r); return () -> { r.canceled=true; r.end.run(); };
        }
        Run last(){return runs.get(runs.size()-1);}
    }
    static void ok(boolean condition) { if(!condition)throw new AssertionError(); }
    public static void main(String[] args) {
        Driver d=new Driver(); List<Float> positions=new ArrayList<>(); int[] closed={0};
        BannerMotion m=new BannerMotion(d,(v,p)->positions.add(v),3,900,216,false);
        m.enter(); Run entry=d.last(); ok(entry.damping==.78f && entry.stiffness==500);
        m.dragTo(-192); ok(entry.canceled); int n=positions.size(); entry.frame.update(200,0); entry.end.run();
        ok(positions.size()==n && m.offset()==-192); // Entry cannot overwrite a drag.
        m.release(false,-192,-50,()->closed[0]++); Run back=d.last(); ok(back.damping==.65f && back.stiffness==450 && back.max==36 && back.velocity==-50);
        back.frame.update(999,0); ok(m.offset()==36); // Hard 12dp visible overshoot bound.
        back.frame.update(-100,123);
        m.close(()->closed[0]++); Run exit=d.last(); ok(back.canceled && exit.damping==1 && exit.stiffness==700 && exit.velocity==123);
        back.end.run(); ok(closed[0]==0); m.close(()->closed[0]++); ok(d.last()==exit);
        m.setReduced(true); ok(exit.canceled && closed[0]==1 && m.phase().equals("hidden"));
        exit.end.run(); exit.frame.update(0,0); ok(closed[0]==1 && m.offset()==-900);
        m.dispose(); n=positions.size(); m.enter(); entry.frame.update(1,0); ok(positions.size()==n);
        Driver reduced=new Driver(); List<Float> reducedPositions=new ArrayList<>();
        BannerMotion snap=new BannerMotion(reduced,(v,p)->reducedPositions.add(v),1,200,72,true);
        snap.enter(); ok(reduced.runs.isEmpty() && snap.offset()==0 && snap.phase().equals("settled"));
        ok(reducedPositions.equals(List.of(0f))); // The initial Window frame is already on screen.
        snap.dragTo(-60); snap.release(false,-60,-50,()->closed[0]++); ok(snap.offset()==0 && reduced.runs.isEmpty());
        snap.close(()->closed[0]++); ok(closed[0]==2 && reduced.runs.isEmpty());
        Driver sw=new Driver(); BannerMotion swipe=new BannerMotion(sw,(v,p)->{},1,300,72,false);
        swipe.enter(); sw.last().end.run(); swipe.dragTo(-71); swipe.release(false,swipe.offset(),-50,()->closed[0]++); ok(swipe.phase().equals("return"));
        swipe.dragTo(-100); swipe.release(true,0,0,()->closed[0]++); ok(swipe.phase().equals("return"));
        swipe.dragTo(-72); swipe.release(false,swipe.offset(),-50,()->closed[0]++); ok(swipe.phase().equals("exit")); sw.last().end.run(); ok(closed[0]==3);
        Driver threshold = new Driver();
        BannerMotion down = new BannerMotion(threshold, (v, p) -> {}, 3, 900, 72, false);
        down.enter();
        threshold.last().end.run();
        down.dragTo(54); // 18dp input, +12dp visible
        ok(down.offset() == 36);
        down.release(false, 54, 0, () -> closed[0]++);
        ok(down.phase().equals("return"));
        threshold.last().end.run();
        down.dragTo(120); // 40dp input, the same +12dp visible
        ok(down.offset() == 36);
        down.release(false, 120, 0, () -> closed[0]++);
        if (!down.phase().equals("exit")) throw new AssertionError("40dp down must close despite the +12dp display cap");
        threshold.last().end.run();
        ok(down.offset() == 36 && closed[0] == 4);
        System.out.println("BannerMotion: ownership, reduced motion, return and exit passed");
    }
}
