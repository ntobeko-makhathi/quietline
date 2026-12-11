package com.quietline.mobile;

import java.io.*;
import java.nio.ByteBuffer;
import java.security.SecureRandom;
import java.util.UUID;
import org.signal.libsignal.protocol.IdentityKeyPair;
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

    private static final int VERSION = 1;
    private final Vault vault;
    private final SignalProtocolAddress local;
    private final SignalProtocolAddress peer;

    private static final class State {
        QuietlineProtocolStore store;
        int nextPreKey = 1;
        long cursor;
        Pending pending;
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
            if (in.readInt() != VERSION || !in.readUTF().equals(local.toString())
                    || !in.readUTF().equals(peer.toString())) {
                throw new IOException("Endpoint snapshot does not belong to this pair");
            }
            state.nextPreKey = in.readInt();
            state.cursor = in.readLong();
            if (in.readBoolean()) {
                state.pending = new Pending(UUID.fromString(in.readUTF()),
                        new QuietlineSignal.Ciphertext(in.readUTF(), in.readUTF()));
            }
            if (in.readBoolean()) {
                state.received = new Received(UUID.fromString(in.readUTF()), QuietlineProtocolStore.blob(in));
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
            out.writeBoolean(state.pending != null);
            if (state.pending != null) {
                out.writeUTF(state.pending.id().toString());
                out.writeUTF(state.pending.envelope().protocol());
                out.writeUTF(state.pending.envelope().ciphertext());
            }
            out.writeBoolean(state.received != null);
            if (state.received != null) {
                out.writeUTF(state.received.id().toString());
                QuietlineProtocolStore.blob(out, state.received.payload());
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

    public synchronized void establish(PreKeyBundle bundle) throws Exception {
        var state = load();
        if (state.pending != null) throw new IllegalStateException("Resolve the pending send first");
        new QuietlineSignal(state.store, local).establish(peer, bundle);
        commit(state);
    }

    public synchronized Pending queue(byte[] event) throws Exception {
        if (event.length == 0 || event.length > 4096) throw new IllegalArgumentException("Invalid event size");
        var state = load();
        if (state.pending != null) throw new IllegalStateException("Resolve the pending send first");
        UUID id = UUID.randomUUID();
        byte[] boundEvent = ByteBuffer.allocate(16 + event.length)
                .putLong(id.getMostSignificantBits()).putLong(id.getLeastSignificantBits()).put(event).array();
        var envelope = new QuietlineSignal(state.store, local).encrypt(peer, boundEvent);
        state.pending = new Pending(id, envelope);
        commit(state);
        return state.pending;
    }

    public synchronized Pending pending() throws Exception { return load().pending; }
    public synchronized Received received() throws Exception { return load().received; }
    public synchronized long cursor() throws Exception { return load().cursor; }

    public synchronized void accepted(UUID id) throws Exception {
        var state = load();
        if (state.pending == null || !state.pending.id().equals(id)) throw new IllegalArgumentException("Unknown send");
        state.pending = null;
        commit(state);
    }

    public synchronized boolean receive(long seq, Pending message) throws Exception {
        return receiveInternal(seq, message, false);
    }

    public synchronized boolean receiveEvent(long seq, Pending message) throws Exception {
        return receiveInternal(seq, message, true);
    }

    private boolean receiveInternal(long seq, Pending message, boolean validateEvent) throws Exception {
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
        if (validateEvent) QuietlineEvent.decode(event);
        state.received = new Received(id, event);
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
