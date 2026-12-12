export type Outbound = {
  clientId: string;
  protocol: 'signal' | 'prekey';
  ciphertext: string;
};
export type Inbound = Outbound & { seq: string; sender: number };

export interface NativeStore {
  // Use libsignal and atomically save the new session state and outbound envelope.
  encryptAndQueueText(text: string): Promise<void>;
  nextOutbound(): Promise<Outbound | null>;
  markAccepted(clientId: string, seq: string): Promise<void>;
  inboxCursor(): Promise<string>;
  // Authenticate and decrypt. Atomically commit session state, deduplication,
  // delivery receipt, and replay cursor. Deduplicated replays advance the cursor
  // only as far as the envelope being processed.
  applyInbound(envelope: Inbound): Promise<void>;
  // Atomically queue an encrypted read receipt if enabled and not already sent.
  queueReadReceipt(messageId: string): Promise<void>;
}

export interface Relay {
  send(envelope: Outbound): Promise<{ seq: string }>;
  acknowledgeInbox(cursor: string): Promise<void>;
  typing?(value: boolean): Promise<void>;
  inbox(after: string): Promise<{ entries: Inbound[]; hasMore: boolean; typingMs?: number }>;
}

export function createMessaging(store: NativeStore, relay: Relay) {
  let acknowledged = '0';
  async function acknowledge(cursor: string) {
    if (cursor === acknowledged) return;
    await relay.acknowledgeInbox(cursor);
    acknowledged = cursor;
  }

  let queue: Promise<unknown> = Promise.resolve();

  function serialize<T>(job: () => Promise<T>): Promise<T> {
    const run = queue.then(job);
    queue = run.catch(() => undefined);
    return run;
  }

  return {
    sendText(text: string) {
      if (!text.trim()) return Promise.reject(new Error('Message is empty'));
      return serialize(() => store.encryptAndQueueText(text));
    },
    markRead(messageId: string) {
      return serialize(() => store.queueReadReceipt(messageId));
    },
    reportTyping(value: boolean) {
      return relay.typing?.(value) ?? Promise.resolve();
    },
    sync() {
      return serialize(async () => {
        async function flush() {
          for (let sent = 0; sent < 32; sent++) {
            const envelope = await store.nextOutbound();
            if (!envelope) return false;
            const accepted = await relay.send(envelope);
            await store.markAccepted(envelope.clientId, accepted.seq);
          }
          return Boolean(await store.nextOutbound());
        }

        const before = await store.inboxCursor();
        await acknowledge(before);

        // Reserve space for automatic delivery receipts before processing a page.
        if (await flush()) return { more: true };
        const page = await relay.inbox(before);
        for (const envelope of page.entries) await store.applyInbound(envelope);
        if (page.entries.length) await acknowledge(await store.inboxCursor());
        const pending = await flush();
        return { more: page.hasMore || pending, typingMs: page.typingMs ?? 0 };
      });
    },
  };
}
