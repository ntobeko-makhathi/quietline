package com.quietline.mobile;

import java.io.*;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.UUID;
import java.util.ArrayList;
import java.util.List;
import org.signal.libsignal.protocol.IdentityKeyPair;
import org.signal.libsignal.protocol.IdentityKey;
import org.signal.libsignal.protocol.fingerprint.NumericFingerprintGenerator;
import org.signal.libsignal.protocol.SignalProtocolAddress;
import org.signal.libsignal.protocol.state.PreKeyBundle;

/** One fixed peer with a bounded, single-message development outbox. */
public final class QuietlineEndpoint {
    public interface Vault {
        byte[] read() throws Exception;
        void write(byte[] snapshot) throws Exception;
    }

    public record Pending(UUID id, QuietlineSignal.Ciphertext envelope) {}
    // Persist this authenticated event before acknowledging that it was handled.
    public record Received(UUID id, byte[] payload) {
        public Received { payload = payload.clone(); }
        @Override public byte[] payload() { return payload.clone(); }
    }

    public record ChatMessage(UUID id, boolean outgoing, String text, String status) {}
    private static final int VERSION = 3;
    private static final int OUTBOX_LIMIT = 64;
    private static final int CHAT_LIMIT = 128;
    private final Vault vault;
    private final SignalProtocolAddress local;
    private final SignalProtocolAddress peer;

    private static final class State {
        QuietlineProtocolStore store;
        int nextPreKey = 1;
        long cursor;
        boolean verified;
        final List<Pending> pending = new ArrayList<>();
        final List<ChatMessage> chat = new ArrayList<>();
        Received received;
    }

    public QuietlineEndpoint(Vault vault, SignalProtocolAddress local, SignalProtocolAddress peer) {
        this.vault = vault;
        this.local = local;
        this.peer = peer;
    }

    private State load() throws Exception {
        byte[] stored = vault.read();
        var state = new State();
        if (stored == null) {
            state.store = new QuietlineProtocolStore(IdentityKeyPair.generate(),
                    new SecureRandom().nextInt(16383) + 1, peer);
            return state;
        }
        if (stored.length > 8_388_608) throw new IOException("Endpoint snapshot too large");
        try (var in = new DataInputStream(new ByteArrayInputStream(stored))) {
            int version = in.readInt();
            if ((version < 1 || version > VERSION) || !in.readUTF().equals(local.toString())
                    || !in.readUTF().equals(peer.toString())) {
                throw new IOException("Endpoint snapshot does not belong to this pair");
            }
            state.nextPreKey = in.readInt();
            state.cursor = in.readLong();
            state.verified = version >= 3 && in.readBoolean();
            int queued = version == 1 ? (in.readBoolean() ? 1 : 0) : in.readInt();
            if (queued < 0 || queued > OUTBOX_LIMIT) throw new IOException("Invalid outbox count");
            for (int i = 0; i < queued; i++) {
                state.pending.add(new Pending(UUID.fromString(in.readUTF()),
                        new QuietlineSignal.Ciphertext(in.readUTF(), in.readUTF())));
            }
            if (in.readBoolean()) {
                state.received = new Received(UUID.fromString(in.readUTF()), QuietlineProtocolStore.blob(in));
            }
            if (version >= 2) {
                int count = in.readInt();
                if (count < 0 || count > CHAT_LIMIT) throw new IOException("Invalid chat count");
                for (int i = 0; i < count; i++) {
                    state.chat.add(new ChatMessage(UUID.fromString(in.readUTF()), in.readBoolean(),
                            in.readUTF(), in.readUTF()));
                }
            }
            state.store = QuietlineProtocolStore.read(in, peer);
            if (in.read() != -1) throw new IOException("Unexpected endpoint data");
            return state;
        }
    }

