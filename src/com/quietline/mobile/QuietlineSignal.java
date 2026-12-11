package com.quietline.mobile;

import java.util.Base64;
import java.util.Objects;
import org.signal.libsignal.protocol.IdentityKey;
import org.signal.libsignal.protocol.SessionBuilder;
import org.signal.libsignal.protocol.SessionCipher;
import org.signal.libsignal.protocol.SignalProtocolAddress;
import org.signal.libsignal.protocol.UntrustedIdentityException;
import org.signal.libsignal.protocol.ecc.ECKeyPair;
import org.signal.libsignal.protocol.kem.KEMKeyPair;
import org.signal.libsignal.protocol.kem.KEMKeyType;
import org.signal.libsignal.protocol.message.CiphertextMessage;
import org.signal.libsignal.protocol.message.PreKeySignalMessage;
import org.signal.libsignal.protocol.message.SignalMessage;
import org.signal.libsignal.protocol.state.KyberPreKeyRecord;
import org.signal.libsignal.protocol.state.PreKeyBundle;
import org.signal.libsignal.protocol.state.PreKeyRecord;
import org.signal.libsignal.protocol.state.SignalProtocolStore;
import org.signal.libsignal.protocol.state.SignedPreKeyRecord;

/**
 * Direct-message cryptography for one native endpoint. The caller supplies the
 * native protocol store and owns its transaction boundary. The caller must
 * commit store changes and the outbound envelope or inbound cursor together.
 */
public final class QuietlineSignal {
    public record Ciphertext(String protocol, String ciphertext) {}

    private final SignalProtocolStore store;
    private final SignalProtocolAddress local;

    public QuietlineSignal(SignalProtocolStore store, SignalProtocolAddress local) {
        this.store = Objects.requireNonNull(store);
        this.local = Objects.requireNonNull(local);
    }

    public PreKeyBundle createPublicBundle(int id) {
        if (id <= 0 || store.containsPreKey(id) || store.containsSignedPreKey(id)
                || store.containsKyberPreKey(id)) {
            throw new IllegalArgumentException("Use a fresh positive prekey ID");
        }

        var identity = store.getIdentityKeyPair();
        var oneTime = ECKeyPair.generate();
        var signed = ECKeyPair.generate();
        var kem = KEMKeyPair.generate(KEMKeyType.KYBER_1024);
        var signedSignature = identity.getPrivateKey().calculateSignature(signed.getPublicKey().serialize());
        var kemSignature = identity.getPrivateKey().calculateSignature(kem.getPublicKey().serialize());
        var timestamp = System.currentTimeMillis();

        store.storePreKey(id, new PreKeyRecord(id, oneTime));
        store.storeSignedPreKey(id, new SignedPreKeyRecord(id, timestamp, signed, signedSignature));
        store.storeKyberPreKey(id, new KyberPreKeyRecord(id, timestamp, kem, kemSignature));

        return new PreKeyBundle(store.getLocalRegistrationId(), local.getDeviceId(),
                id, oneTime.getPublicKey(), id, signed.getPublicKey(), signedSignature,
                identity.getPublicKey(), id, kem.getPublicKey(), kemSignature);
    }

    public void establish(SignalProtocolAddress peer, PreKeyBundle bundle) throws Exception {
        if (peer.getDeviceId() != bundle.getDeviceId()) {
            throw new IllegalArgumentException("Prekey bundle device mismatch");
        }
        requirePinnedIdentity(peer, bundle.getIdentityKey());
        new SessionBuilder(store, peer, local).process(bundle);
    }

    public Ciphertext encrypt(SignalProtocolAddress peer, byte[] authenticatedPayload) throws Exception {
        var message = new SessionCipher(store, local, peer).encrypt(authenticatedPayload);
        String protocol = switch (message.getType()) {
            case CiphertextMessage.PREKEY_TYPE -> "prekey";
            case CiphertextMessage.WHISPER_TYPE -> "signal";
            default -> throw new IllegalStateException("Unexpected ciphertext type");
        };
        return new Ciphertext(protocol, Base64.getEncoder().encodeToString(message.serialize()));
    }

    public byte[] decrypt(SignalProtocolAddress peer, Ciphertext envelope) throws Exception {
        if (envelope.ciphertext().length() > 22000 || envelope.ciphertext().isEmpty()) {
            throw new IllegalArgumentException("Invalid envelope size");
        }
        var data = Base64.getDecoder().decode(envelope.ciphertext());
        var cipher = new SessionCipher(store, local, peer);
        return switch (envelope.protocol()) {
            case "prekey" -> {
                var message = new PreKeySignalMessage(data);
                requirePinnedIdentity(peer, message.getIdentityKey());
                yield cipher.decrypt(message);
            }
            case "signal" -> cipher.decrypt(new SignalMessage(data));
            default -> throw new IllegalArgumentException("Unsupported ciphertext protocol");
        };
    }

    private void requirePinnedIdentity(SignalProtocolAddress peer, IdentityKey candidate)
            throws UntrustedIdentityException {
        var known = store.getIdentity(peer);
        if (known != null && !known.equals(candidate)) {
            throw new UntrustedIdentityException(peer.getName(), candidate);
        }
    }
}
