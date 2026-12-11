// Ephemeral test endpoints. Never instantiate these stores in the relay.
import { randomInt, randomUUID } from 'node:crypto';
import {
  CiphertextMessageType, IdentityChange, IdentityKeyPair, IdentityKeyStore,
  KEMKeyPair, KyberPreKeyRecord, KyberPreKeyStore, PreKeyBundle, PreKeyRecord,
  PreKeySignalMessage, PreKeyStore, PrivateKey, ProtocolAddress, SessionStore,
  SignalMessage, SignedPreKeyRecord, SignedPreKeyStore, processPreKeyBundle,
  signalDecrypt, signalDecryptPreKey, signalEncrypt,
} from '@signalapp/libsignal-client';

function required(map, key) {
  const value = map.get(key);
  if (!value) throw new Error(`Missing fixture key ${key}`);
  return value;
}

export function createEndpoint() {
  const address = ProtocolAddress.new(randomUUID(), 1);
  const pair = IdentityKeyPair.generate();
  const registration = randomInt(1, 16384);
  const sessions = new Map();
  const peers = new Map();
  const preKeys = new Map();
  const signedKeys = new Map();
  const kyberKeys = new Map();
  const usedKyber = new Set();
  const addressKey = peer => `${peer.name()}:${peer.deviceId()}`;

  const sessionStore = new class extends SessionStore {
    async saveSession(peer, record) { sessions.set(addressKey(peer), record); }
    async getSession(peer) { return sessions.get(addressKey(peer)) ?? null; }
    async getExistingSessions(addresses) {
      return addresses.map(peer => required(sessions, addressKey(peer)));
    }
  }();

  const identityStore = new class extends IdentityKeyStore {
    async getIdentityKey() { return pair.privateKey; }
    async getLocalRegistrationId() { return registration; }
    async getIdentity(peer) { return peers.get(addressKey(peer)) ?? null; }
    async isTrustedIdentity(peer, candidate) {
      const saved = await this.getIdentity(peer);
      return saved === null || Buffer.from(saved.serialize()).equals(candidate.serialize());
    }
    async saveIdentity(peer, candidate) {
      if (!await this.isTrustedIdentity(peer, candidate)) throw new Error('Peer identity changed');
      peers.set(addressKey(peer), candidate);
      return IdentityChange.NewOrUnchanged;
    }
  }();

  const preKeyStore = new class extends PreKeyStore {
    async savePreKey(id, record) { preKeys.set(id, record); }
    async getPreKey(id) { return required(preKeys, id); }
    async removePreKey(id) { preKeys.delete(id); }
  }();
  const signedStore = new class extends SignedPreKeyStore {
    async saveSignedPreKey(id, record) { signedKeys.set(id, record); }
    async getSignedPreKey(id) { return required(signedKeys, id); }
  }();
  const kyberStore = new class extends KyberPreKeyStore {
    async saveKyberPreKey(id, record) { kyberKeys.set(id, record); }
    async getKyberPreKey(id) { return required(kyberKeys, id); }
    async markKyberPreKeyUsed(id) {
      if (usedKyber.has(id)) throw new Error('Fixture Kyber key already used');
      usedKyber.add(id);
      kyberKeys.delete(id);
    }
  }();

  let nextKey = 1;
  return {
    address,
    createPublicBundle() {
      const id = nextKey++;
      const oneTime = PrivateKey.generate();
      const signed = PrivateKey.generate();
      const kem = KEMKeyPair.generate();
      const signedPublic = signed.getPublicKey();
      const kemPublic = kem.getPublicKey();
      const signedSignature = pair.privateKey.sign(signedPublic.serialize());
      const kemSignature = pair.privateKey.sign(kemPublic.serialize());
      preKeys.set(id, PreKeyRecord.new(id, oneTime.getPublicKey(), oneTime));
      signedKeys.set(id, SignedPreKeyRecord.new(id, Date.now(), signedPublic, signed, signedSignature));
      kyberKeys.set(id, KyberPreKeyRecord.new(id, Date.now(), kem, kemSignature));
      return PreKeyBundle.new(
        registration, address.deviceId(), id, oneTime.getPublicKey(),
        id, signedPublic, signedSignature, pair.publicKey, id, kemPublic, kemSignature,
      );
    },
    async establish(peer, bundle) {
      await processPreKeyBundle(bundle, peer, address, sessionStore, identityStore);
    },
    async encrypt(peer, event) {
      const payload = Buffer.from(JSON.stringify(event));
      const encrypted = await signalEncrypt(payload, peer, address, sessionStore, identityStore);
      const protocol = encrypted.type() === CiphertextMessageType.PreKey ? 'prekey' : 'signal';
      return { clientId: randomUUID(), protocol, ciphertext: Buffer.from(encrypted.serialize()).toString('base64') };
    },
    async decrypt(peer, envelope) {
      const bytes = Buffer.from(envelope.ciphertext, 'base64');
      const plaintext = envelope.protocol === 'prekey'
        ? await signalDecryptPreKey(
          PreKeySignalMessage.deserialize(bytes), peer, address, sessionStore, identityStore,
          preKeyStore, signedStore, kyberStore,
        )
        : await signalDecrypt(SignalMessage.deserialize(bytes), peer, address, sessionStore, identityStore);
      return JSON.parse(Buffer.from(plaintext).toString('utf8'));
    },
  };
}
