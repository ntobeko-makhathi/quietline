import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';

const cooldown = 60_000;
const lifetime = 10 * 60_000;
const day = 24 * 60 * 60_000;
const maxSends = 5;
const validEmail = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const hashToken = value => createHash('sha256').update(value).digest('hex');

export function createEnrollment(db, transaction, identities, options) {
  const { emails, secret, deliver, now = Date.now } = options;
  if (!identities || !Array.isArray(emails) || emails.length !== 2 || typeof deliver !== 'function'
    || typeof secret !== 'string' || !/^[a-f0-9]{64}$/i.test(secret)) {
    throw new Error('Enrollment requires paired UUIDs, email destinations, a signing secret, and a mailer');
  }
  const slots = emails.map(email => email.trim().toLowerCase());
  if (slots[0] === slots[1] || slots.some(email => email.length > 254 || !validEmail.test(email))) {
    throw new Error('Configure two distinct email addresses');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS enrollment_challenges (
      slot INTEGER PRIMARY KEY, challenge TEXT NOT NULL, verifier TEXT NOT NULL,
      expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL, sent_at INTEGER NOT NULL,
      window_at INTEGER NOT NULL, sends INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS enrolled_tokens (
      slot INTEGER PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE
    );
  `);
  const challengeFor = db.prepare('SELECT * FROM enrollment_challenges WHERE slot = ?');
  const clear = db.prepare("UPDATE enrollment_challenges SET verifier = '', expires_at = 0 WHERE slot = ? AND challenge = ?");
  const failAttempt = db.prepare('UPDATE enrollment_challenges SET attempts = attempts + 1 WHERE slot = ?');
  const store = db.prepare(`
    INSERT INTO enrollment_challenges(slot, challenge, verifier, expires_at, attempts, sent_at, window_at, sends)
    VALUES (?, ?, ?, ?, 0, ?, ?, ?)
    ON CONFLICT(slot) DO UPDATE SET challenge=excluded.challenge, verifier=excluded.verifier,
      expires_at=excluded.expires_at, attempts=0, sent_at=excluded.sent_at,
      window_at=excluded.window_at, sends=excluded.sends
  `);
  const issue = db.prepare(`
    INSERT INTO enrolled_tokens(slot, token_hash) VALUES (?, ?)
    ON CONFLICT(slot) DO UPDATE SET token_hash=excluded.token_hash
  `);
  const lookup = db.prepare('SELECT slot FROM enrolled_tokens WHERE token_hash = ?');
  const verifier = (id, code) =>
    createHmac('sha256', Buffer.from(secret, 'hex')).update(id + ':' + code).digest('hex');

  function account(body) {
    if (typeof body?.email !== 'string' || body.email.length > 254) return 0;
    const slot = slots.indexOf(body.email.trim().toLowerCase()) + 1;
    if (!slot || body.expected === undefined) return slot;
    const expected = body.expected;
    return expected && expected.slot === slot && expected.local === identities[slot - 1]
      && expected.peer === identities[2 - slot] ? slot : 0;
  }

  return {
    authenticate(token) {
      return lookup.get(hashToken(token))?.slot;
    },

    request(body) {
      const slot = account(body);
      const stamp = now();
      const attempt = slot ? transaction(() => {
        const old = challengeFor.get(slot);
        if (old && stamp - old.sent_at < cooldown) return null;
        const sameWindow = old && stamp - old.window_at < day;
        if (sameWindow && old.sends >= maxSends) return null;
        const id = randomUUID();
        const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
        store.run(slot, id, verifier(id, code), stamp + lifetime, stamp,
          sameWindow ? old.window_at : stamp, sameWindow ? old.sends + 1 : 1);
        return { id, code };
      }) : null;
      if (attempt) {
        void Promise.resolve().then(() => deliver(slots[slot - 1], attempt.code)).catch(() => {
          // Preserve the cooldown. This callback may run after the relay has shut down.
          try { clear.run(slot, attempt.id); } catch {}
        });
      }
    },

    verify(body) {
      const slot = account(body);
      if (!slot || typeof body?.code !== 'string' || !/^\d{6}$/.test(body.code)) return null;
      return transaction(() => {
        const row = challengeFor.get(slot);
        if (!row || row.expires_at <= now() || row.attempts >= 5) return null;
        const candidate = verifier(row.challenge, body.code);
        if (!timingSafeEqual(Buffer.from(row.verifier, 'hex'), Buffer.from(candidate, 'hex'))) {
          failAttempt.run(slot);
          return null;
        }
        const token = randomBytes(32).toString('hex');
        issue.run(slot, hashToken(token));
        clear.run(slot, row.challenge);
        return { token, local: identities[slot - 1], peer: identities[2 - slot], slot };
      });
    },
  };
}