    private void commit(State state) throws Exception {
        var bytes = new ByteArrayOutputStream();
        try (var out = new DataOutputStream(bytes)) {
            out.writeInt(VERSION);
            out.writeUTF(local.toString());
            out.writeUTF(peer.toString());
            out.writeInt(state.nextPreKey);
            out.writeLong(state.cursor);
            out.writeBoolean(state.verified);
            out.writeInt(state.pending.size());
            for (Pending pending : state.pending) {
                out.writeUTF(pending.id().toString());
                out.writeUTF(pending.envelope().protocol());
                out.writeUTF(pending.envelope().ciphertext());
            }
            out.writeBoolean(state.received != null);
            if (state.received != null) {
                out.writeUTF(state.received.id().toString());
                QuietlineProtocolStore.blob(out, state.received.payload());
            }
            out.writeInt(state.chat.size());
            for (ChatMessage message : state.chat) {
                out.writeUTF(message.id().toString());
                out.writeBoolean(message.outgoing());
                out.writeUTF(message.text());
                out.writeUTF(message.status());
            }
            state.store.write(out);
        }
        if (bytes.size() > 8_388_608) throw new IOException("Endpoint snapshot too large");
        vault.write(bytes.toByteArray());
    }

    public synchronized PreKeyBundle publishableBundle() throws Exception {
        var state = load();
        int id = state.nextPreKey;
        state.nextPreKey = Math.incrementExact(id);
        var bundle = new QuietlineSignal(state.store, local).createPublicBundle(id);
        commit(state);
        return bundle;
    }

    public synchronized boolean peerVerified() throws Exception {
        return load().verified;
    }

    private String fingerprint(State state, IdentityKey remote) {
        return new NumericFingerprintGenerator(5200).createFor(1,
                local.getName().getBytes(StandardCharsets.UTF_8), state.store.getIdentityKeyPair().getPublicKey(),
                peer.getName().getBytes(StandardCharsets.UTF_8), remote)
                .getDisplayableFingerprint().getDisplayText();
    }

    public synchronized String safetyNumber(IdentityKey remote) throws Exception {
        var state = load();
        String number = fingerprint(state, remote);
        // Persist the generated local identity even if no bundle was published yet.
        commit(state);
        return number;
    }

    public synchronized void confirmPeer(PreKeyBundle bundle, String expectedNumber, boolean initiate) throws Exception {
        if (bundle.getDeviceId() != peer.getDeviceId()) {
            throw new IllegalArgumentException("Peer bundle device mismatch");
        }
        var state = load();
        var remote = bundle.getIdentityKey();
        var known = state.store.getIdentity(peer);
        if (known != null && !known.equals(remote)) throw new IllegalStateException("Peer identity changed");
        if (!fingerprint(state, remote).equals(expectedNumber)) {
            throw new IllegalArgumentException("Safety number does not match the bundle");
        }
        state.store.saveIdentity(peer, remote);
        if (initiate && !state.store.containsSession(peer)) {
            new QuietlineSignal(state.store, local).establish(peer, bundle);
        }
        state.verified = true;
        commit(state);
    }

    public synchronized void establish(PreKeyBundle bundle) throws Exception {
        var state = load();
        if (!state.pending.isEmpty()) throw new IllegalStateException("Resolve the pending send first");
        new QuietlineSignal(state.store, local).establish(peer, bundle);
        commit(state);
    }

    public synchronized Pending queue(byte[] event) throws Exception {
        if (event.length == 0 || event.length > 4096) throw new IllegalArgumentException("Invalid event size");
        var state = load();
        if (!state.pending.isEmpty()) throw new IllegalStateException("Resolve the pending send first");
        Pending pending = stage(state, event);
        commit(state);
        return pending;
    }

    private Pending stage(State state, byte[] event) throws Exception {
        if (state.pending.size() >= OUTBOX_LIMIT) throw new IllegalStateException("Outbox is full");
        UUID id = UUID.randomUUID();
        byte[] boundEvent = ByteBuffer.allocate(16 + event.length)
                .putLong(id.getMostSignificantBits()).putLong(id.getLeastSignificantBits()).put(event).array();
        var envelope = new QuietlineSignal(state.store, local).encrypt(peer, boundEvent);
        Pending pending = new Pending(id, envelope);
        state.pending.add(pending);
        return pending;
    }

    public synchronized Pending pending() throws Exception {
        var queued = load().pending;
        return queued.isEmpty() ? null : queued.get(0);
    }

    public synchronized List<ChatMessage> chat() throws Exception { return List.copyOf(load().chat); }

