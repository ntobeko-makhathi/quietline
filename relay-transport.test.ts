import test from 'node:test';
import assert from 'node:assert/strict';
import { createRelayTransport } from './relay-transport.ts';

const id = '10959420-e452-4040-97ac-d41cf13e9752';
const sample = { clientId: id, protocol: 'prekey' as const, ciphertext: 'YWJj' };
const row = { ...sample, sender: 1, seq: '9007199254740993' };
const origin = 'https://relay.example';

test('sends only the envelope and preserves bigint sequences as strings', async () => {
  const transport = createRelayTransport(origin, async () => 'device', async (path, options) => {
    assert.equal(path, origin + '/envelopes');
    assert.equal((options?.headers as Record<string, string>).Authorization, 'Bearer device');
    assert.equal(options?.redirect, 'error');
    assert.deepEqual(JSON.parse(options?.body as string), sample);
    return Response.json({ seq: row.seq });
  });
  assert.deepEqual(await transport.send(sample), { seq: row.seq });
});

test('validates ordered replay including sequences past Number.MAX_SAFE_INTEGER', async () => {
  const originCursor = '9007199254740992';
  const transport = createRelayTransport(origin, async () => 'device', async path => {
    assert.equal(path, origin + '/inbox?after=' + originCursor);
    return Response.json({ entries: [row], cursor: row.seq, hasMore: false });
  });
  assert.deepEqual(await transport.inbox(originCursor), { entries: [row], hasMore: false });
});

test('rejects insecure URLs, malformed receipts, and mismatched cursors', async () => {
  assert.throws(() => createRelayTransport('http://relay.example', async () => 'device', fetch));
  const transport = createRelayTransport(origin, async () => 'device', async path =>
    String(path).endsWith('/envelopes')
      ? Response.json({ seq: 1 })
      : Response.json({ entries: [row], cursor: '7', hasMore: false })
  );
  await assert.rejects(transport.send(sample), /Invalid relay acknowledgement/);
  await assert.rejects(transport.inbox('0'), /Invalid relay replay cursor/);
});

test('the messaging entry point fails closed without a complete native Signal module', async () => {
  const { connectQuietline } = await import('./native-bridge.ts');
  assert.throws(() => connectQuietline({}, origin, async () => 'device', fetch), /native Signal module/);
});
