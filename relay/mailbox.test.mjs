import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {createRelay} from './relay.mjs';

test('only the recipient prunes ciphertext, while lost-ack retries keep the original sequence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quietline-mailbox-'));
  const database = join(root, 'relay.sqlite');
  const tokens = [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')];
  let server;
  let base;
  async function open() {
    server = createRelay(database, tokens);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = 'http://127.0.0.1:' + server.address().port;
  }
  const close = () => new Promise(resolve => server.close(resolve));
  function request(slot, path, payload) {
    return fetch(base + path, {
      method: payload ? 'POST' : 'GET',
      headers: {authorization: 'Bearer ' + tokens[slot], 'content-type': 'application/json'},
      body: payload && JSON.stringify(payload),
    });
  }
  try {
    await open();
    const envelope = {clientId: randomUUID(), protocol: 'signal', ciphertext: randomBytes(32).toString('base64')};
    const {seq} = await (await request(0, '/envelopes', envelope)).json();
    const newer = {...envelope, clientId: randomUUID()};
    const second = await (await request(0, '/envelopes', newer)).json();
    assert.equal((await request(0, '/inbox/ack', {cursor: seq})).status, 409);
    assert.equal((await request(1, '/inbox/ack', {cursor: '99999'})).status, 409);
    assert.deepEqual(await (await request(1, '/inbox/ack', {cursor: seq})).json(), {cursor: seq});
    const inspection = new DatabaseSync(database, {readOnly: true});
    try {
      assert.equal(inspection.prepare('SELECT count(*) AS n FROM envelopes WHERE client_id = ?').get(envelope.clientId).n, 0);
    } finally {
      inspection.close();
    }
    await close();
    await open();
    assert.deepEqual(await (await request(1, '/inbox/ack', {cursor: seq})).json(), {cursor: seq});
    assert.equal((await request(1, '/inbox?after=0')).status, 409);
    const page = await (await request(1, '/inbox?after=' + seq)).json();
    assert.deepEqual(page.entries.map(row => row.seq), [second.seq]);
    assert.deepEqual(await (await request(0, '/envelopes', envelope)).json(), {seq});
    assert.equal((await request(0, '/envelopes', {...envelope, protocol: 'prekey'})).status, 409);
  } finally {
    if (server?.listening) await close();
    await rm(root, {recursive: true, force: true});
  }
});
