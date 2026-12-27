package com.oteam.phone;

import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import java.nio.charset.StandardCharsets;
import org.json.*;

/** UI-thread state machine. Backgrounding stops network use. Reconnects never replay a command. */
final class Session implements Relay.Listener {
    interface View {
        void render();
        void note(String text);
    }
    final View view;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final SharedPreferences saved;
    private Relay link;
    boolean online, sending;
    private boolean foreground;
    String issue="", pin="", name="", notice="";
    private String device="", targetId="", targetType="";
    JSONArray targets = new JSONArray();
    JSONObject target, snapshot;
    private String read="", stream="", submission="";
    private StringBuilder parts;
    private int size, offset, retry=2000;
    private final Runnable timeout = () -> { if (link!=null) disconnected(link,"offline"); };
    private boolean refreshScheduled;
    private final Runnable refreshUi = () -> { refreshScheduled=false; renderNow(); };
    private final Runnable reload = () -> refresh();
    private final Runnable ping = new Runnable() {
        @Override public void run() {
            if (!online || link==null) return;
            try { link.send(new JSONObject().put("type","ping").put("request_id",Tasks.id())); }
            catch (Exception e) { disconnected(link,"offline"); return; }
            ui.postDelayed(this,10000);
        }
    };

    Session(View view,SharedPreferences saved) {
        this.view=view;
        this.saved=saved;
        device=saved.getString("device","");
        pin=saved.getString("pin","");
        name=saved.getString("name", android.os.Build.MODEL);
    }

    boolean paired() { return !device.isEmpty(); }
    boolean connecting() { return link!=null && !online; }
    private void renderNow() { if (foreground) view.render(); }

    void start() {
        foreground=true;
        if (paired()) reconnect();
        else renderNow();
    }

    void stop() {
        foreground=false;
        disconnect();
    }

    private void disconnect() {
        ui.removeCallbacksAndMessages(null);
        refreshScheduled=false;
        if (link!=null) link.close();
        link=null;
        online=false;
        sending=false;
        targets=new JSONArray();
        target=snapshot=null;
        stream=read=submission="";
        parts=null;
    }

    void forget(String why) {
        disconnect();
        saved.edit().clear().apply();
        device=pin=targetId=targetType="";
        issue=why;
        Relay.forgetKey();
        renderNow();
    }

    void pair(Invite invitation,String label) {
        if (paired() || link!=null) return;
        name=label;
        issue="";
        retry=2000;
        open(invitation);
        renderNow();
    }

    void reconnect() {
        if (!foreground || !paired()) return;
        disconnect();
        try { open(Invite.restore(saved.getString("route",""))); }
        catch (Exception e) { forget("配对信息不可用，请重新扫码。"); }
        renderNow();
    }

    private void open(Invite invitation) {
        link=new Relay(invitation,device,name,this);
        if (invitation.code!=null) saved.edit().putString("route",invitation.route).apply();
        arm(18000);
    }

    private void arm(int millis) {
        ui.removeCallbacks(timeout);
        ui.postDelayed(timeout,millis);
    }

    @Override public void disconnected(Relay source,String reason) {
        if (link!=source) return;
        disconnect();
        if ("key".equals(reason)) { forget("设备密钥不可用，请重新扫码。"); return; }
        issue=switch(reason) {
            case "busy" -> "连接过多，请稍后重试。";
            case "crypto","format" -> "连接校验未通过，请核对电脑版本和邀请链接。";
            default -> "无法连接，请检查手机网络，并保持电脑上的 Oteam 在线。";
        };
        if (paired()) {
            if ("busy".equals(reason)) retry=60000;
            ui.postDelayed(this::reconnect,retry+(long)(Math.random()*600));
            retry=Math.min(60000,retry*2);
        }
        renderNow();
    }

