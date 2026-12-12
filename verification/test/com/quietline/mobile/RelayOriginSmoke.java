package com.quietline.mobile;

public final class RelayOriginSmoke {
    private static void reject(QuietlineRelayOrigin origin, String target) {
        try {
            origin.requireAllowed(target);
            throw new AssertionError("Unexpected authorized destination: " + target);
        } catch (IllegalArgumentException expected) {
            // This destination must never receive the relay credential.
        }
    }

    public static void main(String[] args) {
        var origin = new QuietlineRelayOrigin("https://Relay.Example/");
        if (!origin.value().equals("https://relay.example")) throw new AssertionError("Origin normalization");
        origin.requireAllowed("https://relay.example/inbox?after=1");
        origin.requireAllowed("https://relay.example:443/prekeys?peer=example");
        origin.requireAllowed("https://relay.example/inbox/ack");
        reject(origin, "http://relay.example/inbox");
        reject(origin, "https://relay.example.evil.example/inbox");
        reject(origin, "https://relay.example:444/inbox");
        reject(origin, "https://relay.example@evil.example/inbox");
        reject(origin, "https://somebody@relay.example/inbox");
        reject(origin, "https://relay.example/redirect");
        reject(origin, "https://relay.example/%69nbox");
        reject(origin, "https://relay.example/inbox#fragment");
        System.out.println("PASS: relay credentials are scoped to HTTPS origin, port, and API paths");
    }
}
