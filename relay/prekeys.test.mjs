import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createRelay} from './relay.mjs';

test('directory scopes bundles to the pair and persists monotonic publication', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quietline-prekeys-'));
  const tokens = [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')];
  const ids = [randomUUID(), randomUUID()];
  const material = randomBytes(32).toString('base64');
  const bundle = {
    registrationId: 22, deviceId: 1, preKeyId: 1, signedPreKeyId: 1, kyberId: 1,
    preKey: material, signedPreKey: material, signature: material, identity: material,
    kyberKey: material, kyberSignature: material,
  };
  let server;
  let base;
  async function open() {
    server = createRelay(join(root, 'relay.sqlite'), tokens, ids);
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
    assert.equal((await fetch(base + '/prekeys')).status, 401);
    assert.equal((await request(0, '/prekeys?peer=' + ids[0])).status, 403);
    assert.equal((await request(0, '/prekeys?peer=' + ids[1])).status, 404);
    assert.equal((await request(0, '/prekeys', {deviceId: ids[1], bundle})).status, 403);
    assert.equal((await request(1, '/prekeys', {deviceId: ids[1], bundle: {...bundle, privateKey: material}})).status, 400);
    for (let i = 0; i < 2; i++) {
      const response = await request(1, '/prekeys', {deviceId: ids[1], bundle});
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {deviceId: ids[1], generation: 1});
    }
    const next = {...bundle, preKeyId: 2, signedPreKeyId: 2, kyberId: 2};
    assert.equal((await request(1, '/prekeys', {
      deviceId: ids[1], bundle: {...next, identity: randomBytes(32).toString('base64')},
    })).status, 409);
    assert.equal((await request(1, '/prekeys', {deviceId: ids[1], bundle: next})).status, 200);
    assert.equal((await request(1, '/prekeys', {deviceId: ids[1], bundle})).status, 409);
    await close();
    await open();
    const response = await request(0, '/prekeys?peer=' + ids[1]);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {deviceId: ids[1], bundle: next});
  } finally {
    if (server?.listening) await close();
    await rm(root, {recursive: true, force: true});
  }
});
