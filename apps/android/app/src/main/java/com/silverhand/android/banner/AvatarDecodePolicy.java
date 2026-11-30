package com.silverhand.android.banner;

/** Web upload limit plus a separate bounded native decode budget, before allocating pixels. */
final class AvatarDecodePolicy {
    static final int MAX_BYTES = 5 * 1024 * 1024; // packages/shared/src/api/avatar.ts
    static int sample(int width, int height, int target) {
        if (width<=0 || height<=0 || width>8192 || height>8192 || (long)width*height>32_000_000 || target<1 || target>144)
            throw new IllegalArgumentException("Avatar dimensions outside decode budget");
        int sample=1;
        while (Math.max(width,height)/(sample*2)>=target) sample*=2;
        return sample;
    }
}
