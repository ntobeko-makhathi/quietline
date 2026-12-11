import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createRelay } from './relay.mjs';
import { createEndpoint } from './signal-fixture.mjs';

test('Signal prekey message survives relay restart and recipient sends encrypted receipts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'quietline-signal-'));
  const path = join(dir, 'relay.sqlite');
  const tokens = Array.from({ length: 2 }, () => randomBytes(32).toString('hex'));
  const alice = createEndpoint();
  const bob = createEndpoint();
  let server;
  let base;
  async function open() {
    server = createRelay(path, tokens);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  }
  async function request(device, route, body) {
    const response = await fetch(base + route, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${tokens[device]}`, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  const close = () => new Promise(resolve => server.close(resolve));

  try {
    await alice.establish(bob.address, bob.createPublicBundle());
    const text = { type: 'text', text: 'A real Signal ciphertext crossed the relay.' };
    const encrypted = await alice.encrypt(bob.address, text);
    assert.equal(encrypted.protocol, 'prekey');
    await open();
    const accepted = await request(0, '/envelopes', encrypted);
    assert.deepEqual(await request(0, '/envelopes', encrypted), accepted);
    await close();
    await open();

    const { entries } = await request(1, '/inbox');
    assert.equal(entries.length, 1);
    const bytes = Buffer.from(entries[0].ciphertext, 'base64');
    assert.equal(bytes.includes(Buffer.from(text.text)), false);
    const corrupt = Buffer.from(bytes);
    corrupt[corrupt.length - 1] ^= 1;
    await assert.rejects(bob.decrypt(alice.address, { ...entries[0], ciphertext: corrupt.toString('base64') }));
    assert.deepEqual(await bob.decrypt(alice.address, entries[0]), text);

    for (const type of ['delivered', 'read']) {
      const receipt = { type, target: encrypted.clientId };
      const outgoing = await bob.encrypt(alice.address, receipt);
      assert.equal(outgoing.protocol, 'signal');
      await request(1, '/envelopes', outgoing);
    }
    const replay = await request(0, '/inbox');
    assert.equal(replay.entries.length, 2);
    for (const [index, type] of ['delivered', 'read'].entries()) {
      assert.deepEqual(await alice.decrypt(bob.address, replay.entries[index]), { type, target: encrypted.clientId });
    }

    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const stored = db.prepare('SELECT ciphertext FROM envelopes ORDER BY seq').all();
      assert.equal(stored.length, 3);
      assert.equal(stored[0].ciphertext, encrypted.ciphertext);
      assert.ok(stored.every(row => !Buffer.from(row.ciphertext, 'base64').includes(Buffer.from(text.text))));
    } finally {
      db.close();
    }
    const replacement = createEndpoint();
    await assert.rejects(alice.establish(bob.address, replacement.createPublicBundle()));
  } finally {
    if (server?.listening) await close();
    await rm(dir, { recursive: true, force: true });
  }
});
