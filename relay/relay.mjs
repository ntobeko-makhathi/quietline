import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const digest = token => createHash('sha256').update(token).digest('hex');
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

export function createRelay(path, tokens, deviceIds) {
  if (tokens.length !== 2 || tokens[0] === tokens[1] || tokens.some(token => !/^[a-f0-9]{64}$/i.test(token))) {
    throw new Error('Configure two distinct 32-byte hexadecimal device tokens.');
  }
  if (deviceIds && (deviceIds.length !== 2 || deviceIds.some(id => typeof id !== 'string' || !uuid.test(id))
      || deviceIds[0].toLowerCase() === deviceIds[1].toLowerCase())) {
    throw new Error('Configure two distinct device UUIDs.');
  }
  const identities = deviceIds?.map(id => id.toLowerCase());
  const devices = new Map(tokens.map((token, index) => [digest(token), index + 1]));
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
    CREATE TABLE IF NOT EXISTS envelopes (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      sender INTEGER NOT NULL,
      recipient INTEGER NOT NULL,
      client_id TEXT NOT NULL,
      protocol TEXT NOT NULL,
      ciphertext TEXT NOT NULL,
      UNIQUE(sender, client_id)
    );
  `);
  const add = db.prepare(`
    INSERT INTO envelopes(sender, recipient, client_id, protocol, ciphertext)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(sender, client_id) DO NOTHING
  `);
  const accepted = db.prepare('SELECT CAST(seq AS TEXT) AS seq, protocol, ciphertext FROM envelopes WHERE sender = ? AND client_id = ?');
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
    const sender = token && devices.get(digest(token));
    if (!sender) return reply(401, { error: 'Unauthorized' });

    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/inbox') {
        const after = url.searchParams.get('after') ?? '0';
        if (!/^(0|[1-9][0-9]{0,18})$/.test(after) || BigInt(after) > 9223372036854775807n) {
          return reply(400, { error: 'Invalid cursor' });
        }
        const rows = inbox.all(sender, after);
        const entries = rows.slice(0, 32);
        return reply(200, { entries, cursor: entries.at(-1)?.seq ?? after, hasMore: rows.length > 32 });
      }

      if (url.pathname === '/prekeys' && req.method === 'GET') {
        if (!identities) return reply(404, { error: 'Prekey directory unavailable' });
        const expected = identities[2 - sender];
        if (url.searchParams.get('peer') !== expected) return reply(403, { error: 'Peer is outside this pair' });
        const row = getBundle.get(3 - sender);
        if (!row || row.device_id !== expected) return reply(404, { error: 'Peer has not published a bundle' });
        return reply(200, { deviceId: expected, bundle: JSON.parse(row.bundle) });
      }

      if (req.method !== 'POST' || !['/envelopes', '/prekeys'].includes(url.pathname)) {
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
      const id = clientId.toLowerCase();
      add.run(sender, 3 - sender, id, protocol, ciphertext);
      const row = accepted.get(sender, id);
      if (row.protocol !== protocol || row.ciphertext !== ciphertext) {
        return reply(409, { error: 'Message ID already used for a different envelope' });
      }
      return reply(200, { seq: row.seq });
    } catch {
      return reply(500, { error: 'Relay unavailable' });
    }
  });
  server.on('close', () => db.close());
  return server;
}
