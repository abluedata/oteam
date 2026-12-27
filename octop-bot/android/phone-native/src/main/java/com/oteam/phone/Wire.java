package com.oteam.phone;

import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.security.*;
import java.security.interfaces.ECPublicKey;
import java.security.spec.*;
import java.util.Arrays;
import java.util.Base64;
import javax.crypto.*;
import javax.crypto.spec.*;
import static java.nio.charset.StandardCharsets.UTF_8;

/** Interoperates with octop.infra.remote_access.cloud and the browser phone client. */
final class Wire {
    private static final ECGenParameterSpec CURVE = new ECGenParameterSpec("secp256r1");
    private final SecretKeySpec tx, rx;
    private long sent, received;

    static KeyPair ephemeral() throws GeneralSecurityException {
        KeyPairGenerator g = KeyPairGenerator.getInstance("EC");
        g.initialize(CURVE);
        return g.generateKeyPair();
    }

    static String encode(byte[] value) { return Base64.getEncoder().encodeToString(value); }

    static PublicKey publicKey(byte[] encoded) throws GeneralSecurityException {
        if (encoded.length != 65 || encoded[0] != 4) throw new InvalidKeyException();
        AlgorithmParameters params = AlgorithmParameters.getInstance("EC");
        params.init(CURVE);
        ECPoint point = new ECPoint(new BigInteger(1, Arrays.copyOfRange(encoded,1,33)),
                                    new BigInteger(1, Arrays.copyOfRange(encoded,33,65)));
        return KeyFactory.getInstance("EC").generatePublic(
            new ECPublicKeySpec(point, params.getParameterSpec(ECParameterSpec.class)));
    }

    static byte[] raw(PublicKey key) {
        ECPoint point = ((ECPublicKey) key).getW();
        byte[] out = new byte[65];
        out[0] = 4;
        fixed(point.getAffineX().toByteArray(), out, 1);
        fixed(point.getAffineY().toByteArray(), out, 33);
        return out;
    }

    private static void fixed(byte[] data, byte[] out, int offset) {
        if (data.length > 33 || (data.length == 33 && data[0] != 0)) throw new IllegalArgumentException();
        int size = Math.min(32, data.length);
        System.arraycopy(data, data.length-size, out, offset+32-size, size);
    }

    static String sign(PrivateKey key, String challenge) throws GeneralSecurityException {
        if (!challenge.matches("oteam-device-v1\\.[A-Za-z0-9_-]{43}")) throw new SignatureException();
        Signature proof = Signature.getInstance("SHA256withECDSA");
        proof.initSign(key);
        proof.update(challenge.getBytes(UTF_8));
        // AndroidKeyStore returns DER. The existing Oteam protocol uses two fixed-width integers.
        ByteBuffer der = ByteBuffer.wrap(proof.sign());
        if (der.get()!=48 || der.get()!=der.remaining()) throw new SignatureException();
        byte[] out = new byte[64];
        for (int i=0; i<2; i++) {
            if (der.get()!=2) throw new SignatureException();
            int size = der.get() & 255;
            if (size<1 || size>33 || size>der.remaining()) throw new SignatureException();
            byte[] value = new byte[size];
            der.get(value);
            fixed(value, out, i*32);
        }
        if (der.hasRemaining()) throw new SignatureException();
        return encode(out);
    }

    Wire(KeyPair local, byte[] peer, byte[] salt, boolean phone) throws GeneralSecurityException {
        if (salt.length!=32) throw new InvalidAlgorithmParameterException();
        KeyAgreement ecdh = KeyAgreement.getInstance("ECDH");
        ecdh.init(local.getPrivate());
        ecdh.doPhase(publicKey(peer), true);
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(salt, "HmacSHA256"));
        byte[] secret = ecdh.generateSecret();
        byte[] prk = mac.doFinal(secret);
        Arrays.fill(secret, (byte)0);
        mac.init(new SecretKeySpec(prk, "HmacSHA256"));
        Arrays.fill(prk, (byte)0);
        byte[] first = mac.doFinal("oteam-phone-v1\001".getBytes(UTF_8));
        mac.update(first);
        byte[] second = mac.doFinal("oteam-phone-v1\002".getBytes(UTF_8));
        tx = new SecretKeySpec(phone ? second : first, "AES");
        rx = new SecretKeySpec(phone ? first : second, "AES");
        Arrays.fill(first, (byte)0);
        Arrays.fill(second, (byte)0);
    }

    private static byte[] crypt(int mode, SecretKey key, long counter, byte[] value)
        throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        byte[] iv = ByteBuffer.allocate(12).putLong(4, counter).array();
        cipher.init(mode, key, new GCMParameterSpec(128,iv));
        return cipher.doFinal(value);
    }

    String seal(String text) throws GeneralSecurityException {
        return encode(crypt(Cipher.ENCRYPT_MODE,tx,sent++,text.getBytes(UTF_8)));
    }

    String open(String text) throws GeneralSecurityException {
        return new String(crypt(Cipher.DECRYPT_MODE,rx,received++,Base64.getDecoder().decode(text)),UTF_8);
    }
}
