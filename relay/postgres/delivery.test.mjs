import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createDelivery } from './delivery.mjs';

test('ordered offline replay, isolation, and retry receipts survive store reopen', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'quietline-pg-'));
  let db = new PGlite(dir);
  try {
    const schema = await readFile(new URL('./schema.sql', import.meta.url), 'utf8');
    await db.exec(schema);
    await db.exec(schema);
    let store = createDelivery(db);
    const [id, a, b, outsider] = Array.from({length: 4}, () => randomUUID());
    await store.createConversation(id, a, b);
    const inputs = Array.from({length: 34}, () => ({
      clientId: randomUUID(), protocol: 'signal', ciphertext: randomBytes(96).toString('base64'),
    }));
    const writes = await Promise.all(inputs.map(envelope => store.send(id, a, envelope)));
    assert.deepEqual(writes.map(row => Number(row.seq)).sort((x, y) => x - y),
      Array.from({length: 34}, (_, i) => i + 1));
    const repeated = await Promise.all(Array.from({length: 6}, () => store.send(id, a, inputs[0])));
    assert.ok(repeated.every(row => row.seq === writes[0].seq));
    const reverse = await store.send(id, b, inputs[0]);
    assert.equal(reverse.seq, '35');

    await assert.rejects(store.inbox(id, outsider), {status: 404});
    assert.deepEqual((await store.inbox(id, a)).entries.map(row => row.seq), ['35']);
    await assert.rejects(store.acknowledge(id, a, '1'), {status: 409});
    const page = await store.inbox(id, b);
    assert.equal(page.entries.length, 32);
    assert.equal(page.entries[0].ciphertext, inputs.find(e => e.clientId === page.entries[0].clientId).ciphertext);
    assert.equal(page.cursor, '32');
    assert.equal(page.hasMore, true);

    await store.acknowledge(id, b, page.cursor);
    const { rows } = await db.query("SELECT count(*)::int AS count FROM quietline.direct_envelopes WHERE recipient_device = $1", [b]);
    assert.equal(rows[0].count, 2);
    await db.close();
    db = new PGlite(dir);
    store = createDelivery(db);

    const remaining = await store.inbox(id, b, '32');
    assert.deepEqual(remaining.entries.map(row => row.seq), ['33', '34']);
    assert.equal(remaining.hasMore, false);
    assert.deepEqual(await store.acknowledge(id, b, '32'), {cursor: '32'});
    await assert.rejects(store.inbox(id, b, '0'), {status: 409});
    assert.deepEqual(await store.send(id, a, inputs[0]), writes[0]);
    await assert.rejects(store.send(id, a, {...inputs[0], protocol: 'prekey'}), {status: 409});
  } finally {
    await db.close();
    await rm(dir, {recursive: true, force: true});
  }
});

test('failing to route aborts the send and does not consume a sequence', async () => {
  const db = new PGlite();
  try {
    await db.exec(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
    const store = createDelivery(db);
    const [id, a, b] = Array.from({length: 3}, () => randomUUID());
    await db.query('INSERT INTO quietline.direct_conversations(id) VALUES ($1)', [id]);
    await db.query('INSERT INTO quietline.direct_members(conversation_id, device_id, slot) VALUES ($1, $2, 1)', [id, a]);
    const envelope = {clientId: randomUUID(), protocol: 'prekey', ciphertext: randomBytes(16).toString('base64')};
    await assert.rejects(store.send(id, a, envelope), {status: 409});
    await db.query('INSERT INTO quietline.direct_members(conversation_id, device_id, slot) VALUES ($1, $2, 2)', [id, b]);
    assert.deepEqual(await store.send(id, a, envelope), {seq: '1'});
  } finally {
    await db.close();
  }
});
