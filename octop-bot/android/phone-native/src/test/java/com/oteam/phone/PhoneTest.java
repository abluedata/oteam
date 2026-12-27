package com.oteam.phone;

import org.json.JSONObject;
import org.junit.Test;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.Signature;
import java.util.Base64;
import java.util.Arrays;
import static org.junit.Assert.*;

public class PhoneTest {
    private static final String CODE = "ABCD23456789";
    private static final String ROOM = "a".repeat(64);
    private static final String PREFIX = "https://oteam.ablue.top/phone#";

    @Test public void personalChatsUseTheGrantedActionsOnly() throws Exception {
        JSONObject assistant=new JSONObject().put("target_type","assistant").put("target_id","a")
            .put("capabilities",new org.json.JSONArray().put("start"));
        assertTrue(Tasks.allowed(assistant,null,"start"));
        JSONObject thread=new JSONObject().put("target_type","thread").put("target_id","t")
            .put("run_id","h").put("status","completed")
            .put("capabilities",new org.json.JSONArray().put("reply"));
        assertTrue(Tasks.allowed(thread,thread,"reply"));
        assertFalse(Tasks.allowed(thread,new JSONObject(thread.toString()).put("status","waiting"),"reply"));
        assertFalse(Tasks.allowed(thread,new JSONObject(thread.toString()).put("capabilities",new org.json.JSONArray()),"reply"));
    }

    @Test public void acceptsCompleteInvitationsOnly() throws Exception {
        String pin = Base64.getUrlEncoder().withoutPadding().encodeToString(Wire.raw(Wire.ephemeral().getPublic()));
        String good = PREFIX + CODE + "." + ROOM + "." + pin;
        Invite invitation = Invite.parse("  " + good + "\n");
        assertEquals(CODE, invitation.code);
        assertEquals(ROOM + "." + pin, invitation.route);
        assertEquals("wss://oteam.ablue.top/api/remote/connect/" + ROOM, invitation.endpoint());
        for (String bad : new String[]{CODE, good.replace("https:", "http:"), good.replace(".top/", ".top.invalid/"),
                good.replace("/phone#", "/phone?token="), good + ".", good.substring(0, good.length()-1),
                good.replace(pin,"A".repeat(87)),good.replace(ROOM,"zzz")}) {
            assertThrows(Exception.class, () -> Invite.parse(bad));
        }
    }

    @Test public void signingKeyProducesBrowserFormat() throws Exception {
        KeyPair key = Wire.ephemeral();
        Signature verifier = Signature.getInstance("SHA256withECDSAinP1363Format");
        verifier.initVerify(key.getPublic());
        String text = "oteam-device-v1." + "b".repeat(43);
        for (int i=0; i<128; i++) {
            byte[] signature = Base64.getDecoder().decode(Wire.sign(key.getPrivate(),text));
            assertEquals(64,signature.length);
            verifier.update(text.getBytes(StandardCharsets.UTF_8));
            assertTrue(verifier.verify(signature));
        }
        assertThrows(Exception.class, () -> Wire.sign(key.getPrivate(),"invalid"));
    }

    @Test public void protectedMessagesRoundTripInOrder() throws Exception {
        KeyPair phone = Wire.ephemeral(), desktop = Wire.ephemeral();
        byte[] salt = new byte[32];
        Arrays.fill(salt, (byte)0xab);
        Wire sender = new Wire(phone, Wire.raw(desktop.getPublic()), salt, true);
        Wire receiver = new Wire(desktop, Wire.raw(phone.getPublic()), salt, false);
        String message = new JSONObject().put("type", "任务测试").toString();
        String payload = sender.seal(message);
        assertFalse(payload.contains("任务"));
        assertEquals(message,receiver.open(payload));
        assertEquals("ack",sender.open(receiver.seal("ack")));
        assertEquals(message,receiver.open(sender.seal(message)));
        assertThrows(Exception.class, () -> receiver.open(payload));
    }

    @Test public void streamRequiresCorrectScopeCursorAndUtf8ByteLength() throws Exception {
        JSONObject base = new JSONObject().put("target_type","team_task").put("target_id","a")
            .put("run_id","b").put("generation",1).put("epoch",1).put("stream_id","c").put("status","running");
        JSONObject snap = new JSONObject(base.toString()).put("messages",new org.json.JSONArray()).put("through_seq",0);
        JSONObject e = new JSONObject(base.toString()).put("message_id","m").put("speaker_id","s")
            .put("seq",1).put("kind","delta").put("offset",0).put("delta","中文");
        assertTrue(Tasks.delta(snap,e));
        assertFalse(Tasks.delta(snap,e.put("offset",2).put("seq",2)));
        assertFalse(Tasks.delta(snap,e.put("offset",6).put("seq",3)));
        assertFalse(Tasks.delta(snap,e.put("seq",2).put("target_id","d")));
        assertTrue(Tasks.delta(snap,e.put("target_id","a").put("delta","OK")));
        assertEquals("中文OK",snap.getJSONArray("messages").getJSONObject(0).getString("text"));
        assertEquals(2,snap.getInt("through_seq"));
    }

    @Test public void controlsNeedBothGrantsAndAnActiveRun() throws Exception {
        JSONObject target = new JSONObject("{target_type:team_task,target_id:a,run_id:b,capabilities:[stop,pause]}");
        JSONObject snap = new JSONObject(target.toString()).put("status","waiting")
            .put("capabilities",new org.json.JSONArray().put("stop").put("append"));
        assertTrue(Tasks.allowed(target,snap,"stop"));
        assertFalse(Tasks.allowed(target,snap,"pause"));
        assertFalse(Tasks.allowed(target,snap,"append"));
        assertFalse(Tasks.allowed(target,snap.put("run_id","d"),"stop"));
        assertFalse(Tasks.allowed(target,snap.put("run_id","b").put("status","stopped"),"stop"));
    }
}
