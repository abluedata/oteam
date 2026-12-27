package com.oteam.phone;

import android.content.Context;
import android.graphics.*;
import android.view.View;

/** Connection illustration drawn at device resolution. */
final class DevicesGraphic extends View {
    private final Paint p=new Paint(Paint.ANTI_ALIAS_FLAG);
    DevicesGraphic(Context context) { super(context); }
    private void box(Canvas c,int color,float x,float y,float w,float h,float r) {
        p.setColor(color); c.drawRoundRect(x,y,x+w,y+h,r,r,p);
    }
    @Override protected void onDraw(Canvas c) {
        float s=Math.min(getWidth()/330f,getHeight()/165f);
        c.translate((getWidth()-330*s)/2f,(getHeight()-165*s)/2f); c.scale(s,s);
        p.setColor(0xffe8edff); c.drawCircle(161,82,81,p);
        p.setColor(0xffdce4fd); c.drawOval(35,133,297,149,p);
        box(c,0xff344890,46,32,168,98,10);
        box(c,0xffffffff,51,37,158,88,6);
        box(c,0xffedf1ff,51,37,43,88,6);
        box(c,0xff5c65ec,60,49,23,6,3);
        for (int i=0;i<4;i++) box(c,0xffc4ceee,60,65+12*i,24,4,2);
        box(c,0xffbecaf1,106,52,53,6,3);
        box(c,0xffe2e9fc,106,69,85,6,3);
        box(c,0xffe2e9fc,106,82,71,6,3);
        box(c,0xff535eeb,106,103,40,11,5);
        box(c,0xff7d93ec,32,128,196,8,4);
        box(c,0xff344890,227,50,55,91,10);
        box(c,0xffffffff,231,54,47,83,7);
        box(c,0xffb1c0f1,246,58,17,3,2);
        box(c,0xff5a64eb,237,116,35,12,5);
        box(c,0xffe9eefe,237,78,35,28,6);
        for (int i=0;i<5;i++) {
            p.setColor(0xff677bed); c.drawCircle(179+i*15,92,3,p);
        }
        p.setColor(0xff16a88b); c.drawCircle(215,92,19,p);
        p.setStrokeWidth(3.5f); p.setStrokeCap(Paint.Cap.ROUND); p.setColor(Color.WHITE);
        c.drawLine(207,92,213,98,p); c.drawLine(213,98,224,86,p);
    }
}
