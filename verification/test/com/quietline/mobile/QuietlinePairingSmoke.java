package com.quietline.mobile;

import java.util.UUID;
import org.signal.libsignal.protocol.SignalProtocolAddress;

public final class QuietlinePairingSmoke {
    private static final class TestVault implements QuietlineEndpoint.Vault {
        byte[] snapshot;
        public byte[] read() { return snapshot == null ? null : snapshot.clone(); }
        public void write(byte[] bytes) { snapshot = bytes.clone(); }
    }

    private static void require(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    public static void main(String[] args) throws Exception {
        var aliceAddress = new SignalProtocolAddress(UUID.randomUUID().toString(), 1);
        var bobAddress = new SignalProtocolAddress(UUID.randomUUID().toString(), 1);
        var aliceVault = new TestVault();
        var bobVault = new TestVault();
        var alice = new QuietlineEndpoint(aliceVault, aliceAddress, bobAddress);
        var bob = new QuietlineEndpoint(bobVault, bobAddress, aliceAddress);
        var aliceBundle = alice.publishableBundle();
        var bobBundle = bob.publishableBundle();
        String aNumber = alice.safetyNumber(bobBundle.getIdentityKey());
        String bNumber = bob.safetyNumber(aliceBundle.getIdentityKey());
        require(aNumber.matches("[0-9]{60}") && aNumber.equals(bNumber), "Safety numbers did not match");
        require(!alice.peerVerified() && !bob.peerVerified(), "Preview incorrectly verified the peer");
        var fake = new QuietlineEndpoint(new TestVault(), bobAddress, aliceAddress).publishableBundle();
        try {
            alice.confirmPeer(fake, aNumber, true);
            throw new AssertionError("Original safety number accepted a substituted bundle");
        } catch (IllegalArgumentException expected) {
            require(!alice.peerVerified(), "Rejected bundle changed verification state");
        }

        alice.confirmPeer(bobBundle, aNumber, true);
        bob.confirmPeer(aliceBundle, bNumber, false);
        alice = new QuietlineEndpoint(aliceVault, aliceAddress, bobAddress);
        bob = new QuietlineEndpoint(bobVault, bobAddress, aliceAddress);
        require(alice.peerVerified() && bob.peerVerified(), "Verification state did not survive reopen");
        String substituted = alice.safetyNumber(fake.getIdentityKey());
        try {
            alice.confirmPeer(fake, substituted, true);
            throw new AssertionError("An already pinned identity was replaced");
        } catch (IllegalStateException expected) {
            require(alice.peerVerified(), "Replacement attempt damaged the pinned state");
        }

        alice.queueText("Verified pair");
        require(bob.applyChatEvent(1, alice.pending()), "Verified peer failed to accept first message");
        require("Verified pair".equals(bob.chat().get(0).text()), "Verified message was not readable");
        require(alice.applyChatEvent(2, bob.pending()), "Verified delivery receipt failed");
        System.out.println("PASS: mutual safety number, substitution rejection, restart, and verified first send");
    }
}
