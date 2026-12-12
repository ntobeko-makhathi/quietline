import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createRelay} from './relay.mjs';

test('email enrollment bounds attempts, expires codes, and rotates only the enrolled slot credential', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'quietline-enrollment-'));
  const ids = [randomUUID(), randomUUID()];
  const emails = ['alice@example.test', 'bob@example.test'];
  const deliveries = [];
  const tokens = Array.from({length: 2}, () => randomBytes(32).toString('hex'));
  let stamp = 1_800_000_000_000;
  const options = {
    emails, secret: randomBytes(32).toString('hex'), now: () => stamp,
    async deliver(email, code) { deliveries.push({email, code}); },
  };
  let server;
  let base;
  async function open() {
    server = createRelay(join(directory, 'relay.sqlite'), tokens, ids, options);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = 'http://127.0.0.1:' + server.address().port;
  }
  const close = () => new Promise(resolve => server.close(resolve));
  const post = (route, body) => fetch(base + route, {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(body),
  });
  const inbox = token => fetch(base + '/inbox', {headers: {authorization: 'Bearer ' + token}});
  async function request(email) {
    const response = await post('/enroll/request', {email});
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), {accepted: true});
  }
  const verify = (email, code) => post('/enroll/verify', {email, code});

  try {
    await open();
    assert.equal((await inbox(tokens[0])).status, 401);
    await request('unknown@example.test');
    assert.equal(deliveries.length, 0);
    await request(emails[0]);
    await request(emails[0]);
    assert.equal(deliveries.length, 1);
    const first = deliveries[0].code;
    const wrong = first === '000000' ? '000001' : '000000';
    assert.equal((await verify(emails[1], first)).status, 401);
    for (let attempt = 0; attempt < 5; attempt++) assert.equal((await verify(emails[0], wrong)).status, 401);
    assert.equal((await verify(emails[0], first)).status, 401);

    stamp += 60_000;
    await request(emails[0]);
    stamp += 10 * 60_000;
    assert.equal((await verify(emails[0], deliveries[1].code)).status, 401);

    await request(emails[0]);
    const profile = await (await verify(emails[0], deliveries[2].code)).json();
    assert.equal(profile.slot, 1);
    assert.equal(profile.local, ids[0]);
    assert.equal(profile.peer, ids[1]);
    assert.match(profile.token, /^[a-f0-9]{64}$/);
    assert.equal((await verify(emails[0], deliveries[2].code)).status, 401);
    await close();
    await open();
    assert.equal((await inbox(profile.token)).status, 200);
    const envelope = {clientId: randomUUID(), protocol: 'signal', ciphertext: randomBytes(32).toString('base64')};
    const send = token => fetch(base + '/envelopes', {
      method: 'POST',
      headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'},
      body: JSON.stringify(envelope),
    });
    const firstSend = await (await send(profile.token)).json();
    assert.match(firstSend.seq, /^[1-9][0-9]*$/);

    stamp += 60_000;
    const expected = {local: ids[0], peer: ids[1], slot: 1};
    const wrongPair = {...expected, peer: randomUUID()};
    assert.equal((await post('/enroll/request', {email: emails[0], expected: wrongPair})).status, 202);
    assert.equal(deliveries.length, 3);
    assert.equal((await post('/enroll/request', {email: emails[0], expected})).status, 202);
    assert.equal(deliveries.length, 4);
    const renewal = {email: emails[0], code: deliveries[3].code};
    assert.equal((await post('/enroll/verify', {...renewal, expected: wrongPair})).status, 401);
    assert.equal((await inbox(profile.token)).status, 200);
    const rotated = await (await post('/enroll/verify', {...renewal, expected})).json();
    assert.notEqual(rotated.token, profile.token);
    assert.equal((await inbox(profile.token)).status, 401);
    assert.equal((await inbox(rotated.token)).status, 200);
    assert.deepEqual(await (await send(rotated.token)).json(), firstSend);
    assert.equal((await send(profile.token)).status, 401);
    stamp += 60_000;
    await request(emails[0]);
    stamp += 60_000;
    await request(emails[0]);
    assert.equal(deliveries.length, 5);
  } finally {
    if (server?.listening) await close();
    await rm(directory, {recursive: true, force: true});
  }
});
