package com.quietline.mobile;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.UUID;
import org.signal.libsignal.protocol.SignalProtocolAddress;

public final class QuietlineEndpointSmoke {
    private static final class TestVault implements QuietlineEndpoint.Vault {
        private byte[] stored;
        private boolean fail;
        @Override public byte[] read() { return stored == null ? null : stored.clone(); }
        @Override public void write(byte[] bytes) throws IOException {
            if (fail) throw new IOException("Simulated failure before commit");
            stored = bytes.clone();
        }
    }

    private static void require(boolean valid, String detail) {
        if (!valid) throw new AssertionError(detail);
    }

    public static void main(String[] args) throws Exception {
        var a = new SignalProtocolAddress(UUID.randomUUID().toString(), 1);
        var b = new SignalProtocolAddress(UUID.randomUUID().toString(), 1);
        var av = new TestVault();
        var bv = new TestVault();
        var alice = new QuietlineEndpoint(av, a, b);
        var bob = new QuietlineEndpoint(bv, b, a);
        alice.establish(bob.publishableBundle());

        byte[] message = "Persistent Signal test".getBytes(StandardCharsets.UTF_8);
        var queued = alice.queue(message);
        alice = new QuietlineEndpoint(av, a, b);
        bob = new QuietlineEndpoint(bv, b, a);
        require(queued.equals(alice.pending()), "Reopened sender changed the queued ciphertext");

        try {
            bob.receive(1, new QuietlineEndpoint.Pending(UUID.randomUUID(), queued.envelope()));
            throw new AssertionError("Accepted a relay envelope with a substituted message ID");
        } catch (IllegalArgumentException expected) {
            require(bob.cursor() == 0, "Invalid envelope advanced the cursor");
        }
        bv.fail = true;
        try {
            bob.receive(1, queued);
            throw new AssertionError("Reported receive despite failed commit");
        } catch (IOException expected) {
            require(bob.cursor() == 0 && bob.received() == null, "Failed write changed persisted state");
        }
        bv.fail = false;
        require(bob.receive(1, queued), "Valid retry did not commit");
        bob = new QuietlineEndpoint(bv, b, a);
        require(bob.cursor() == 1 && Arrays.equals(message, bob.received().payload()), "Lost inbox after reopen");
        require(!bob.receive(1, queued), "Replay incorrectly applied again");

        bob.handled(queued.id());
        alice.accepted(queued.id());
        require(alice.pending() == null, "Acceptance failed to clear outbox");
        var reply = bob.queue("delivered".getBytes(StandardCharsets.UTF_8));
        require(reply.envelope().protocol().equals("signal"), "Restored session did not ratchet");
        require(alice.receive(2, reply), "Restored sender could not decrypt reply");
        System.out.println("PASS: reopened endpoints, exact retry, rollback, ID binding, and cursor recovery");
    }
}
