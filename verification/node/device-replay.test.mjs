import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { createRelay } from '../../relay/relay.mjs';

const run = promisify(execFile);

test('two Java endpoints recover offline delivery and receipts across processes and relay restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'quietline-device-replay-'));
  const tokens = Array.from({ length: 2 }, () => randomBytes(32).toString('hex'));
  const names = [randomUUID(), randomUUID()];
  let server;
  let base;
  async function startRelay() {
    server = createRelay(join(directory, 'relay.sqlite'), tokens, names);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = 'http://127.0.0.1:' + server.address().port;
  }
  const stopRelay = () => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
  async function peer(slot, command, ...args) {
    const { stdout } = await run('java', [
      '-cp', process.env.QUIETLINE_TEST_CLASSPATH,
      'com.quietline.mobile.InteropPeer', command,
      join(directory, 'endpoint-' + slot),
      names[slot], names[1 - slot], ...args,
    ]);
    return stdout.trim();
  }
  async function relay(slot, route, payload) {
    const response = await fetch(base + route, {
      method: payload ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + tokens[slot], 'content-type': 'application/json' },
      body: payload && JSON.stringify(payload),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  function envelope(line) {
    const [clientId, protocol, ciphertext] = line.split('\t');
    assert.ok(clientId && protocol && ciphertext);
    return { clientId, protocol, ciphertext };
  }
  const apply = (slot, row) => peer(slot, 'apply', row.seq, row.clientId, row.protocol, row.ciphertext);
  try {
    await startRelay();
    const fields = ['registrationId', 'deviceId', 'preKeyId', 'preKey', 'signedPreKeyId', 'signedPreKey',
      'signature', 'identity', 'kyberId', 'kyberKey', 'kyberSignature'];
    const numeric = new Set(['registrationId', 'deviceId', 'preKeyId', 'signedPreKeyId', 'kyberId']);
    const values = (await peer(1, 'bundle')).split('\t');
    const bundle = Object.fromEntries(fields.map((key, index) => [key, numeric.has(key) ? Number(values[index]) : values[index]]));
    await relay(1, '/prekeys', { deviceId: names[1], bundle });
    const published = await relay(0, '/prekeys?peer=' + names[1]);
    assert.deepEqual(published, { deviceId: names[1], bundle });
    await peer(0, 'establish', fields.map(key => published.bundle[key]).join('\t'));
    const content = 'An offline Signal message 🌱';
    const send = envelope(await peer(0, 'queue', content));
    const accepted = await relay(0, '/envelopes', send);
    // Simulate losing the acknowledgement, then restart both sender and relay.
    await stopRelay();
    await startRelay();
    const retried = envelope(await peer(0, 'pending'));
    assert.deepEqual(retried, send);
    assert.deepEqual(await relay(0, '/envelopes', retried), accepted);

    const bobInbox = (await relay(1, '/inbox')).entries;
    assert.equal(bobInbox.length, 1);
    await apply(1, bobInbox[0]);
    await apply(1, bobInbox[0]);
    await relay(1, '/inbox/ack', { cursor: bobInbox[0].seq });
    assert.deepEqual(await relay(0, '/envelopes', retried), accepted);
    const [, receivedStatus, received] = (await peer(1, 'chat')).split('\t');
    assert.equal(receivedStatus, 'delivered');
    assert.equal(Buffer.from(received, 'base64').toString('utf8'), content);

    const delivery = envelope(await peer(1, 'pending'));
    await relay(1, '/envelopes', delivery);
    await peer(1, 'accepted', delivery.clientId);
    const deliveryRow = (await relay(0, '/inbox')).entries[0];
    await apply(0, deliveryRow);
    await relay(0, '/inbox/ack', { cursor: deliveryRow.seq });
    await peer(0, 'accepted', send.clientId);
    assert.equal((await peer(0, 'chat')).split('\t')[1], 'delivered');

    await peer(1, 'read', send.clientId);
    await peer(1, 'read', send.clientId);
    const read = envelope(await peer(1, 'pending'));
    await relay(1, '/envelopes', read);
    await peer(1, 'accepted', read.clientId);
    assert.equal(await peer(1, 'pending'), '');
    const readRows = (await relay(0, '/inbox?after=' + deliveryRow.seq)).entries;
    assert.equal(readRows.length, 1);
    await apply(0, readRows[0]);
    await relay(0, '/inbox/ack', { cursor: readRows[0].seq });
    assert.equal((await peer(0, 'chat')).split('\t')[1], 'read');
  } finally {
    if (server?.listening) await stopRelay();
    await rm(directory, { recursive: true, force: true });
  }
});
