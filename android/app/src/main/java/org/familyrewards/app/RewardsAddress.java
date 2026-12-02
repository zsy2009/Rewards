package org.familyrewards.app;

import java.net.URI;
import java.util.Locale;
import java.util.regex.Pattern;

final class RewardsAddress {
    private static final String RECORD_ID = "[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}";
    private static final Pattern attachmentPath = Pattern.compile("/(?:admin/|parent/)?api/activities/" + RECORD_ID + "/file");

    static URI parse(String value) {
        try {
            return URI.create(value.trim());
        } catch (IllegalArgumentException error) {
            return null;
        }
    }

    static String originOf(URI uri) {
        if (uri == null || !"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null
                || uri.getRawUserInfo() != null || uri.getPort() == 0 || uri.getPort() > 65535) return null;
        int port = uri.getPort();
        return "https://" + uri.getHost().toLowerCase(Locale.ROOT) + (port == -1 || port == 443 ? "" : ":" + port);
    }

    static String serverOrigin(String value) {
        URI uri = parse(value);
        if (uri == null || uri.getRawQuery() != null || uri.getRawFragment() != null
                || !("".equals(uri.getRawPath()) || "/".equals(uri.getRawPath()))) return null;
        return originOf(uri);
    }

    static boolean isAttachment(URI uri) {
        return uri != null && uri.getRawPath() != null && attachmentPath.matcher(uri.getRawPath()).matches()
                && uri.getRawQuery() == null && uri.getRawFragment() == null;
    }

    static String sharedLink(String value, String origin) {
        for (String word : value.split("\\s+")) {
            URI uri = parse(word);
            if (!origin.equals(originOf(uri)) || uri.getRawQuery() != null || uri.getRawFragment() == null) continue;
            String path = uri.getRawPath();
            String fragment = uri.getRawFragment();
            boolean validPath = "/parent/".equals(path) || "/child/".equals(path) || "/".equals(path);
            if (validPath && (fragment.matches("invite=[A-Za-z0-9_-]{43}") || fragment.matches("exchange=" + RECORD_ID))) {
                return origin + path + "#" + fragment;
            }
        }
        return null;
    }
}
