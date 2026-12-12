import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createRelay} from './relay.mjs';

test('typing flags are authenticated, visible only to the peer, and ephemeral', async () => {
  const root = await mkdtemp(join(tmpdir(), 'quietline-typing-'));
  const tokens = [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')];
  let time = 10_000;
  let server;
  let base;
  async function open() {
    server = createRelay(join(root, 'relay.sqlite'), tokens, undefined, undefined, () => time);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = 'http://127.0.0.1:' + server.address().port;
  }
  const close = () => new Promise(resolve => server.close(resolve));
  function request(slot, path, body) {
    return fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: {authorization: 'Bearer ' + tokens[slot], 'content-type': 'application/json'},
      body: body && JSON.stringify(body),
    });
  }
  const remaining = async slot => (await (await request(slot, '/inbox')).json()).typingMs;
  try {
    await open();
    assert.equal((await fetch(base + '/typing', {method: 'POST'})).status, 401);
    assert.equal((await request(0, '/typing', {typing: true, draft: 'private'})).status, 400);
    assert.equal(await remaining(1), 0);
    assert.equal((await request(0, '/typing', {typing: true})).status, 200);
    assert.equal(await remaining(0), 0);
    assert.equal(await remaining(1), 7000);
    time += 7000;
    assert.equal(await remaining(1), 0);
    await request(0, '/typing', {typing: true});
    await request(0, '/typing', {typing: false});
    assert.equal(await remaining(1), 0);
    await request(0, '/typing', {typing: true});
    await close();
    await open();
    assert.equal(await remaining(1), 0);
  } finally {
    if (server?.listening) await close();
    await rm(root, {recursive: true, force: true});
  }
});
