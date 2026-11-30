package com.silverhand.android.banner;
public final class AvatarDecodePolicyTest {
    static void ok(boolean x){if(!x)throw new AssertionError();}
    public static void main(String[]args){
        for(int edge:new int[]{36,128,2048,4096}) {int s=AvatarDecodePolicy.sample(edge,edge,108);ok(s>0&&(s&(s-1))==0&&edge/s<=216);}
        for(int[] dims:new int[][]{{0,12},{9000,12},{8192,8192},{-1,1}}){try{AvatarDecodePolicy.sample(dims[0],dims[1],108);throw new AssertionError();}catch(IllegalArgumentException expected){}}
        ok(AvatarDecodePolicy.MAX_BYTES==5*1024*1024);
        System.out.println("Avatar decode budget: sample bounds, dimension bombs and web byte limit passed");
    }
}
