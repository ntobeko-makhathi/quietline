package com.quietline.mobile;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Base64;
import java.util.UUID;
import org.signal.libsignal.protocol.IdentityKeyPair;
import org.signal.libsignal.protocol.SignalProtocolAddress;
import org.signal.libsignal.protocol.UntrustedIdentityException;
import org.signal.libsignal.protocol.state.impl.InMemorySignalProtocolStore;

public final class QuietlineSignalSmoke {
    private static void require(boolean condition, String reason) {
        if (!condition) throw new AssertionError(reason);
    }

    public static void main(String[] args) throws Exception {
        var aliceAddress = new SignalProtocolAddress(UUID.randomUUID().toString(), 1);
        var bobAddress = new SignalProtocolAddress(UUID.randomUUID().toString(), 1);
        var aliceStore = new InMemorySignalProtocolStore(IdentityKeyPair.generate(), 101);
        var bobStore = new InMemorySignalProtocolStore(IdentityKeyPair.generate(), 102);
        var alice = new QuietlineSignal(aliceStore, aliceAddress);
        var bob = new QuietlineSignal(bobStore, bobAddress);

        alice.establish(bobAddress, bob.createPublicBundle(1));
        var text = "Quietline JVM smoke test".getBytes(StandardCharsets.UTF_8);
        var first = alice.encrypt(bobAddress, text);
        require(first.protocol().equals("prekey"), "First send must carry a prekey message");
        require(Arrays.equals(bob.decrypt(aliceAddress, first), text), "Bob could not decrypt first send");
        require(!bobStore.containsPreKey(1), "Bob's one-time prekey was not consumed");

        for (String status : new String[] { "delivered", "read" }) {
            var receipt = status.getBytes(StandardCharsets.UTF_8);
            var reply = bob.encrypt(aliceAddress, receipt);
            require(reply.protocol().equals("signal"), "Reply did not use established session");
            var corrupted = Base64.getDecoder().decode(reply.ciphertext());
            corrupted[corrupted.length - 1] ^= 1;
            try {
                alice.decrypt(bobAddress, new QuietlineSignal.Ciphertext("signal",
                        Base64.getEncoder().encodeToString(corrupted)));
                throw new AssertionError("Accepted a tampered receipt");
            } catch (org.signal.libsignal.protocol.InvalidMessageException expected) {
                // A valid retry must still decrypt.
            }
            require(Arrays.equals(alice.decrypt(bobAddress, reply), receipt), "Receipt did not decrypt");
        }

        var impostor = new QuietlineSignal(
                new InMemorySignalProtocolStore(IdentityKeyPair.generate(), 103), bobAddress);
        try {
            alice.establish(bobAddress, impostor.createPublicBundle(2));
            throw new AssertionError("Accepted a replacement identity");
        } catch (UntrustedIdentityException expected) {
            // The pinned identity is still valid.
        }
        require(Arrays.equals(bob.decrypt(aliceAddress, alice.encrypt(bobAddress, text)), text),
                "Original session failed after identity rejection");
        System.out.println("PASS: Java libsignal prekey, ciphertext, receipts, tamper, and identity pin");
    }
}