    public synchronized void queueText(String text) throws Exception {
        var state = load();
        requireChatCapacity(state);
        var event = new QuietlineEvent(QuietlineEvent.Kind.TEXT, text, null);
        var pending = stage(state, event.encode());
        state.chat.add(new ChatMessage(pending.id(), true, text, "queued"));
        commit(state);
    }

    public synchronized void queueReadReceipt(UUID id) throws Exception {
        var state = load();
        int index = findMessage(state, id, false);
        if (index < 0) return;
        var message = state.chat.get(index);
        if (message.status().equals("read")) return;
        stage(state, new QuietlineEvent(QuietlineEvent.Kind.READ, null, id).encode());
        state.chat.set(index, new ChatMessage(id, false, message.text(), "read"));
        commit(state);
    }

    private static int findMessage(State state, UUID id, boolean outgoing) {
        for (int i = 0; i < state.chat.size(); i++) {
            var message = state.chat.get(i);
            if (message.id().equals(id) && message.outgoing() == outgoing) return i;
        }
        return -1;
    }

    private static void requireChatCapacity(State state) {
        if (state.chat.size() >= CHAT_LIMIT) throw new IllegalStateException("Development chat is full");
    }
    public synchronized Received received() throws Exception { return load().received; }
    public synchronized long cursor() throws Exception { return load().cursor; }

    public synchronized void accepted(UUID id) throws Exception {
        var state = load();
        if (state.pending.isEmpty() || !state.pending.get(0).id().equals(id)) {
            throw new IllegalArgumentException("Unknown send");
        }
        state.pending.remove(0);
        int index = findMessage(state, id, true);
        if (index >= 0) {
            var message = state.chat.get(index);
            if (message.status().equals("queued")) state.chat.set(index, new ChatMessage(id, true, message.text(), "sent"));
        }
        commit(state);
    }

    public synchronized boolean receive(long seq, Pending message) throws Exception {
        return receiveInternal(seq, message, false, false);
    }

    public synchronized boolean receiveEvent(long seq, Pending message) throws Exception {
        return receiveInternal(seq, message, true, false);
    }

    public synchronized boolean applyChatEvent(long seq, Pending message) throws Exception {
        return receiveInternal(seq, message, true, true);
    }

    private boolean receiveInternal(long seq, Pending message, boolean validateEvent, boolean materialize) throws Exception {
        if (seq <= 0) throw new IllegalArgumentException("Invalid inbox sequence");
        var state = load();
        if (seq <= state.cursor) return false;
        if (state.received != null) throw new IllegalStateException("Process the committed event first");
        byte[] plaintext = new QuietlineSignal(state.store, local).decrypt(peer, message.envelope());
        if (plaintext.length <= 16 || plaintext.length > 4112) throw new IllegalArgumentException("Invalid event size");
        var buffer = ByteBuffer.wrap(plaintext);
        UUID id = new UUID(buffer.getLong(), buffer.getLong());
        if (!id.equals(message.id())) throw new IllegalArgumentException("Message ID authentication failed");
        byte[] event = new byte[buffer.remaining()];
        buffer.get(event);
        if (materialize) {
            var decoded = QuietlineEvent.decode(event);
            if (decoded.kind() == QuietlineEvent.Kind.TEXT) {
                if (findMessage(state, id, false) < 0) {
                    requireChatCapacity(state);
                    stage(state, new QuietlineEvent(QuietlineEvent.Kind.DELIVERED, null, id).encode());
                    state.chat.add(new ChatMessage(id, false, decoded.text(), "delivered"));
                }
            } else {
                int index = findMessage(state, decoded.target(), true);
                if (index >= 0) {
                    var sent = state.chat.get(index);
                    if (!sent.status().equals("read")) {
                        String status = decoded.kind() == QuietlineEvent.Kind.READ ? "read" : "delivered";
                        state.chat.set(index, new ChatMessage(sent.id(), true, sent.text(), status));
                    }
                }
            }
        } else {
            if (validateEvent) QuietlineEvent.decode(event);
            state.received = new Received(id, event);
        }
        state.cursor = seq;
        commit(state);
        return true;
    }

    public synchronized void handled(UUID id) throws Exception {
        var state = load();
        if (state.received == null || !state.received.id().equals(id)) throw new IllegalArgumentException("Unknown event");
        state.received = null;
        commit(state);
    }
}
