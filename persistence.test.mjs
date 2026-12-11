import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openEndpoint } from './endpoint-store.mjs';
import { createMessaging } from './mobile.ts';
import { createRelay } from './relay.mjs';

test('both endpoints recover after restart and an ambiguous send preserves one message', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'quietline-endpoints-'));
  const tokens = Array.from({ length: 2 }, () => randomBytes(32).toString('hex'));
  const keys = Array.from({ length: 2 }, () => randomBytes(32));
  const paths = ['alice.sqlite', 'bob.sqlite'].map(name => join(dir, name));
  const server = createRelay(join(dir, 'relay.sqlite'), tokens);
  const endpoints = [null, null];
  let dropAck = false;

  function open(index) {
    endpoints[index] = openEndpoint(paths[index], keys[index], {
      localSlot: index + 1, readReceipts: true,
    });
    return endpoints[index];
  }
  async function close(index) {
    await endpoints[index].close();
    endpoints[index] = null;
  }

  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    function client(index, endpoint) {
      async function request(route, body) {
        const response = await fetch(base + route, {
          method: body ? 'POST' : 'GET',
          headers: { authorization: 'Bearer ' + tokens[index], 'content-type': 'application/json' },
          body: body && JSON.stringify(body),
        });
        assert.equal(response.status, 200);
        return response.json();
      }
      return {
        request,
        messaging: createMessaging(endpoint, {
          async send(envelope) {
            const accepted = await request('/envelopes', envelope);
            if (index === 0 && dropAck) throw new Error('Simulated lost acknowledgement');
            return accepted;
          },
          inbox: after => request('/inbox?after=' + after),
        }),
      };
    }

    let alice = open(0);
    let bob = open(1);
    await alice.configurePeer(bob.address);
    await bob.configurePeer(alice.address);
    await alice.establish(await bob.createPublicBundle());
    await close(1);

    let a = client(0, alice);
    const sample = 'The recipient was offline when this message was sent.';
    await a.messaging.sendText(sample);
    const queued = await alice.nextOutbound();
    dropAck = true;
    await assert.rejects(a.messaging.sync(), /lost acknowledgement/);
    await close(0);

    assert.throws(() => openEndpoint(paths[0], randomBytes(32), { localSlot: 1 }));
    assert.equal((await readFile(paths[0])).includes(Buffer.from(sample)), false);
    alice = open(0);
    a = client(0, alice);
    assert.deepEqual(await alice.nextOutbound(), queued);
    dropAck = false;
    await a.messaging.sync();
    assert.equal(await alice.nextOutbound(), null);

    bob = open(1);
    let b = client(1, bob);
    const inbox = await b.request('/inbox');
    assert.equal(inbox.entries.length, 1);
    assert.equal(inbox.entries[0].ciphertext, queued.ciphertext);
    await b.messaging.sync();
    await bob.applyInbound(inbox.entries[0]);
    assert.equal((await bob.messages()).length, 1);
    assert.equal((await bob.messages())[0].text, sample);
    await close(1);

    await a.messaging.sync();
    assert.equal((await alice.messages())[0].status, 'delivered');
    bob = open(1);
    b = client(1, bob);
    assert.equal(await bob.inboxCursor(), inbox.cursor);
    await b.messaging.markRead(queued.clientId);
    await b.messaging.markRead(queued.clientId);
    await b.messaging.sync();
    assert.equal((await a.request('/inbox')).entries.length, 2);
    await a.messaging.sync();
    assert.equal((await alice.messages())[0].status, 'read');
  } finally {
    await Promise.all(endpoints.map(endpoint => endpoint?.close()));
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
