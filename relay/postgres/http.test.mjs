import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {createRelay} from '../relay.mjs';
import {createDelivery} from './delivery.mjs';

test('authenticated Android HTTP contract uses PostgreSQL for send, replay, and acknowledgement', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'quietline-pg-http-'));
  const sqlite = join(dir, 'relay.sqlite');
  const conversationId = randomUUID();
  const ids = [randomUUID(), randomUUID()];
  const tokens = ids.map(() => randomBytes(32).toString('hex'));
  const pg = new PGlite();
  let server;
  let base;
  async function open(delivery) {
    server = createRelay(sqlite, tokens, ids, undefined, Date.now, {conversationId, delivery});
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = 'http://127.0.0.1:' + server.address().port;
  }
  const close = () => new Promise(resolve => server.close(resolve));
  const request = (slot, path, body) => fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: {authorization: 'Bearer ' + tokens[slot], 'content-type': 'application/json'},
    body: body && JSON.stringify(body),
  });
  try {
    await pg.exec(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
    const delivery = createDelivery(pg);
    await delivery.createConversation(conversationId, ...ids);
    await delivery.createConversation(conversationId, ...ids);
    await assert.rejects(delivery.createConversation(conversationId, ...ids.toReversed()), {status: 409});
    await open(delivery);
    assert.equal((await fetch(base + '/inbox')).status, 401);
    const input = {clientId: randomUUID(), protocol: 'prekey', ciphertext: randomBytes(120).toString('base64')};
    const saved = await (await request(0, '/envelopes', input)).json();
    assert.deepEqual(saved, {seq: '1'});
    assert.deepEqual((await (await request(0, '/inbox')).json()).entries, []);
    const page = await (await request(1, '/inbox')).json();
    assert.deepEqual(page, {entries: [{...input, seq: '1', sender: 1}], cursor: '1', hasMore: false, typingMs: 0});
    assert.equal((await request(0, '/inbox/ack', {cursor: '1'})).status, 409);
    assert.deepEqual(await (await request(1, '/inbox/ack', {cursor: '1'})).json(), {cursor: '1'});
    await close();
    assert.throws(() => createRelay(sqlite, tokens, ids), /backend differs/);
    await open(delivery);
    assert.equal((await request(1, '/inbox?after=0')).status, 409);
    assert.deepEqual(await (await request(0, '/envelopes', input)).json(), saved);
    assert.equal((await request(0, '/envelopes', {...input, protocol: 'signal'})).status, 409);
  } finally {
    if (server?.listening) await close();
    await pg.close();
    await rm(dir, {recursive: true, force: true});
  }
});
