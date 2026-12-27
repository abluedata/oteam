package com.oteam.phone;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.*;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.content.res.ColorStateList;
import android.net.Uri;
import android.os.*;
import android.text.InputFilter;
import android.text.InputType;
import android.view.*;
import android.widget.*;
import com.journeyapps.barcodescanner.ScanOptions;
import org.json.*;
import static android.view.ViewGroup.LayoutParams.*;

public final class MainActivity extends Activity implements Session.View {
    static final int INK=0xff17223d, GRAY=0xff55647d, BLUE=0xff4254df, TINT=0xffedf0ff,
        PAPER=Color.WHITE, LINE=0xffdde4f0, RED=0xffb42644, GREEN=0xff087861;
    private Session session;
    private LinearLayout body;
    private ScrollView scroll;
    private AlertDialog prompt;
    private String incoming;
    private String pageId="";
    private String label="";
    private boolean started;

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        session=new Session(this,getSharedPreferences("phone",MODE_PRIVATE));
        label=session.name;
        scroll=new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setVerticalScrollBarEnabled(false);
        if (Build.VERSION.SDK_INT>=30) getWindow().setDecorFitsSystemWindows(false);
        scroll.setOnApplyWindowInsetsListener((v,insets) -> {
            int side=Math.max(dp(22),(getResources().getDisplayMetrics().widthPixels-dp(530))/2);
            if (Build.VERSION.SDK_INT>=30) {
                Insets bars=insets.getInsets(WindowInsets.Type.systemBars()|WindowInsets.Type.displayCutout()|WindowInsets.Type.ime());
                v.setPadding(side+bars.left,dp(18)+bars.top,side+bars.right,dp(26)+bars.bottom);
            } else v.setPadding(side,dp(18),side,dp(26));
            return insets;
        });
        body=new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        scroll.addView(body,new ScrollView.LayoutParams(MATCH_PARENT,WRAP_CONTENT));
        setContentView(scroll);
        acceptIntent(getIntent());
    }

    private void acceptIntent(Intent intent) {
        Uri uri=intent.getData();
        if (uri!=null && Intent.ACTION_VIEW.equals(intent.getAction()) && uri.getFragment()!=null) {
            incoming=uri.toString();
            intent.setData(null);
            if (started) offerIncoming();
        }
    }
    @Override protected void onNewIntent(Intent intent) { super.onNewIntent(intent); acceptIntent(intent); }
    @Override protected void onStart() {
        super.onStart();
        started=true;
        session.start();
        offerIncoming();
    }
    @Override protected void onStop() {
        started=false;
        session.stop();
        if (prompt!=null) prompt.dismiss();
        body.removeAllViews();
        super.onStop();
    }
    private void offerIncoming() {
        if (incoming==null) return;
        String value=incoming;
        incoming=null;
        if (session.paired() || session.connecting()) {
            note("已有配对。更换电脑前，请先在设备设置中解除配对。");
            return;
        }
        try { confirmInvite(Invite.parse(value)); }
        catch (Exception e) { note("请使用电脑「手机管理」生成的完整邀请链接。"); }
    }
    @Override public void note(String text) { Toast.makeText(this,text,Toast.LENGTH_LONG).show(); }
    private int dp(float n) { return Math.round(n*getResources().getDisplayMetrics().density); }
    private GradientDrawable box(int color, int radius, boolean outline) {
        GradientDrawable d=new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(dp(radius));
        if (outline) d.setStroke(dp(1),LINE);
        return d;
    }
    private <T extends View> T add(LinearLayout parent,T v,int top,int height) {
        LinearLayout.LayoutParams p=new LinearLayout.LayoutParams(MATCH_PARENT,height<0 ? height : dp(height));
        p.topMargin=dp(top);
        parent.addView(v,p);
        return v;
    }
    private TextView text(LinearLayout parent,String value,int size,int color,boolean bold,int top) {
        TextView v=add(parent,new TextView(this),top,WRAP_CONTENT);
        v.setText(value); v.setTextSize(size); v.setTextColor(color);
        v.setLineSpacing(dp(3),1);
        if (bold) v.setTypeface(Typeface.DEFAULT_BOLD);
        return v;
    }
    private TextView center(String value,int size,int color,boolean bold,int top) {
        TextView t=text(body,value,size,color,bold,top); t.setGravity(Gravity.CENTER); return t;
    }
    private LinearLayout card() {
        LinearLayout c=add(body,new LinearLayout(this),14,WRAP_CONTENT);
        c.setBackground(box(PAPER,18,true));
        c.setOrientation(LinearLayout.VERTICAL);
        c.setPadding(dp(18),dp(17),dp(18),dp(17));
        return c;
    }
    private Button button(LinearLayout parent,String title,int color,int top,Runnable action) {
        Button b=add(parent,new Button(this),top,WRAP_CONTENT);
        b.setMinimumHeight(dp(50));
        b.setMinHeight(dp(50));
        b.setPadding(dp(14),dp(10),dp(14),dp(10));
        b.setStateListAnimator(null);
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(0x20000044),
            box(color,14,color==PAPER),null));
        b.setTextColor(color==BLUE ? PAPER : color==0xffffeef2 ? RED : BLUE);
        b.setAllCaps(false); b.setTextSize(16); b.setTypeface(Typeface.DEFAULT_BOLD); b.setText(title);
        b.setOnClickListener(v->action.run());
        return b;
    }
    private void header() {
        LinearLayout row=add(body,new LinearLayout(this),0,46);
        row.setGravity(Gravity.CENTER_VERTICAL);
        ImageView image=new ImageView(this); image.setImageResource(R.drawable.brand);
        row.addView(image,dp(34),dp(34));
        TextView title=text(row,"Oteam",22,INK,true,0);
        title.setPadding(dp(9),0,0,0);
        title.setLayoutParams(new LinearLayout.LayoutParams(0,WRAP_CONTENT,1));
        if (session.paired()) {
            TextView state=text(row,session.online ? "●  已连接" : "设备设置",14,session.online?GREEN:BLUE,true,0);
            state.setBackground(box(session.online?0xffdff6ef:TINT,26,false));
            state.setPadding(dp(14),dp(9),dp(14),dp(9));
            state.setLayoutParams(new LinearLayout.LayoutParams(WRAP_CONTENT,WRAP_CONTENT));
            state.setOnClickListener(v->deviceDialog());
        }
    }
    @Override public void render() {
        if (!started) return;
        if (!session.online && !session.paired() && pageId.equals("paired") && prompt!=null) prompt.dismiss();
        String next=session.online && session.target!=null ? session.target.optString("target_id") :
            session.paired() ? "paired" : "start";
        int pos=pageId.equals(next)?scroll.getScrollY():0;
        pageId=next;
        body.removeAllViews();
        header();
        if (session.online) tasks();
        else if (session.paired()) waiting();
        else welcome();
        scroll.post(()->scroll.scrollTo(0,pos));
    }

    private void welcome() {
        add(body,new DevicesGraphic(this),22,165);
        center("连接你的电脑",28,INK,true,14);
        center("在手机上查看进度、补充要求和控制任务",15,GRAY,false,10);
        if (!session.issue.isEmpty()) center(session.issue,14,RED,false,14);
        if (session.connecting()) {
            center("正在建立加密连接…",16,BLUE,true,32);
            button(body,"取消连接",PAPER,14,()->session.forget(""));
            return;
        }
        button(body,"扫描电脑二维码",BLUE,30,this::scan);
        button(body,"粘贴邀请链接",PAPER,12,this::paste);
        LinearLayout help=card();
        text(help,"在哪里找到二维码？",15,INK,true,0);
        text(help,"在电脑打开任务的「查看进度与控制」，进入「手机管理」，允许跨网连接，生成一次性邀请码。",14,GRAY,false,7);
        center("端到端加密  ·  同步会话、助手与任务",13,GRAY,false,22);
        center("Oteam 互联  1.0.0",12,GRAY,false,8);
    }

    private void scan() {
        if (checkSelfPermission(Manifest.permission.CAMERA)!=PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.CAMERA},10);
            return;
        }
        Intent intent=new ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            .setOrientationLocked(false).setBeepEnabled(false).setBarcodeImageEnabled(false)
            .setPrompt("请扫描 Oteam 电脑端「手机管理」中的二维码").createScanIntent(this);
        startActivityForResult(intent,11);
    }

    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] results) {
        super.onRequestPermissionsResult(code,permissions,results);
        if (code==10 && results.length>0 && results[0]==PackageManager.PERMISSION_GRANTED) scan();
        else note("相机未授权，仍可粘贴完整邀请链接。");
    }
    @Override protected void onActivityResult(int request,int result,Intent data) {
        super.onActivityResult(request,result,data);
        if (request==11 && result==RESULT_OK && data!=null) {
            incoming=data.getStringExtra("SCAN_RESULT");
            if (started) offerIncoming();
        }
    }
    private void show(AlertDialog dialog) {
        if (prompt!=null) prompt.dismiss();
        prompt=dialog;
        dialog.show();
    }

    private EditText field(String hint,String value,int limit) {
        EditText e=new EditText(this);
        e.setTextSize(16); e.setTextColor(INK); e.setHint(hint); e.setHintTextColor(GRAY);
        e.setSingleLine(limit<=64);
        e.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        e.setSaveEnabled(false);
        e.setFilters(new InputFilter[]{new InputFilter.LengthFilter(limit)});
        e.setText(value); e.setSelection(value.length());
        return e;
    }

    private void paste() {
        EditText e=field("https://oteam.ablue.top/phone#…","",512);
        e.setMaxLines(5);
        e.setInputType(InputType.TYPE_CLASS_TEXT|InputType.TYPE_TEXT_VARIATION_URI|InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        AlertDialog dialog=new AlertDialog.Builder(this).setTitle("粘贴邀请链接")
            .setMessage("请从电脑「手机管理」复制完整的一次性邀请链接。")
            .setView(form(e))
            .setNegativeButton("取消",null).setPositiveButton("下一步",null).create();
        show(dialog);
        dialog.getButton(DialogInterface.BUTTON_POSITIVE).setOnClickListener(v->{
            try { confirmInvite(Invite.parse(e.getText().toString())); }
            catch (Exception ex) { e.setError("链接不完整，请重新复制。"); }
        });
    }
    private void confirmInvite(Invite invite) {
        EditText e=field("设备名称",label.length()>64 ? label.substring(0,64) : label,64);
        AlertDialog dialog=new AlertDialog.Builder(this).setTitle("请求配对")
            .setMessage("仅连接你信任的电脑。请确认下方设备名称，稍后在电脑上核对校验码。")
            .setView(form(e))
            .setNegativeButton("取消",null).setPositiveButton("请求配对",null).create();
        show(dialog);
        dialog.getButton(DialogInterface.BUTTON_POSITIVE).setOnClickListener(v->{
            label=e.getText().toString().trim();
            if (label.isEmpty()) { e.setError("请填写设备名称"); return; }
            dialog.dismiss();
            session.pair(invite,label);
        });
    }

    private void waiting() {
        add(body,new DevicesGraphic(this),32,140);
        if (!session.pin.isEmpty()) {
            center("请在电脑上确认",25,INK,true,22);
            TextView code=center(session.pin,38,BLUE,true,22);
            code.setLetterSpacing(0.12f);
            code.setBackground(box(TINT,20,false)); code.setPadding(0,dp(18),0,dp(18));
            center("请核对两端的 6 位校验码和设备名称。\n确认任务范围后，在电脑上点「允许连接」。",15,GRAY,false,20);
            if (!session.issue.isEmpty()) center(session.issue,14,RED,false,16);
            button(body,"取消配对",PAPER,26,()->session.forget("请在电脑上取消未完成的邀请。"));
        } else {
            center(session.issue.isEmpty()?"正在连接电脑":"等待电脑上线",26,INK,true,20);
            center(session.issue.isEmpty()?"正在验证设备身份…":session.issue,15,GRAY,false,14);
            if (!session.issue.isEmpty()) button(body,"重新连接",BLUE,28,session::reconnect);
            button(body,"设备设置",PAPER,12,this::deviceDialog);
        }
    }

    private void deviceDialog() {
        AlertDialog dialog=new AlertDialog.Builder(this).setTitle("设备设置")
            .setMessage(session.name+"\n"+Invite.ORIGIN+"\n\n解除配对会清除此手机的本地密钥。请同时在电脑「手机管理」里撤销授权。")
            .setNegativeButton("返回",null).setPositiveButton("解除配对",(d,i)->session.forget("已清除本机配对。")).create();
        show(dialog);
    }
    private LinearLayout form(EditText field) {
        LinearLayout content=new LinearLayout(this);
        content.setPadding(dp(22),dp(10),dp(22),0);
        content.addView(field,MATCH_PARENT,WRAP_CONTENT);
        return content;
    }
    private static String status(String code) {
        return switch (code) {
            case "waiting","waiting_approval" -> "待确认";
            case "accepted","claimed" -> "已接收";
            case "running" -> "执行中";
            case "completed","succeeded","done" -> "已完成";
            case "stopping" -> "正在停止";
            case "stop_unconfirmed" -> "停止未确认";
            case "stopped" -> "已停止";
            case "paused" -> "已暂停";
            case "failed" -> "执行失败";
            case "canceled","cancelled" -> "已取消";
            case "idle" -> "等待开始";
            default -> code;
        };
    }

    private void tasks() {
        if (session.target==null) {
            center("暂无可见内容",24,INK,true,90);
            center("请在电脑上核对这台设备的授权范围。",15,GRAY,false,14);
            button(body,"设备设置",PAPER,24,this::deviceDialog);
            return;
        }
        JSONObject t=session.target, s=session.snapshot;
        if (session.targets.length()>1)
            button(body,"会话、助手与任务  ·  "+session.targets.length()+" 项",PAPER,16,this::choose);
        text(body,t.optString("title","已授权任务"),25,INK,true,24);
        text(body,status((s==null?t:s).optString("status"))+"   ·   "+(session.sending?"正在核对回执":"端到端加密"),14,BLUE,true,9);
        if (!session.notice.isEmpty()) text(body,session.notice,15,RED,false,18);
        if (s==null) {
            if (Tasks.allowed(t,null,"start")) action(body,"start","assistant".equals(t.optString("target_type"))?"发送并新建会话":"开始任务",null);
            else if (session.notice.isEmpty())
                text(body,t.optString("run_id").isEmpty()?"暂无执行记录":"正在同步任务…",16,GRAY,false,22);
        } else {
            action(body,"stop","叫停",null);
            JSONArray pending=s.optJSONArray("pending");
            for (int i=0;pending!=null && i<Math.min(20,pending.length());i++) {
                JSONObject ticket=pending.optJSONObject(i);
                String kind=ticket.optString("kind");
                String op=switch(kind) {
                    case "prototype" -> "confirm_prototype";
                    case "decision" -> "confirm_decision";
                    case "execution" -> "authorize_execution";
                    case "delivery" -> "accept_delivery";
                    default -> "";
                };
                String title=switch(kind) {
                    case "prototype" -> "确认原型";
                    case "decision" -> "确认业务决策";
                    case "execution" -> "授权执行";
                    case "delivery" -> "验收交付";
                    default -> "待处理";
                };
                LinearLayout c=card();
                text(c,title+"  ·  版本 "+ticket.optInt("revision"),15,BLUE,true,0);
                text(c,ticket.optString("summary"),16,INK,false,9);
                if (!op.isEmpty() && Tasks.valid(ticket,s) && Tasks.allowed(t,s,op)) {
                    action(c,op,title,ticket);
                    action(c,"reject","拒绝",ticket);
                } else if (!Tasks.valid(ticket,s)) text(c,"此项已过期，请刷新。",14,GRAY,false,10);
            }
            JSONArray messages=s.optJSONArray("messages");
            if (messages!=null) {
                if (messages.length()>60) text(body,"仅显示最近 60 条消息",14,GRAY,false,12);
                for (int i=Math.max(0,messages.length()-60);i<messages.length();i++) {
                    JSONObject msg=messages.optJSONObject(i);
                    String who=msg.optString("speaker_id");
                    String speaker=switch(who) {
                        case "main" -> "小 O";
                        case "ai-planner" -> "方案规划";
                        case "ai-executor" -> "交付执行";
                        case "ai-checker" -> "质量复核";
                        default -> who.startsWith("user:")?"发起人":who;
                    };
                    LinearLayout c=card();
                    text(c,speaker,14,GRAY,true,0);
                    String content=msg.optString("text");
                    if (content.length()>12000) content=content.substring(0,12000)+"…\n完整内容请在电脑上查看。";
                    text(c,content,16,INK,false,7).setTextIsSelectable(true);
                }
            }
            JSONArray appends=s.optJSONArray("appends");
            for (int i=appends==null ? -1 : Math.max(0,appends.length()-20);i>=0 && i<appends.length();i++) {
                LinearLayout c=card();
                text(c,"追加要求",14,GRAY,true,0);
                text(c,appends.optJSONObject(i).optString("text"),15,INK,false,7);
            }
            if (s.optBoolean("review_required")) text(body,"请先在电脑上核对变更，再恢复任务。",15,GRAY,false,18);
            action(body,"append","追加要求",null);
            action(body,"reply","回复",null);
            action(body,"pause","暂停",null);
            action(body,"resume","恢复",null);
        }
        button(body,"刷新列表",PAPER,18,session::refresh);
        button(body,"设备设置",TINT,10,this::deviceDialog);
    }
    private void choose() {
        String[] items=new String[session.targets.length()];
        for (int i=0;i<items.length;i++) {
            JSONObject item=session.targets.optJSONObject(i);
            String label=switch(item.optString("target_type")) {
                case "assistant" -> "助手 · 新会话";
                case "thread" -> "会话";
                case "group" -> "群聊";
                default -> "任务";
            };
            items[i]=label+"  ·  "+item.optString("title");
        }
        JSONArray options=session.targets;
        show(new AlertDialog.Builder(this).setTitle("会话、助手与任务").setItems(items,(d,i)->{
            if (options!=session.targets) { note("列表有更新，请重新选择。"); return; }
            session.select(options.optJSONObject(i));
        }).create());
    }
    private void action(LinearLayout where,String kind,String title,JSONObject ticket) {
        JSONObject target=session.target, snapshot=session.snapshot;
        if (!Tasks.allowed(target,snapshot,kind)) return;
        boolean writing=kind.matches("start|append|reply");
        boolean danger=kind.matches("reject|stop");
        Button b=button(where,title,danger?0xffffeef2:BLUE,12,()->{
            String detail=switch(kind) {
                case "stop" -> "将请求电脑停止当前任务，请等待电脑确认。";
                case "reject" -> "拒绝后，本版无法继续。需要发起人追加修订要求，再次提交。";
                case "confirm_prototype" -> "确认后将继续依赖当前原型的后续步骤。";
                case "confirm_decision" -> "确认当前版本的业务规则，执行权限仍需另行授权。";
                case "authorize_execution" -> "电脑将按此项范围执行。请先核对任务和授权内容。";
                case "accept_delivery" -> "确认验收当前版本的交付内容。";
                case "resume" -> "电脑将按最新要求继续当前任务。";
                case "pause" -> "电脑将暂停当前任务。";
                default -> "内容将发送到已配对的电脑。";
            };
            if (ticket!=null) detail+="\n\n"+ticket.optString("summary");
            AlertDialog.Builder builder=new AlertDialog.Builder(this).setTitle(title)
                .setMessage(target.optString("title")+"\n"+detail)
                .setNegativeButton("取消",null).setPositiveButton(writing?"发送":"确认"+title.replaceFirst("^确认",""),null);
            EditText e=writing?field("输入内容","",8000):null;
            if (e!=null) { e.setMaxLines(6); builder.setView(form(e)); }
            AlertDialog dialog=builder.create();
            show(dialog);
            dialog.getButton(DialogInterface.BUTTON_POSITIVE).setOnClickListener(v->{
                String value=e==null?null:e.getText().toString().trim();
                if (value!=null && value.isEmpty()) { e.setError("请先输入内容"); return; }
                dialog.dismiss();
                session.send(target,snapshot,kind,value,ticket);
            });
        });
        b.setEnabled(!session.sending);
        if (session.sending) b.setAlpha(0.55f);
    }
}
