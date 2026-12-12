package com.quietline.mobile;

import java.net.URI;
import java.util.Locale;

/** Restricts credential-bearing requests to the configured relay and API routes. */
public final class QuietlineRelayOrigin {
    private final URI origin;

    public QuietlineRelayOrigin(String value) {
        URI uri = URI.create(value);
        if (!isHttps(uri) || uri.getRawQuery() != null || uri.getRawFragment() != null
                || !(uri.getRawPath().isEmpty() || uri.getRawPath().equals("/"))) {
            throw new IllegalArgumentException("Use the root HTTPS relay URL");
        }
        origin = URI.create("https://" + uri.getRawAuthority().toLowerCase(Locale.ROOT));
    }

    private static boolean isHttps(URI uri) {
        return "https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null
                && uri.getRawUserInfo() == null && (uri.getPort() == -1 || (uri.getPort() > 0 && uri.getPort() <= 65535));
    }

    private static int port(URI uri) {
        return uri.getPort() < 0 ? 443 : uri.getPort();
    }

    private static boolean isRelayRoute(String path) {
        return "/prekeys".equals(path) || "/envelopes".equals(path)
                || "/typing".equals(path) || "/inbox".equals(path) || "/inbox/ack".equals(path);
    }

    public URI requireAllowed(String destination) {
        URI target = URI.create(destination);
        if (!isHttps(target) || !origin.getHost().equalsIgnoreCase(target.getHost())
                || port(origin) != port(target) || target.getRawFragment() != null
                || !isRelayRoute(target.getRawPath())) {
            throw new IllegalArgumentException("Request outside the paired relay");
        }
        return target;
    }

    public String value() {
        return origin.toString();
    }
}
