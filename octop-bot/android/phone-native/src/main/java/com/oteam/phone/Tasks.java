package com.oteam.phone;

import java.util.UUID;
import org.json.*;
import static java.nio.charset.StandardCharsets.UTF_8;

/** Native projection of the remote task protocol. IDs, scope and version are never inferred from text. */
final class Tasks {
    static boolean same(JSONObject a, JSONObject b) {
        if (a == null || b == null) return false;
        return !a.optString("target_id").isEmpty() && a.optString("target_id").equals(b.optString("target_id"))
            && a.optString("target_type").equals(b.optString("target_type"))
            && a.optString("run_id").equals(b.optString("run_id"));
    }

    static String id() { return UUID.randomUUID().toString(); }

    static JSONObject request(JSONObject target,String type,String id) throws JSONException {
        return new JSONObject().put("type",type).put("request_id",id)
            .put("target_type",target.getString("target_type")).put("target_id",target.getString("target_id"))
            .put("run_id",target.optString("run_id"));
    }

    private static boolean contains(JSONArray list,String action) {
        if (list!=null) for (int i=0;i<list.length();i++) if (action.equals(list.optString(i))) return true;
        return false;
    }

    static boolean allowed(JSONObject target, JSONObject snap, String action) {
        if (target==null || !contains(target.optJSONArray("capabilities"),action)) return false;
        if ("start".equals(action)) return target.optString("run_id").isEmpty();
        if (!same(target,snap) || snap.optString("run_id").isEmpty()) return false;
        if (snap.has("capabilities") && !contains(snap.optJSONArray("capabilities"),action)) return false;
        String state = snap.optString("status");
        if ("thread".equals(target.optString("target_type")) && "reply".equals(action)) return "completed".equals(state);
        if (state.matches("completed|failed|cancelled|canceled|aborted|done|stopping|stop_unconfirmed")) return false;
        if ("resume".equals(action)) return state.matches("stopped|paused") && !snap.optBoolean("review_required") && !rejected(snap);
        if ("stopped".equals(state)) return false;
        if ("stop".equals(action)) return true;
        if ("paused".equals(state)) return false;
        return !rejected(snap) || action.equals("append") || action.equals("reply");
    }

    private static boolean rejected(JSONObject snap) {
        JSONArray a = snap.optJSONArray("rejections");
        if (a!=null) for (int i=0;i<a.length();i++) {
            if (a.optJSONObject(i).optInt("requirements_version")==snap.optInt("requirements_version")) return true;
        }
        return false;
    }

    static boolean valid(JSONObject ticket,JSONObject snap) {
        long until = ticket.optLong("expires_at");
        return (until==0 || until>System.currentTimeMillis()/1000)
            && ticket.optInt("requirements_version",snap.optInt("requirements_version"))==snap.optInt("requirements_version");
    }

    static boolean delta(JSONObject snap,JSONObject e) throws JSONException {
        if (!same(snap,e) || !e.optString("kind").equals("delta") ||
            e.getLong("seq")!=snap.getLong("through_seq")+1 ||
            e.getLong("generation")!=snap.getLong("generation") ||
            e.getLong("epoch")!=snap.getLong("epoch") ||
            !e.getString("stream_id").equals(snap.getString("stream_id"))) return false;
        JSONArray messages = snap.getJSONArray("messages");
        JSONObject row = null;
        String mid = e.getString("message_id"), who = e.getString("speaker_id");
        for (int i=messages.length()-1;i>=0;i--) {
            JSONObject candidate = messages.getJSONObject(i);
            if (mid.equals(candidate.getString("message_id")) && who.equals(candidate.getString("speaker_id"))) {
                row = candidate;
                break;
            }
        }
        String text = row==null ? "" : row.getString("text");
        if (text.getBytes(UTF_8).length!=e.getInt("offset")) return false;
        if (row==null) {
            row = new JSONObject().put("message_id",mid).put("speaker_id",who);
            messages.put(row);
        }
        row.put("text",text+e.getString("delta"));
        snap.put("through_seq",e.getLong("seq")).put("status",e.getString("status"));
        return true;
    }

    static JSONObject command(JSONObject target,JSONObject snap,String kind,String text,JSONObject ticket)
        throws JSONException {
        JSONObject command = new JSONObject().put("command_id",id()).put("kind",kind)
            .put("target_type",target.getString("target_type")).put("target_id",target.getString("target_id"));
        if (!kind.equals("start")) {
            command.put("run_id",snap.getString("run_id")).put("generation",snap.getLong("generation"));
            if (!kind.equals("stop")) command.put("requirements_version",snap.getLong("requirements_version"));
        }
        if (text!=null && !text.trim().isEmpty()) command.put("text",text.trim());
        if (ticket!=null) command.put("pending_id",ticket.getString("pending_id"))
            .put("revision",ticket.getLong("revision")).put("seat_id",ticket.getString("seat_id"));
        return command;
    }
}
