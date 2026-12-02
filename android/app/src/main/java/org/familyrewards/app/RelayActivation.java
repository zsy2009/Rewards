package org.familyrewards.app;

import org.json.JSONException;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

final class RelayActivation {
    static final String ASSET = "relay-activation.v1";
    private static final int NONCE_BYTES = 12;
    private static final int TAG_BYTES = 16;

    private RelayActivation() { }

    static byte[] read(InputStream input) throws IOException {
        byte[] buffer = new byte[NONCE_BYTES + RelayProfile.MAX_BYTES + TAG_BYTES + 1];
        int size = 0;
        while (size < buffer.length) {
            int count = input.read(buffer, size, buffer.length - size);
            if (count == -1) break;
            size += count;
        }
        if (size <= NONCE_BYTES + TAG_BYTES || size == buffer.length) throw new IOException("Invalid activation asset");
        return Arrays.copyOf(buffer, size);
    }

    static RelayProfile open(byte[] asset, String code) throws GeneralSecurityException, JSONException {
        String hex = code.replaceAll("[\\s-]", "");
        if (!hex.matches("[0-9A-Fa-f]{32}")) throw new IllegalArgumentException("Invalid activation code");
        byte[] key = new byte[16];
        for (int i = 0; i < key.length; i++) {
            key[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        }
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(TAG_BYTES * 8, asset, 0, NONCE_BYTES));
        byte[] profile = cipher.doFinal(asset, NONCE_BYTES, asset.length - NONCE_BYTES);
        return new RelayProfile(new String(profile, StandardCharsets.UTF_8).replaceFirst("^\uFEFF", ""));
    }
}
