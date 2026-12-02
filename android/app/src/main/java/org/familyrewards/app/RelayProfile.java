package org.familyrewards.app;

import org.json.JSONException;
import org.json.JSONObject;

import java.net.URI;

final class RelayProfile {
    private static final String IPV4_PART = "(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])";
    static final int MAX_BYTES = 4096;
    final String server;
    final String user;
    final String origin;
    final String authority;
    final String knownHost;
    final String privateKey;
    final String contents;

    RelayProfile(String contents) throws JSONException {
        JSONObject data = new JSONObject(contents);
        server = data.getString("server");
        user = data.optString("user", "rewards-phone");
        origin = RewardsAddress.serverOrigin(data.getString("origin"));
        knownHost = data.getString("knownHost").trim();
        privateKey = data.getString("privateKey");
        if (data.getInt("version") != 1 || !server.matches(IPV4_PART + "(?:\\." + IPV4_PART + "){3}") || origin == null
                || !user.matches("rewards-(?:phone|dev-[0-9a-f]{16})")
                || !knownHost.matches(java.util.regex.Pattern.quote(server) + " ecdsa-sha2-nistp256 [A-Za-z0-9+/=]+")
                || !privateKey.startsWith("-----BEGIN EC PRIVATE KEY-----")) throw new JSONException("Invalid relay profile");
        URI url = URI.create(origin);
        authority = url.getHost() + ":" + (url.getPort() < 0 ? 443 : url.getPort());
        this.contents = contents;
    }
}