    @Override public void message(Relay source, JSONObject frame) throws Exception {
        if (source!=link) return;
        String type=frame.getString("type"), id=frame.optString("request_id");
        if ("error".equals(type)) {
            String code=frame.optString("code");
            switch (code) {
                case "invalid_pairing" -> forget("邀请已失效或已使用，请在电脑上重新生成。");
                case "revoked" -> forget("电脑已撤销授权或配对已过期，请重新扫码。");
                case "renew" -> reconnect();
                case "superseded" -> { disconnect(); issue="连接已由其他窗口接管。"; renderNow(); }
                default -> {
                    if (id.isEmpty()) { disconnected(source,"offline"); return; }
                    if (id.equals(submission)) {
                        finishCommand("电脑未受理该操作，请检查任务状态。");
                    } else if (id.equals(read) || id.equals(stream)) {
                        if (frame.optInt("status")==409 && id.equals(stream)) { refresh(); return; }
                        cancelStream();
                        snapshot=null;
                        notice="任务权限或内容已更新，请刷新，或到电脑查看。";
                        renderNow();
                    }
                }
            }
            return;
        }
        if ("claimed".equals(type) && !paired()) {
            device=frame.getString("device_id");
            pin=frame.getString("verification_code");
            if (!pin.matches("[0-9]{6}") || device.isEmpty()) throw new JSONException("claim");
            saved.edit().putString("device",device).putString("pin",pin).putString("name",name).apply();
            disconnect();
            renderNow();
            ui.postDelayed(this::reconnect,1200);
            return;
        }
        if (!paired()) return;
        if ("pending".equals(type)) {
            disconnect();
            issue="";
            renderNow();
            ui.postDelayed(this::reconnect,2400);
            return;
        }
        if ("ready".equals(type)) {
            online=true;
            retry=2000;
            issue=pin="";
            saved.edit().remove("pin").apply();
            ui.postDelayed(ping,10000);
            if (saved.contains("outstanding")) {
                JSONObject query=new JSONObject(saved.getString("outstanding","{}"));
                submission=query.getString("request_id");
                sending=true;
                link.send(query);
            }
        }
        if (!online) return;
        arm(32000);
        if ("targets".equals(type) || "ready".equals(type)) {
            targets=frame.getJSONArray("targets");
            JSONObject next=targets.optJSONObject(0);
            for (int i=0;i<targets.length();i++) {
                JSONObject row=targets.getJSONObject(i);
                if (row.getString("target_id").equals(targetId) && row.getString("target_type").equals(targetType)) next=row;
            }
            if (!Tasks.same(next,target)) select(next);
            else { target=next; renderNow(); }
            return;
        }
        if (id.isEmpty()) return;
        if ("receipt".equals(type) && id.equals(submission)) {
            JSONObject receipt=frame.optJSONObject("receipt");
            if (receipt!=null && !receipt.optString("command_id").equals(
                new JSONObject(saved.getString("outstanding","{}")).optString("command_id"))) throw new JSONException("receipt");
            if (receipt!=null && "assistant".equals(receipt.optString("target_type"))
                && "start".equals(receipt.optString("kind")) && target!=null && "assistant".equals(target.optString("target_type"))
                && target.optString("target_id").equals(receipt.optString("target_id"))) {
                targetType="thread";
                targetId=receipt.getString("run_id");
            }
            finishCommand(receipt==null ? "未查到回执，请在电脑上核对操作结果。" : "电脑已接收操作");
            return;
        }
        if (target==null || !target.optString("run_id").equals(frame.optString("run_id"))) return;
        if (id.equals(stream) && type.equals("event") && snapshot!=null) {
            if (!Tasks.delta(snapshot,frame.getJSONObject("event"))) {
                cancelStream();
                ui.postDelayed(reload,250);
            } else if (!refreshScheduled) { refreshScheduled=true; ui.postDelayed(refreshUi,200); }
            return;
        }
        if (!id.equals(read)) return;
        JSONObject data;
        if (type.equals("snapshot")) data=frame.getJSONObject("snapshot");
        else {
            if ("snapshot_begin".equals(type)) {
                size=frame.getInt("total");
                if (frame.optBoolean("oversized") || size<=0 || size>8*1024*1024) {
                    read="";
                    notice="这段记录较大，请在电脑上查看。";
                    renderNow();
                    return;
                }
                offset=0;
                parts=new StringBuilder();
            } else if ("snapshot_part".equals(type)) {
                String piece=frame.getString("data");
                if (parts==null || piece.isEmpty() || offset!=frame.getInt("offset")) throw new JSONException("offset");
                offset+=piece.getBytes(StandardCharsets.UTF_8).length;
                if (offset>size) throw new JSONException("size");
                parts.append(piece);
            } else return;
            if (offset<size) {
                link.send(Tasks.request(target,"snapshot_next",read).put("offset",offset));
                return;
            }
            data=new JSONObject(parts.toString());
        }
        if (!Tasks.same(target,data)) throw new JSONException("scope");
        parts=null;
        read="";
        snapshot=data;
        stream=Tasks.id();
        link.send(Tasks.request(target,"subscribe",stream).put("epoch",data.getLong("epoch"))
            .put("after_seq",data.getLong("through_seq")));
        renderNow();
    }

    private void cancelStream() {
        if (target!=null && !stream.isEmpty() && link!=null) {
            try { link.send(Tasks.request(target,"unsubscribe",stream)); } catch (JSONException ignored) {}
        }
        read=stream="";
        parts=null;
        ui.removeCallbacks(reload);
    }

    void select(JSONObject row) {
        cancelStream();
        target=row;
        if (row!=null) { targetId=row.optString("target_id"); targetType=row.optString("target_type"); }
        snapshot=null;
        refresh();
    }

    void refresh() {
        if (!online) return;
        cancelStream();
        notice="";
        if (target!=null && !target.optString("run_id").isEmpty()) {
            try {
                read=Tasks.id();
                link.send(Tasks.request(target,"snapshot",read));
            } catch (JSONException e) { notice="无法读取，请重新连接。"; }
        }
        renderNow();
    }

    private void finishCommand(String note) {
        submission="";
        sending=false;
        saved.edit().remove("outstanding").apply();
        view.note(note);
        refresh();
    }

    void send(JSONObject expected,JSONObject state,String kind,String text,JSONObject ticket) {
        if (sending || !online || expected!=target || state!=snapshot || !Tasks.allowed(target,snapshot,kind)
                || (ticket!=null && !Tasks.valid(ticket,snapshot))) {
            view.note("任务状态已变化，请重新核对。");
            return;
        }
        try {
            JSONObject cmd=Tasks.command(target,snapshot,kind,text,ticket);
            submission=Tasks.id();
            JSONObject query=Tasks.request(target,"lookup",submission).put("command_id",cmd.getString("command_id"));
            saved.edit().putString("outstanding",query.toString()).apply();
            sending=true;
            link.send(Tasks.request(target,"command",submission).put("command",cmd));
            String pending=submission;
            ui.postDelayed(() -> { if (pending.equals(submission)) reconnect(); },15000);
            renderNow();
        } catch (Exception e) { view.note("请求未发送，请刷新。"); }
    }
}
