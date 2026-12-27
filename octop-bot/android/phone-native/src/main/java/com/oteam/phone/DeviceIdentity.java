package com.oteam.phone;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.security.*;
import java.security.spec.ECGenParameterSpec;
import org.json.JSONObject;

/** Device signing keys never leave AndroidKeyStore. */
final class DeviceIdentity {
    private static final String ALIAS = "oteam-phone-device-v1";

    private static KeyStore store() throws Exception {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        return keys;
    }

    static void clear() throws Exception {
        store().deleteEntry(ALIAS);
    }

    static JSONObject proof(String challenge, String code, String deviceId, String name) throws Exception {
        JSONObject result = new JSONObject();
        PrivateKey key;
        if (code != null) {
            KeyPairGenerator g = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC,"AndroidKeyStore");
            g.initialize(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                .setDigests(KeyProperties.DIGEST_SHA256).build());
            KeyPair pair = g.generateKeyPair();
            key = pair.getPrivate();
            result.put("type","claim").put("code",code).put("name",name)
                .put("public_key", Wire.encode(pair.getPublic().getEncoded()));
        } else {
            key = (PrivateKey) store().getKey(ALIAS,null);
            if (key == null) throw new InvalidKeyException();
            result.put("type","authenticate").put("device_id",deviceId);
        }
        return result.put("signature", Wire.sign(key,challenge));
    }
}
