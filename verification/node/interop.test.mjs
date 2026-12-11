import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { KEMPublicKey, PreKeyBundle, ProtocolAddress, PublicKey } from '@signalapp/libsignal-client';
import { createEndpoint } from './signal-fixture.mjs';
import { createRelay } from '../../relay/relay.mjs';
import { decodeFrame, encodeFrame } from './event.mjs';

const run = promisify(execFile);
const bytes = value => Buffer.from(value, 'base64');

test('Node sends Signal ciphertext to a reopened Java endpoint, which replies through the relay', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'quietline-interop-'));
  const tokens = [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')];
  const server = createRelay(join(dir, 'relay.sqlite'), tokens);
  try {
    const nodePeer = createEndpoint();
    const javaName = randomUUID();
    const javaAddress = ProtocolAddress.new(javaName, 1);
    async function java(command, ...args) {
      const { stdout } = await run('java', [
        '-cp', process.env.QUIETLINE_TEST_CLASSPATH, 'com.quietline.mobile.InteropPeer',
        command, join(dir, 'java.state'), javaName, nodePeer.address.name(), ...args,
      ]);
      return stdout.trim().split('\t');
    }
    const [registration, device, preId, pre, signedId, signed, signature, identity, kyberId, kyber, kyberSignature] =
      await java('bundle');
    await nodePeer.establish(javaAddress, PreKeyBundle.new(
      Number(registration), Number(device), Number(preId), PublicKey.deserialize(bytes(pre)),
      Number(signedId), PublicKey.deserialize(bytes(signed)), bytes(signature),
      PublicKey.deserialize(bytes(identity)), Number(kyberId),
      KEMPublicKey.deserialize(bytes(kyber)), bytes(kyberSignature),
    ));
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    async function request(slot, route, body) {
      const response = await fetch(base + route, {
        method: body ? 'POST' : 'GET',
        headers: { authorization: 'Bearer ' + tokens[slot], 'content-type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      assert.equal(response.status, 200);
      return response.json();
    }

    const text = 'Lumela · Quietline 🌱';
    const id = randomUUID();
    const outbound = await nodePeer.encryptBytes(javaAddress, encodeFrame(id, { type: 'text', text }), id);
    await request(0, '/envelopes', outbound);
    const [arrival] = (await request(1, '/inbox')).entries;
    await assert.rejects(java('receive', arrival.seq, randomUUID(), arrival.protocol, arrival.ciphertext), /authentication failed/);
    const [decodedText, replyId, protocol, ciphertext] = await java(
      'receive', arrival.seq, arrival.clientId, arrival.protocol, arrival.ciphertext,
    );
    assert.equal(bytes(decodedText).toString(), text);
    await request(1, '/envelopes', { clientId: replyId, protocol, ciphertext });
    const [receipt] = (await request(0, '/inbox')).entries;
    assert.deepEqual(decodeFrame(await nodePeer.decryptBytes(javaAddress, receipt), receipt.clientId),
      { type: 'delivered', target: id });
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
