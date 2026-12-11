import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createRelay } from './relay.mjs';

test('isolates inboxes, deduplicates retries and replays after restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'quietline-'));
  const tokens = [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')];
  const path = join(dir, 'relay.sqlite');
  let server;
  let base;
  async function open() {
    server = createRelay(path, tokens);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = 'http://127.0.0.1:' + server.address().port;
  }
  const close = () => new Promise(resolve => server.close(resolve));
  const request = (device, route, body) => fetch(base + route, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: 'Bearer ' + tokens[device], 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  try {
    await open();
    assert.equal((await fetch(base + '/inbox')).status, 401);
    const opaque = { clientId: randomUUID(), protocol: 'prekey', ciphertext: randomBytes(64).toString('base64') };
    const first = await (await request(0, '/envelopes', opaque)).json();
    const second = await (await request(0, '/envelopes', opaque)).json();
    assert.deepEqual(first, second);
    assert.equal((await request(0, '/envelopes', { ...opaque, text: 'plaintext' })).status, 400);
    assert.equal((await request(0, '/envelopes', { ...opaque, protocol: 'signal' })).status, 409);
    assert.deepEqual((await (await request(0, '/inbox')).json()).entries, []);
    const later = { ...opaque, clientId: randomUUID(), protocol: 'signal' };
    const last = await (await request(0, '/envelopes', later)).json();
    await close();
    await open();
    const page = await (await request(1, '/inbox')).json();
    assert.deepEqual(page.entries.map(entry => entry.seq), [first.seq, last.seq]);
    assert.equal(page.entries[0].ciphertext, opaque.ciphertext);
    assert.deepEqual((await (await request(1, '/inbox?after=' + last.seq)).json()).entries, []);
  } finally {
    if (server?.listening) await close();
    await rm(dir, { recursive: true, force: true });
  }
});
