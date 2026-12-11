import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const digest = token => createHash('sha256').update(token).digest('hex');
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function createRelay(path, tokens) {
  if (tokens.length !== 2 || tokens[0] === tokens[1] || tokens.some(token => !/^[a-f0-9]{64}$/i.test(token))) {
    throw new Error('Configure two distinct 32-byte hexadecimal device tokens.');
  }
  const devices = new Map(tokens.map((token, index) => [digest(token), index + 1]));
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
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

      if (req.method !== 'POST' || url.pathname !== '/envelopes') return reply(404, { error: 'Unknown route' });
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
