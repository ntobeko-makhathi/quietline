package com.quietline.mobile;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.UUID;
import org.signal.libsignal.protocol.SignalProtocolAddress;
import org.signal.libsignal.protocol.IdentityKey;
import org.signal.libsignal.protocol.ecc.ECPublicKey;
import org.signal.libsignal.protocol.kem.KEMPublicKey;
import org.signal.libsignal.protocol.state.PreKeyBundle;

/** Test process. Snapshot files are private temporary fixtures and contain secrets. */
public final class InteropPeer {
    private static String encode(byte[] bytes) {
        return Base64.getEncoder().encodeToString(bytes);
    }
    private static byte[] decode(String value) {
        return Base64.getDecoder().decode(value);
    }

    private static void printPending(QuietlineEndpoint.Pending pending) {
        if (pending != null) System.out.println(String.join("\t", pending.id().toString(),
                pending.envelope().protocol(), pending.envelope().ciphertext()));
    }

    public static void main(String[] args) throws Exception {
        var state = Path.of(args[1]);
        var endpoint = new QuietlineEndpoint(new QuietlineEndpoint.Vault() {
            public byte[] read() throws Exception { return Files.exists(state) ? Files.readAllBytes(state) : null; }
            public void write(byte[] snapshot) throws Exception { Files.write(state, snapshot); }
        }, new SignalProtocolAddress(args[2], 1), new SignalProtocolAddress(args[3], 1));

        if (args[0].equals("bundle")) {
            var bundle = endpoint.publishableBundle();
            System.out.println(String.join("\t",
                    Integer.toString(bundle.getRegistrationId()), Integer.toString(bundle.getDeviceId()),
                    Integer.toString(bundle.getPreKeyId()), encode(bundle.getPreKey().serialize()),
                    Integer.toString(bundle.getSignedPreKeyId()), encode(bundle.getSignedPreKey().serialize()),
                    encode(bundle.getSignedPreKeySignature()), encode(bundle.getIdentityKey().serialize()),
                    Integer.toString(bundle.getKyberPreKeyId()), encode(bundle.getKyberPreKey().serialize()),
                    encode(bundle.getKyberPreKeySignature())));
        } else if (args[0].equals("establish")) {
            var bundle = args[4].split("\t");
            endpoint.establish(new PreKeyBundle(
                    Integer.parseInt(bundle[0]), Integer.parseInt(bundle[1]), Integer.parseInt(bundle[2]),
                    new ECPublicKey(decode(bundle[3])), Integer.parseInt(bundle[4]),
                    new ECPublicKey(decode(bundle[5])), decode(bundle[6]), new IdentityKey(decode(bundle[7])),
                    Integer.parseInt(bundle[8]), new KEMPublicKey(decode(bundle[9])), decode(bundle[10])));
        } else if (args[0].equals("queue")) {
            endpoint.queueText(args[4]);
            printPending(endpoint.pending());
        } else if (args[0].equals("pending")) {
            printPending(endpoint.pending());
        } else if (args[0].equals("accepted")) {
            endpoint.accepted(UUID.fromString(args[4]));
        } else if (args[0].equals("read")) {
            endpoint.queueReadReceipt(UUID.fromString(args[4]));
        } else if (args[0].equals("apply")) {
            var envelope = new QuietlineSignal.Ciphertext(args[6], args[7]);
            endpoint.applyChatEvent(Long.parseLong(args[4]),
                    new QuietlineEndpoint.Pending(UUID.fromString(args[5]), envelope));
        } else if (args[0].equals("chat")) {
            for (var item : endpoint.chat()) {
                System.out.println(String.join("\t", item.id().toString(), item.status(),
                        encode(item.text().getBytes(java.nio.charset.StandardCharsets.UTF_8))));
            }
        } else if (args[0].equals("receive")) {
            UUID id = UUID.fromString(args[5]);
            var envelope = new QuietlineSignal.Ciphertext(args[6], args[7]);
            endpoint.receiveEvent(Long.parseLong(args[4]), new QuietlineEndpoint.Pending(id, envelope));
            var event = QuietlineEvent.decode(endpoint.received().payload());
            if (event.kind() != QuietlineEvent.Kind.TEXT) throw new IllegalArgumentException("Expected a text event");
            var receipt = new QuietlineEvent(QuietlineEvent.Kind.DELIVERED, null, id);
            var outgoing = endpoint.queue(receipt.encode());
            System.out.println(String.join("\t", encode(event.text().getBytes(java.nio.charset.StandardCharsets.UTF_8)),
                    outgoing.id().toString(), outgoing.envelope().protocol(), outgoing.envelope().ciphertext()));
        } else {
            throw new IllegalArgumentException("Unknown test command");
        }
    }
}
