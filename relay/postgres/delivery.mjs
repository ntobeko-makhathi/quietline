import { createHash } from 'node:crypto';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export class DeliveryError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function deviceId(value) {
  if (typeof value !== 'string' || !uuid.test(value)) throw new DeliveryError(400, 'Invalid UUID');
  return value.toLowerCase();
}

function sequence(value) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(value)
    || BigInt(value) > 9223372036854775807n) throw new DeliveryError(400, 'Invalid sequence');
  return value;
}

function parseEnvelope(value) {
  const { clientId, protocol, ciphertext } = value ?? {};
  const id = deviceId(clientId);
  if (!['prekey', 'signal'].includes(protocol) || typeof ciphertext !== 'string' ||
      !ciphertext.length || ciphertext.length > 22000) {
    throw new DeliveryError(400, 'Invalid envelope');
  }
  const bytes = Buffer.from(ciphertext, 'base64');
  if (bytes.toString('base64') !== ciphertext) throw new DeliveryError(400, 'Invalid envelope encoding');
  return { id, protocol, bytes, digest: createHash('sha256').update(protocol + ':').update(bytes).digest('hex') };
}

// The caller provides a transaction runner with an async query(sql, parameters) client.
// authDevice must come from authentication, independently of the request body.
export function createDelivery(database) {
  async function lockMember(tx, id, authDevice, write) {
    const lock = write ? 'FOR UPDATE' : 'FOR SHARE';
    const { rows } = await tx.query(`
      SELECT m.acknowledged::text AS acknowledged
      FROM quietline.direct_conversations c
      JOIN quietline.direct_members m ON m.conversation_id = c.id
      WHERE c.id = $1 AND m.device_id = $2
      ${lock} OF c
    `, [id, authDevice]);
    if (!rows.length) throw new DeliveryError(404, 'Conversation unavailable');
    // Read the member cursor in a fresh statement after the conversation lock.
    // A READ COMMITTED query that waited on the lock can retain an older joined row.
    const { rows: current } = await tx.query(`
      SELECT acknowledged::text AS acknowledged FROM quietline.direct_members
      WHERE conversation_id = $1 AND device_id = $2
    `, [id, authDevice]);
    return current[0];
  }

  return {
    async createConversation(conversationId, firstDevice, secondDevice) {
      const id = deviceId(conversationId);
      const a = deviceId(firstDevice);
      const b = deviceId(secondDevice);
      if (a === b) throw new DeliveryError(400, 'Provide two distinct devices');
      await database.transaction(async tx => {
        const created = await tx.query(`
          INSERT INTO quietline.direct_conversations(id) VALUES ($1)
          ON CONFLICT(id) DO NOTHING RETURNING id
        `, [id]);
        if (!created.rows.length) {
          await tx.query('SELECT id FROM quietline.direct_conversations WHERE id = $1 FOR UPDATE', [id]);
          const {rows} = await tx.query(`
            SELECT device_id FROM quietline.direct_members WHERE conversation_id = $1 ORDER BY slot
          `, [id]);
          if (rows.length !== 2 || rows[0].device_id !== a || rows[1].device_id !== b) {
            throw new DeliveryError(409, 'Conversation is bound to another device pair');
          }
          return;
        }
        await tx.query(`
          INSERT INTO quietline.direct_members(conversation_id, device_id, slot)
          VALUES ($1, $2, 1), ($1, $3, 2)
        `, [id, a, b]);
      });
    },

    async send(conversationId, authenticatedDevice, value) {
      const id = deviceId(conversationId);
      const sender = deviceId(authenticatedDevice);
      const { id: clientId, protocol, bytes, digest } = parseEnvelope(value);
      return database.transaction(async tx => {
        await lockMember(tx, id, sender, true);
        const { rows: existing } = await tx.query(`
          SELECT seq::text AS seq, payload_digest FROM quietline.direct_sends
          WHERE conversation_id = $1 AND sender_device = $2 AND client_id = $3
        `, [id, sender, clientId]);
        if (existing.length) {
          if (existing[0].payload_digest !== digest) throw new DeliveryError(409, 'Message ID payload mismatch');
          return { seq: existing[0].seq };
        }
        const { rows: sequenceRow } = await tx.query(`
          UPDATE quietline.direct_conversations SET next_seq = next_seq + 1 WHERE id = $1
          RETURNING (next_seq - 1)::text AS seq
        `, [id]);
        const { seq } = sequenceRow[0];
        await tx.query(`
          INSERT INTO quietline.direct_sends(conversation_id, sender_device, client_id, seq, payload_digest)
          VALUES ($1, $2, $3, $4, $5)
        `, [id, sender, clientId, seq, digest]);
        const { rows: recipient } = await tx.query(`
          INSERT INTO quietline.direct_envelopes(conversation_id, seq, recipient_device, protocol, ciphertext)
          SELECT $1, $3, device_id, $4, $5 FROM quietline.direct_members
          WHERE conversation_id = $1 AND device_id <> $2
          RETURNING recipient_device
        `, [id, sender, seq, protocol, bytes]);
        if (recipient.length !== 1) throw new DeliveryError(409, 'Conversation must contain two devices');
        return { seq };
      });
    },

    async inbox(conversationId, authenticatedDevice, after = '0') {
      const id = deviceId(conversationId);
      const recipient = deviceId(authenticatedDevice);
      sequence(after);
      return database.transaction(async tx => {
        const { acknowledged } = await lockMember(tx, id, recipient, false);
        if (BigInt(after) < BigInt(acknowledged)) throw new DeliveryError(409, 'Inbox cursor predates acknowledged history');
        const { rows } = await tx.query(`
          SELECT e.seq::text AS seq, s.client_id AS "clientId", s.sender_device AS "senderDevice",
                 e.protocol, encode(e.ciphertext, 'base64') AS ciphertext
          FROM quietline.direct_envelopes e
          JOIN quietline.direct_sends s ON s.conversation_id = e.conversation_id AND s.seq = e.seq
          WHERE e.conversation_id = $1 AND e.recipient_device = $2 AND e.seq > $3
          ORDER BY e.seq LIMIT 33
        `, [id, recipient, after]);
        const entries = rows.slice(0, 32).map(row => ({...row, ciphertext: row.ciphertext.replaceAll('\n', '')}));
        return { entries, cursor: entries.at(-1)?.seq ?? after, hasMore: rows.length > 32 };
      });
    },

    async acknowledge(conversationId, authenticatedDevice, cursor) {
      const id = deviceId(conversationId);
      const recipient = deviceId(authenticatedDevice);
      sequence(cursor);
      return database.transaction(async tx => {
        const { acknowledged } = await lockMember(tx, id, recipient, true);
        if (BigInt(cursor) <= BigInt(acknowledged)) return { cursor: acknowledged };
        const { rows } = await tx.query(`
          SELECT seq FROM quietline.direct_envelopes
          WHERE conversation_id = $1 AND recipient_device = $2 AND seq = $3
        `, [id, recipient, cursor]);
        if (!rows.length) throw new DeliveryError(409, 'Cursor is outside this mailbox');
        await tx.query(`
          DELETE FROM quietline.direct_envelopes
          WHERE conversation_id = $1 AND recipient_device = $2 AND seq <= $3
        `, [id, recipient, cursor]);
        await tx.query(`
          UPDATE quietline.direct_members SET acknowledged = $3
          WHERE conversation_id = $1 AND device_id = $2
        `, [id, recipient, cursor]);
        return { cursor };
      });
    },
  };
}
