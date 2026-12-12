import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createEnrollment } from './enrollment.mjs';
import { DeliveryError } from './postgres/delivery.mjs';

const digest = token => createHash('sha256').update(token).digest('hex');
const validCursor = value => typeof value === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(value)
  && BigInt(value) <= 9223372036854775807n;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

const numericFields = ['registrationId', 'deviceId', 'preKeyId', 'signedPreKeyId', 'kyberId'];
const publicFields = ['preKey', 'signedPreKey', 'signature', 'identity', 'kyberKey', 'kyberSignature'];

function publicBundle(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== numericFields.length + publicFields.length) return null;
  if (value.deviceId !== 1 || value.registrationId > 16383) return null;
  if (!numericFields.every(key => Number.isInteger(value[key]) && value[key] > 0 && value[key] <= 2147483647)) {
    return null;
  }
  if (!publicFields.every(key => typeof value[key] === 'string' && value[key].length <= 4096
    && /^[A-Za-z0-9+/]+={0,2}$/.test(value[key])
    && Buffer.from(value[key], 'base64').toString('base64') === value[key])) return null;
  return Object.fromEntries([...numericFields, ...publicFields].map(key => [key, value[key]]));
}

export function createRelay(path, tokens, deviceIds, enrollmentOptions, clock = Date.now, deliveryBackend) {
  const typingUntil = [0, 0, 0];
  const typingTtl = 7000;
  if (!enrollmentOptions && (tokens.length !== 2 || tokens[0] === tokens[1]
    || tokens.some(token => !/^[a-f0-9]{64}$/i.test(token)))) {
    throw new Error('Configure two distinct 32-byte hexadecimal device tokens.');
  }
  if (deviceIds && (deviceIds.length !== 2 || deviceIds.some(id => typeof id !== 'string' || !uuid.test(id))
      || deviceIds[0].toLowerCase() === deviceIds[1].toLowerCase())) {
    throw new Error('Configure two distinct device UUIDs.');
  }
  const identities = deviceIds?.map(id => id.toLowerCase());
  if (deliveryBackend && (!identities || !uuid.test(deliveryBackend.conversationId))) {
    throw new Error('PostgreSQL delivery requires paired UUIDs and a conversation UUID');
  }
  const devices = new Map(enrollmentOptions ? [] : tokens.map((token, index) => [digest(token), index + 1]));
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS public_bundles (
      slot INTEGER PRIMARY KEY,
      device_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      identity_key TEXT NOT NULL,
      bundle TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS relay_delivery_mode (
      singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
      mode TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS mailbox_cursors (
      recipient INTEGER PRIMARY KEY,
      seq INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS send_receipts (
      sender INTEGER NOT NULL,
      client_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      payload_digest TEXT NOT NULL,
      PRIMARY KEY(sender, client_id)
    );
    CREATE TABLE IF NOT EXISTS envelopes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      sender INTEGER NOT NULL,
      recipient INTEGER NOT NULL,
      client_id TEXT NOT NULL,
      protocol TEXT NOT NULL,
      ciphertext TEXT NOT NULL,
      UNIQUE(sender, client_id)
    );
    CREATE INDEX IF NOT EXISTS envelopes_mailbox ON envelopes(recipient, seq);
  `);
  const add = db.prepare(`
    INSERT INTO envelopes(sender, recipient, client_id, protocol, ciphertext)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(sender, client_id) DO NOTHING
  `);
  const accepted = db.prepare('SELECT CAST(seq AS TEXT) AS seq, protocol, ciphertext FROM envelopes WHERE sender = ? AND client_id = ?');
  const completed = db.prepare('SELECT CAST(seq AS TEXT) AS seq, payload_digest FROM send_receipts WHERE sender = ? AND client_id = ?');
  const mailbox = db.prepare('SELECT CAST(seq AS TEXT) AS seq FROM mailbox_cursors WHERE recipient = ?');
  const ackTarget = db.prepare('SELECT 1 FROM envelopes WHERE recipient = ? AND seq = CAST(? AS INTEGER)');
  const ackRows = db.prepare(`
    SELECT sender, client_id, CAST(seq AS TEXT) AS seq, protocol, ciphertext
    FROM envelopes WHERE recipient = ? AND seq <= CAST(? AS INTEGER) ORDER BY envelopes.seq
  `);
  const saveReceipt = db.prepare(`
    INSERT INTO send_receipts(sender, client_id, seq, payload_digest)
    VALUES (?, ?, CAST(? AS INTEGER), ?)
  `);
  const prune = db.prepare('DELETE FROM envelopes WHERE recipient = ? AND seq <= CAST(? AS INTEGER)');
  const saveCursor = db.prepare(`
    INSERT INTO mailbox_cursors(recipient, seq) VALUES (?, CAST(? AS INTEGER))
    ON CONFLICT(recipient) DO UPDATE SET seq = excluded.seq
  `);
  const payloadDigest = (protocol, ciphertext) => digest(protocol + ':' + ciphertext);

  function transaction(callback) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = callback();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  try {
    transaction(() => {
      const mode = deliveryBackend
        ? 'postgres:' + [deliveryBackend.conversationId.toLowerCase(), ...identities].join(':')
        : 'sqlite';
      const saved = db.prepare('SELECT mode FROM relay_delivery_mode WHERE singleton = 1').get();
      if (saved && saved.mode !== mode) throw new Error('Delivery backend differs from this relay database');
      if (!saved) {
        if (deliveryBackend && db.prepare(`
          SELECT 1 FROM envelopes UNION ALL SELECT 1 FROM send_receipts
          UNION ALL SELECT 1 FROM mailbox_cursors LIMIT 1
        `).get()) {
          throw new Error('Existing SQLite mailbox requires an explicit migration');
        }
        db.prepare('INSERT INTO relay_delivery_mode VALUES (1, ?)').run(mode);
      }
    });
  } catch (error) {
    db.close();
    throw error;
  }

  const enrollment = enrollmentOptions && createEnrollment(db, transaction, identities, enrollmentOptions);

  function acknowledge(recipient, cursor) {
    return transaction(() => {
      const previous = mailbox.get(recipient)?.seq ?? '0';
      if (BigInt(cursor) <= BigInt(previous)) return previous;
      if (!ackTarget.get(recipient, cursor)) return null;
      for (const row of ackRows.iterate(recipient, cursor)) {
        saveReceipt.run(row.sender, row.client_id, row.seq, payloadDigest(row.protocol, row.ciphertext));
      }
      prune.run(recipient, cursor);
      saveCursor.run(recipient, cursor);
      return cursor;
    });
  }

  function acceptEnvelope(sender, id, protocol, ciphertext) {
    return transaction(() => {
      const receipt = completed.get(sender, id);
      if (receipt) return receipt.payload_digest === payloadDigest(protocol, ciphertext) ? receipt.seq : null;
      add.run(sender, 3 - sender, id, protocol, ciphertext);
      const row = accepted.get(sender, id);
      return row.protocol === protocol && row.ciphertext === ciphertext ? row.seq : null;
    });
  }

  const inbox = db.prepare(`
    SELECT CAST(seq AS TEXT) AS seq, sender, client_id AS clientId, protocol, ciphertext
    FROM envelopes WHERE recipient = ? AND seq > CAST(? AS INTEGER)
    ORDER BY envelopes.seq LIMIT 33
  `);
  const saveBundle = db.prepare(`
    INSERT INTO public_bundles(slot, device_id, generation, identity_key, bundle)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(slot) DO UPDATE SET generation = excluded.generation, bundle = excluded.bundle
    WHERE public_bundles.device_id = excluded.device_id
      AND public_bundles.identity_key = excluded.identity_key
      AND public_bundles.generation < excluded.generation
  `);
  const getBundle = db.prepare('SELECT device_id, generation, bundle FROM public_bundles WHERE slot = ?');
  const server = createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const token = /^Bearer ([a-f0-9]{64})$/i.exec(req.headers.authorization ?? '')?.[1];
    const sender = token && (enrollment ? enrollment.authenticate(token) : devices.get(digest(token)));

    try {
      const url = new URL(req.url, 'http://localhost');
      const enroll = url.pathname === '/enroll/request' || url.pathname === '/enroll/verify';
      if (enroll && (!enrollment || req.method !== 'POST')) return reply(404, { error: 'Unknown route' });
      if (!enroll && !sender) return reply(401, { error: 'Unauthorized' });
      if (req.method === 'GET' && url.pathname === '/inbox') {
        const after = url.searchParams.get('after') ?? '0';
        if (!validCursor(after)) {
          return reply(400, { error: 'Invalid cursor' });
        }
        if (deliveryBackend) {
          const page = await deliveryBackend.delivery.inbox(deliveryBackend.conversationId, identities[sender - 1], after);
          const entries = page.entries.map(({senderDevice, ...entry}) => {
            const slot = identities.indexOf(senderDevice) + 1;
            if (slot !== 3 - sender) throw new Error('Unexpected PostgreSQL sender');
            return {...entry, sender: slot};
          });
          return reply(200, {...page, entries,
            typingMs: Math.max(0, Math.min(typingTtl, typingUntil[3 - sender] - clock())),
          });
        }
        const floor = mailbox.get(sender)?.seq ?? '0';
        if (BigInt(after) < BigInt(floor)) {
          return reply(409, { error: 'Device history is older than the acknowledged mailbox' });
        }
        const rows = inbox.all(sender, after);
        const entries = rows.slice(0, 32);
        return reply(200, {
          entries, cursor: entries.at(-1)?.seq ?? after, hasMore: rows.length > 32,
          typingMs: Math.max(0, Math.min(typingTtl, typingUntil[3 - sender] - clock())),
        });
      }

      if (url.pathname === '/prekeys' && req.method === 'GET') {
        if (!identities) return reply(404, { error: 'Prekey directory unavailable' });
        const expected = identities[2 - sender];
        if (url.searchParams.get('peer') !== expected) return reply(403, { error: 'Peer is outside this pair' });
        const row = getBundle.get(3 - sender);
        if (!row || row.device_id !== expected) return reply(404, { error: 'Peer has not published a bundle' });
        return reply(200, { deviceId: expected, bundle: JSON.parse(row.bundle) });
      }

      if (!enroll && (req.method !== 'POST' || !['/envelopes', '/prekeys', '/inbox/ack', '/typing'].includes(url.pathname))) {
        return reply(404, { error: 'Unknown route' });
      }
      let payload = '';
      for await (const chunk of req.setEncoding('utf8').iterator({ destroyOnReturn: false })) {
        payload += chunk;
        if (payload.length > 24000) {
          res.setHeader('connection', 'close');
          req.resume();
          return reply(413, { error: 'Envelope too large' });
        }
      }
      let body;
      try { body = JSON.parse(payload); } catch { return reply(400, { error: 'Invalid JSON' }); }
      if (url.pathname === '/enroll/request') {
        await enrollment.request(body);
        return reply(202, { accepted: true });
      }
      if (url.pathname === '/enroll/verify') {
        const profile = enrollment.verify(body);
        return profile ? reply(200, profile) : reply(401, { error: 'Invalid or expired enrollment code' });
      }
      if (url.pathname === '/typing') {
        if (typeof body?.typing !== 'boolean' || Object.keys(body).length !== 1) {
          return reply(400, { error: 'Invalid typing update' });
        }
        typingUntil[sender] = body.typing ? clock() + typingTtl : 0;
        return reply(200, { accepted: true });
      }
      if (url.pathname === '/inbox/ack') {
        if (!validCursor(body?.cursor) || Object.keys(body).length !== 1) {
          return reply(400, { error: 'Invalid acknowledgement cursor' });
        }
        if (deliveryBackend) {
          return reply(200, await deliveryBackend.delivery.acknowledge(
            deliveryBackend.conversationId, identities[sender - 1], body.cursor,
          ));
        }
        const cursor = acknowledge(sender, body.cursor);
        if (cursor === null) return reply(409, { error: 'Cursor is outside this mailbox' });
        return reply(200, { cursor });
      }
      if (url.pathname === '/prekeys') {
        if (!identities) return reply(404, { error: 'Prekey directory unavailable' });
        const own = identities[sender - 1];
        if (body?.deviceId !== own) return reply(403, { error: 'Wrong device for this relay token' });
        const bundle = publicBundle(body.bundle);
        if (Object.keys(body).length !== 2 || !bundle || bundle.preKeyId !== bundle.signedPreKeyId
          || bundle.preKeyId !== bundle.kyberId) return reply(400, { error: 'Invalid public bundle' });
        const serialized = JSON.stringify(bundle);
        saveBundle.run(sender, own, bundle.preKeyId, bundle.identity, serialized);
        const row = getBundle.get(sender);
        if (row.device_id !== own || row.bundle !== serialized) {
          return reply(409, { error: 'Stale generation or different identity' });
        }
        return reply(200, { deviceId: own, generation: row.generation });
      }
      const { clientId, protocol, ciphertext } = body ?? {};
      if (Object.keys(body ?? {}).some(key => !['clientId', 'protocol', 'ciphertext'].includes(key))
        || typeof clientId !== 'string' || !uuid.test(clientId)
        || !['signal', 'prekey'].includes(protocol)
        || typeof ciphertext !== 'string' || ciphertext.length > 22000
        || !/^[A-Za-z0-9+/]+={0,2}$/.test(ciphertext)
        || Buffer.from(ciphertext, 'base64').toString('base64') !== ciphertext) {
        return reply(400, { error: 'Invalid envelope' });
      }
      if (deliveryBackend) {
        return reply(200, await deliveryBackend.delivery.send(deliveryBackend.conversationId, identities[sender - 1], {
          clientId, protocol, ciphertext,
        }));
      }
      const seq = acceptEnvelope(sender, clientId.toLowerCase(), protocol, ciphertext);
      if (seq === null) return reply(409, { error: 'Message ID already used for a different envelope' });
      return reply(200, { seq });
    } catch (error) {
      if (error instanceof DeliveryError) return reply(error.status, { error: error.message });
      return reply(500, { error: 'Relay unavailable' });
    }
  });
  server.on('close', () => db.close());
  return server;
}
