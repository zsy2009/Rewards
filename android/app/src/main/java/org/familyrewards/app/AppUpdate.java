package org.familyrewards.app;

import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;

import javax.net.ssl.HttpsURLConnection;

final class AppUpdate {
    static final String CHECK_PATH = "/api/app-update";
    static final String APK_TYPE = "application/vnd.android.package-archive";
    private static final int MAX_RESPONSE = 8192;
    private static final int MAX_APK_SIZE = 128 * 1024 * 1024;

    final int versionCode;
    final String versionName;
    final String notes;
    private final int size;
    private final byte[] sha256;

    private AppUpdate(int versionCode, String versionName, String notes, int size, String sha256) {
        this.versionCode = versionCode;
        this.versionName = versionName;
        this.notes = notes;
        this.size = size;
        this.sha256 = new byte[32];
        for (int index = 0; index < this.sha256.length; index++) {
            this.sha256[index] = (byte) Integer.parseInt(sha256.substring(2 * index, 2 * index + 2), 16);
        }
    }

    String apkPath() {
        return CHECK_PATH + "/" + versionCode + "/apk";
    }

    static AppUpdate readNotice(HttpsURLConnection connection, int installedVersion) throws IOException, JSONException {
        if (connection.getResponseCode() != HttpURLConnection.HTTP_OK
                || !RewardsActivity.hasContentType(connection, "application/json")) {
            throw new IOException("Unexpected update response");
        }

        JSONObject response;
        try (InputStream input = connection.getInputStream()) {
            byte[] body = new byte[MAX_RESPONSE + 1];
            int length = 0;
            while (length < body.length) {
                int count = input.read(body, length, body.length - length);
                if (count == -1) break;
                length += count;
            }
            if (length > MAX_RESPONSE) throw new IOException("Update response too large");
            response = new JSONObject(new String(body, 0, length, StandardCharsets.UTF_8));
        }
        if (response.get("release") == JSONObject.NULL) return null;

        JSONObject release = response.getJSONObject("release");
        Object code = release.get("versionCode");
        Object size = release.get("size");
        Object name = release.get("versionName");
        Object notes = release.get("notes");
        Object hash = release.get("sha256");
        if (!(code instanceof Integer) || (int) code < 1
                || !(size instanceof Integer) || (int) size < 1 || (int) size > MAX_APK_SIZE
                || !(name instanceof String) || !((String) name).matches("[0-9][A-Za-z0-9.+_-]{0,63}")
                || !(notes instanceof String) || ((String) notes).length() > 500
                || !(hash instanceof String) || !((String) hash).matches("[0-9a-f]{64}")) {
            throw new IOException("Invalid update release");
        }
        return (int) code > installedVersion ? new AppUpdate((int) code, (String) name, (String) notes, (int) size, (String) hash) : null;
    }

    void download(HttpsURLConnection connection, File file) throws IOException, NoSuchAlgorithmException {
        if (connection.getResponseCode() != HttpURLConnection.HTTP_OK || !RewardsActivity.hasContentType(connection, APK_TYPE)) {
            throw new IOException("Unexpected APK response");
        }
        long length = connection.getContentLengthLong();
        if (length >= 0 && length != size) throw new IOException("Invalid APK size");

        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        int total = 0;
        try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(file)) {
            byte[] buffer = new byte[16384];
            for (int count; (count = input.read(buffer)) != -1; ) {
                total += count;
                if (total > size) throw new IOException("APK exceeds expected size");
                digest.update(buffer, 0, count);
                output.write(buffer, 0, count);
            }
        }
        if (total != size || !MessageDigest.isEqual(sha256, digest.digest())) throw new IOException("APK checksum mismatch");
    }

    @SuppressWarnings("deprecation")
    void verifyPackage(PackageManager manager, String packageName, File file)
            throws PackageManager.NameNotFoundException, IOException {
        PackageInfo installed = manager.getPackageInfo(packageName, PackageManager.GET_SIGNATURES);
        PackageInfo downloaded = manager.getPackageArchiveInfo(file.getAbsolutePath(), PackageManager.GET_SIGNATURES);
        if (downloaded == null || !packageName.equals(downloaded.packageName) || downloaded.versionCode != versionCode
                || versionCode <= installed.versionCode || !versionName.equals(downloaded.versionName)
                || installed.signatures == null || installed.signatures.length != 1
                || !Arrays.equals(installed.signatures, downloaded.signatures)) {
            throw new IOException("APK does not match the installed app");
        }
    }
}
