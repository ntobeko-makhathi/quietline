package com.quietline.mobile;

import java.io.*;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.signal.libsignal.protocol.IdentityKey;
import org.signal.libsignal.protocol.IdentityKeyPair;
import org.signal.libsignal.protocol.ReusedBaseKeyException;
import org.signal.libsignal.protocol.SignalProtocolAddress;
import org.signal.libsignal.protocol.ecc.ECPublicKey;
import org.signal.libsignal.protocol.state.*;
import org.signal.libsignal.protocol.state.impl.InMemorySignalProtocolStore;

/** A staged Signal store for a single fixed peer. Snapshot bytes contain secrets. */
final class QuietlineProtocolStore extends InMemorySignalProtocolStore {
    private record KyberUse(int kyber, int signed, ECPublicKey key) {}
    private final SignalProtocolAddress peer;
    private final Set<Integer> preKeys = new HashSet<>();
    private final List<KyberUse> uses = new ArrayList<>();

    QuietlineProtocolStore(IdentityKeyPair keys, int registration, SignalProtocolAddress peer) {
        super(keys, registration);
        this.peer = peer;
    }

    @Override public void storePreKey(int id, PreKeyRecord record) {
        super.storePreKey(id, record);
        preKeys.add(id);
    }

    @Override public void removePreKey(int id) {
        super.removePreKey(id);
        preKeys.remove(id);
    }

    @Override public void markKyberPreKeyUsed(int kyber, int signed, ECPublicKey key)
            throws ReusedBaseKeyException {
        super.markKyberPreKeyUsed(kyber, signed, key);
        uses.add(new KyberUse(kyber, signed, key));
    }

    void write(DataOutputStream out) throws Exception {
        blob(out, getIdentityKeyPair().serialize());
        out.writeInt(getLocalRegistrationId());
        var identity = getIdentity(peer);
        out.writeBoolean(identity != null);
        if (identity != null) blob(out, identity.serialize());
        out.writeBoolean(containsSession(peer));
        if (containsSession(peer)) blob(out, loadSession(peer).serialize());
        count(out, preKeys.size());
        for (int id : preKeys) blob(out, loadPreKey(id).serialize());
        var signed = loadSignedPreKeys();
        count(out, signed.size());
        for (var record : signed) blob(out, record.serialize());
        var kyber = loadKyberPreKeys();
        count(out, kyber.size());
        for (var record : kyber) blob(out, record.serialize());
        count(out, uses.size());
        for (var use : uses) {
            out.writeInt(use.kyber());
            out.writeInt(use.signed());
            blob(out, use.key().serialize());
        }
    }

    static QuietlineProtocolStore read(DataInputStream in, SignalProtocolAddress peer) throws Exception {
        var store = new QuietlineProtocolStore(new IdentityKeyPair(blob(in)), in.readInt(), peer);
        if (in.readBoolean()) store.saveIdentity(peer, new IdentityKey(blob(in)));
        if (in.readBoolean()) store.storeSession(peer, new SessionRecord(blob(in)));
        for (int remaining = count(in); remaining > 0; remaining--) {
            var record = new PreKeyRecord(blob(in));
            store.storePreKey(record.getId(), record);
        }
        for (int remaining = count(in); remaining > 0; remaining--) {
            var record = new SignedPreKeyRecord(blob(in));
            store.storeSignedPreKey(record.getId(), record);
        }
        for (int remaining = count(in); remaining > 0; remaining--) {
            var record = new KyberPreKeyRecord(blob(in));
            store.storeKyberPreKey(record.getId(), record);
        }
        for (int remaining = count(in); remaining > 0; remaining--) {
            store.markKyberPreKeyUsed(in.readInt(), in.readInt(), new ECPublicKey(blob(in)));
        }
        return store;
    }

    static void blob(DataOutputStream out, byte[] data) throws IOException {
        if (data.length > 1_048_576) throw new IOException("Signal record too large");
        out.writeInt(data.length);
        out.write(data);
    }

    static byte[] blob(DataInputStream in) throws IOException {
        int length = in.readInt();
        if (length < 0 || length > 1_048_576) throw new IOException("Invalid Signal record length");
        byte[] bytes = new byte[length];
        in.readFully(bytes);
        return bytes;
    }

    private static int count(DataInputStream in) throws IOException {
        int count = in.readInt();
        if (count < 0 || count > 1024) throw new IOException("Invalid Signal record count");
        return count;
    }

    private static void count(DataOutputStream out, int count) throws IOException {
        if (count > 1024) throw new IOException("Development store record limit reached");
        out.writeInt(count);
    }
}
