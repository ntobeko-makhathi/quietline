// Node development implementation of the mobile persistence contract.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ProtocolAddress } from '@signalapp/libsignal-client';
import { createEndpoint } from './signal-fixture.mjs';

const aad = Buffer.from('Quietline endpoint state v1');
const seal = (key, data) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
};
const open = (key, data) => {
  const bytes = Buffer.from(data);
  if (bytes.length < 28) throw new Error('Invalid endpoint state');
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  cipher.setAAD(aad);
  cipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8'));
};

export function openEndpoint(path, key, { localSlot, readReceipts = false }) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('Provide a 32-byte storage key');
  if (localSlot !== 1 && localSlot !== 2) throw new Error('Invalid device slot');

  const db = new DatabaseSync(path);
  let state;
  try {
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS endpoint_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        revision INTEGER NOT NULL,
        snapshot BLOB NOT NULL
      );
    `);
    const initial = {
      localSlot, peer: null, endpoint: createEndpoint().snapshot(),
      cursor: '0', outbound: [], messages: [],
    };
    db.prepare('INSERT OR IGNORE INTO endpoint_state VALUES (1, 0, ?)').run(seal(key, initial));
    const row = db.prepare('SELECT revision, snapshot FROM endpoint_state WHERE id = 1').get();
    state = open(key, row.snapshot);
    if (state.localSlot !== localSlot) throw new Error('Endpoint belongs to another device slot');
    state.revision = row.revision;
  } catch (error) {
    db.close();
    throw error;
  }

  const save = db.prepare('UPDATE endpoint_state SET revision = revision + 1, snapshot = ? WHERE id = 1 AND revision = ?');
  let queue = Promise.resolve();
  let closing = false;
  function serialize(job) {
    if (closing) return Promise.reject(new Error('Endpoint is closed'));
    const run = queue.then(job);
    queue = run.catch(() => undefined);
    return run;
  }

  function change(job) {
    return serialize(async () => {
      const { revision, ...stored } = state;
      const draft = structuredClone(stored);
      const endpoint = createEndpoint(draft.endpoint);
      const result = await job(draft, endpoint);
      draft.endpoint = endpoint.snapshot();
      if (save.run(seal(key, draft), revision).changes !== 1) {
        throw new Error('Endpoint state changed elsewhere. Close and reopen this endpoint.');
      }
      state = { ...draft, revision: revision + 1 };
      return result;
    });
  }

  function peerOf(draft) {
    if (!draft.peer) throw new Error('Configure the peer before messaging');
    return ProtocolAddress.new(draft.peer, 1);
  }

  async function queueEvent(draft, endpoint, event, id = randomUUID()) {
    draft.outbound.push(await endpoint.encrypt(peerOf(draft), { ...event, id }, id));
    return id;
  }

  return {
    address: ProtocolAddress.new(state.endpoint.name, 1),
    configurePeer(peer) {
      return change(draft => {
        if (draft.peer && draft.peer !== peer.name()) throw new Error('Endpoint is already paired');
        draft.peer = peer.name();
      });
    },
    createPublicBundle() {
      return change((_draft, endpoint) => endpoint.createPublicBundle());
    },
    establish(bundle) {
      return change((draft, endpoint) => endpoint.establish(peerOf(draft), bundle));
    },
    encryptAndQueueText(text) {
      if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 4096) {
        return Promise.reject(new Error('Provide a message between 1 and 4096 bytes'));
      }
      return change(async (draft, endpoint) => {
        const id = await queueEvent(draft, endpoint, { type: 'text', text });
        draft.messages.push({ id, direction: 'out', text, status: 'queued' });
      });
    },
    nextOutbound() {
      return serialize(() => structuredClone(state.outbound[0] ?? null));
    },
    markAccepted(id, seq) {
      return change(draft => {
        if (!/^[1-9][0-9]*$/.test(seq)) throw new Error('Invalid acceptance sequence');
        if (draft.outbound[0]?.clientId !== id) throw new Error('Unexpected acceptance');
        draft.outbound.shift();
        const message = draft.messages.find(item => item.id === id && item.direction === 'out');
        if (message && message.status === 'queued') message.status = 'sent';
      });
    },
    inboxCursor() {
      return serialize(() => state.cursor);
    },
    applyInbound(envelope) {
      return change(async (draft, endpoint) => {
        if (envelope.sender !== 3 - localSlot || !/^[1-9][0-9]*$/.test(envelope.seq)) {
          throw new Error('Invalid inbound envelope');
        }
        if (BigInt(envelope.seq) <= BigInt(draft.cursor)) return;
        const event = await endpoint.decrypt(peerOf(draft), envelope);
        if (event.id !== envelope.clientId) throw new Error('Envelope ID authentication failed');

        if (event.type === 'text' && typeof event.text === 'string') {
          draft.messages.push({ id: event.id, direction: 'in', text: event.text, readQueued: false });
          await queueEvent(draft, endpoint, { type: 'delivered', target: event.id });
        } else if ((event.type === 'delivered' || event.type === 'read') && typeof event.target === 'string') {
          const message = draft.messages.find(item => item.id === event.target && item.direction === 'out');
          if (message && message.status !== 'read') message.status = event.type;
        } else {
          throw new Error('Unknown authenticated message type');
        }
        draft.cursor = envelope.seq;
      });
    },
    queueReadReceipt(id) {
      return change(async (draft, endpoint) => {
        const message = draft.messages.find(item => item.id === id && item.direction === 'in');
        if (!readReceipts || !message || message.readQueued) return;
        await queueEvent(draft, endpoint, { type: 'read', target: id });
        message.readQueued = true;
      });
    },
    messages() {
      return serialize(() => structuredClone(state.messages));
    },
    close() {
      closing = true;
      return queue.then(() => db.close());
    },
  };
}
