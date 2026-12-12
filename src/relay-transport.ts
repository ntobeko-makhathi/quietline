import type { Inbound, Outbound, Relay } from './messaging.ts';

const sequence = /^(0|[1-9][0-9]{0,18})$/;
const clientId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function validInbound(row: Inbound): boolean {
  return row && typeof row.seq === 'string' && sequence.test(row.seq) &&
    (row.sender === 1 || row.sender === 2) &&
    typeof row.clientId === 'string' && clientId.test(row.clientId) &&
    (row.protocol === 'signal' || row.protocol === 'prekey') &&
    typeof row.ciphertext === 'string' && row.ciphertext.length > 0 && row.ciphertext.length <= 22000;
}

export class RelayResponseError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export type RelayRequest = (url: string, options: {
  body?: string;
  signal: AbortSignal;
}) => Promise<{ status: number; body: string }>;

export function createRelayTransport(
  origin: string,
  // Mobile integration must provide a native transport that disables redirects.
  request: RelayRequest,
): Relay {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Configure a clean HTTPS relay URL');
  }
  const base = url.href.replace(/\/$/, '');

  async function call(path: string, body?: Outbound | { cursor: string } | { typing: boolean }) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await request(base + path, {
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      if (response.status === 409 && (path.startsWith('/inbox?') || path === '/inbox/ack')) {
        throw new RelayResponseError(409, 'This device’s saved inbox cursor does not match the relay.');
      }
      if (response.status < 200 || response.status >= 300) throw new RelayResponseError(response.status, 'Relay request failed (' + response.status + ').');
      return JSON.parse(response.body);
    } finally {
      clearTimeout(timeout);
    }
  }

  return {
    async send(envelope) {
      const data = await call('/envelopes', envelope);
      if (typeof data?.seq !== 'string' || !sequence.test(data.seq) || data.seq === '0') {
        throw new Error('Invalid relay acknowledgement');
      }
      return { seq: data.seq };
    },

    async acknowledgeInbox(cursor) {
      if (!sequence.test(cursor)) throw new Error('Invalid local cursor');
      const ack = await call('/inbox/ack', { cursor });
      if (ack?.cursor !== cursor) throw new Error('Unexpected mailbox acknowledgement');
    },

    async typing(value) {
      await call('/typing', { typing: value });
    },

    async inbox(after) {
      if (!sequence.test(after)) throw new Error('Invalid local cursor');
      const page = await call('/inbox?after=' + after);
      if (!Array.isArray(page?.entries) || page.entries.length > 32 || typeof page.hasMore !== 'boolean') {
        throw new Error('Invalid relay page');
      }
      let cursor = BigInt(after);
      for (const row of page.entries as Inbound[]) {
        if (!validInbound(row) || BigInt(row.seq) <= cursor) throw new Error('Invalid relay envelope order');
        cursor = BigInt(row.seq);
      }
      if (page.cursor !== cursor.toString() || (page.hasMore && page.entries.length === 0)) {
        throw new Error('Invalid relay replay cursor');
      }
      const typingMs = page.typingMs;
      return {
        entries: page.entries,
        hasMore: page.hasMore,
        typingMs: Number.isInteger(typingMs) && typingMs >= 0 && typingMs <= 7000 ? typingMs : 0,
      };
    },
  };
}
