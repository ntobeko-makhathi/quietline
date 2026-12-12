import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createMessaging, type Inbound, type NativeStore, type Relay} from '../../src/messaging.ts';

test('mailbox acknowledgement follows durable native apply and is retried after interruption', async () => {
  let cursor = '0';
  let failCommit = true;
  let failAck = true;
  const order: string[] = [];
  const envelope: Inbound = {seq: '7', sender: 2, clientId: 'sample', protocol: 'signal', ciphertext: 'sample'};
  const store: NativeStore = {
    async encryptAndQueueText() {},
    async nextOutbound() { return null; },
    async markAccepted() {},
    async inboxCursor() { return cursor; },
    async queueReadReceipt() {},
    async applyInbound(item) {
      order.push('apply:' + item.seq);
      if (failCommit) throw new Error('commit failed');
      cursor = item.seq;
    },
  };
  const relay: Relay = {
    async send() { throw new Error('unexpected send'); },
    async inbox(after) {
      order.push('load:' + after);
      return {entries: after === '0' ? [envelope] : [], hasMore: false};
    },
    async acknowledgeInbox(value) {
      order.push('ack:' + value);
      assert.equal(value, cursor);
      if (failAck) throw new Error('ack failed');
    },
  };
  const messaging = createMessaging(store, relay);
  await assert.rejects(messaging.sync(), /commit failed/);
  assert.deepEqual(order, ['load:0', 'apply:7']);
  failCommit = false;
  await assert.rejects(messaging.sync(), /ack failed/);
  assert.deepEqual(order.slice(2), ['load:0', 'apply:7', 'ack:7']);
  failAck = false;
  await createMessaging(store, relay).sync();
  assert.deepEqual(order.slice(5), ['ack:7', 'load:7']);
});
