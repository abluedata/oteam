package com.oteam.phone;

import android.os.Handler;
import android.os.Looper;
import java.security.KeyPair;
import java.util.Base64;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import okhttp3.*;
import org.json.*;

/** One foreground connection. Never follow redirects or send pairing data in HTTP headers. */
final class Relay extends WebSocketListener {
    interface Listener {
        void message(Relay connection, JSONObject frame) throws Exception;
        void disconnected(Relay connection, String reason);
    }
    private static final OkHttpClient CLIENT = new OkHttpClient.Builder()
        .followRedirects(false).followSslRedirects(false)
        .connectTimeout(12,TimeUnit.SECONDS).pingInterval(20,TimeUnit.SECONDS).build();
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final Listener listener;
    private final Invite invite;
    private final String deviceId, name;
    private final WebSocket socket;
    private KeyPair ephemeral;
    private Wire wire;
    private boolean proved;
    private volatile boolean closed;

    Relay(Invite invite, String deviceId, String name, Listener listener) {
        this.invite = invite;
        this.name = name;
        this.deviceId = deviceId;
        this.listener = listener;
        Request request = new Request.Builder().url(invite.endpoint()).header("Origin",Invite.ORIGIN).build();
        socket = CLIENT.newWebSocket(request,this);
    }

    static void forgetKey() {
        IO.execute(() -> {
            try { DeviceIdentity.clear(); } catch (Exception ignored) { /* Replaced at next pairing. */ }
        });
    }

    private void emit(String kind, String body) throws Exception {
        if (!closed && !socket.send(new JSONArray().put(kind).put(body).toString()))
            throw new java.io.IOException();
    }

    @Override public void onOpen(WebSocket ws, Response response) {
        IO.execute(() -> {
            if (closed) return;
            try {
                ephemeral = Wire.ephemeral();
                emit("key",Wire.encode(Wire.raw(ephemeral.getPublic())));
            } catch (Exception e) { fail("crypto"); }
        });
    }

    @Override public void onMessage(WebSocket ws, String text) {
        IO.execute(() -> {
            if (closed) return;
            try {
                if (text.length() > 1400000) throw new JSONException("oversized");
                JSONArray envelope = new JSONArray(text);
                if (envelope.length()!=2) throw new JSONException("invalid");
                String kind = envelope.getString(0), data = envelope.getString(1);
                if (wire == null && "salt".equals(kind)) {
                    wire = new Wire(ephemeral,invite.pin, Base64.getDecoder().decode(data),true);
                    ephemeral = null;
                    return;
                }
                if (wire == null || !"sealed".equals(kind)) throw new JSONException("invalid");
                JSONObject frame = new JSONObject(wire.open(data));
                if (!proved) {
                    if (!"challenge".equals(frame.getString("type"))) throw new JSONException("challenge");
                    JSONObject proof = DeviceIdentity.proof(frame.getString("challenge"),invite.code,deviceId,name);
                    emit("sealed",wire.seal(proof.toString()));
                    proved = true;
                    return;
                }
                ui.post(() -> {
                    if (closed) return;
                    try { listener.message(this, frame); }
                    catch (Exception e) { listener.disconnected(this, "format"); }
                });
            } catch (java.security.InvalidKeyException e) { fail("key"); }
              catch (Exception e) { fail("crypto"); }
        });
    }

    void send(JSONObject frame) {
        String copy = frame.toString();
        IO.execute(() -> {
            if (closed) return;
            try { emit("sealed",wire.seal(copy)); } catch (Exception e) { fail("offline"); }
        });
    }

    void close() {
        closed = true;
        socket.close(1000,"");
        ui.postDelayed(socket::cancel,2500);
    }

    private void fail(String reason) {
        ui.post(() -> { if (!closed) listener.disconnected(this,reason); });
    }

    @Override public void onClosing(WebSocket ws, int code, String reason) {
        ws.close(1000,"");
        IO.execute(() -> fail("offline"));
    }

    @Override public void onFailure(WebSocket ws, Throwable error, Response response) {
        IO.execute(() -> fail(response != null && response.code()==429 ? "busy" : "offline"));
    }
}
