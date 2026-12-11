import { useEffect, useState } from 'react';
import { api, ws } from '@appdeploy/client';

type Side = 'host' | 'guest';
type Envelope = { id: string; data: string };
type Event = { id: string; side: Side } & (
  | { type: 'text'; text: string }
  | { type: 'delivered' | 'read'; target: string }
);
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
const encode = new TextEncoder();
const decode = new TextDecoder();
const current = () => new URLSearchParams(location.hash.slice(1));

async function openRoom(secret: string) {
  const raw = Uint8Array.from(secret.match(/../g) ?? [], s => parseInt(s, 16));
  const room = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', raw)));
  const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
  return { room, key };
}

async function seal(
  room: string,
  key: CryptoKey,
  event: Event
): Promise<Envelope> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encode.encode(room + event.id) },
    key,
    encode.encode(JSON.stringify(event))
  );
  return {
    id: event.id,
    data: btoa(String.fromCharCode(...iv, ...new Uint8Array(data))),
  };
}

async function unseal(
  room: string,
  key: CryptoKey,
  envelope: Envelope
): Promise<Event | null> {
  try {
    const data = Uint8Array.from(atob(envelope.data), c => c.charCodeAt(0));
    const opened = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: data.slice(0, 12),
        additionalData: encode.encode(room + envelope.id),
      },
      key,
      data.slice(12)
    );
    const event = JSON.parse(decode.decode(opened)) as Event;
    if (event.id !== envelope.id || !['host', 'guest'].includes(event.side))
      return null;
    if (event.type === 'text' && typeof event.text === 'string') return event;
    if (
      ['delivered', 'read'].includes(event.type) &&
      'target' in event &&
      typeof event.target === 'string'
    )
      return event;
    return null;
  } catch {
    return null;
  }
}

function Conversation({ secret, side }: { secret: string; side: Side }) {
  const [session, setSession] =
    useState<Awaited<ReturnType<typeof openRoom>>>();
  const [events, setEvents] = useState<Event[]>([]);
  const [draft, setDraft] = useState('');
  const [status, setStatus] = useState('Connecting');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [retry, setRetry] = useState(0);
  const [inviteVisible, setInviteVisible] = useState(false);
  const peer = side === 'host' ? 'guest' : 'host';
  const invite = new URL(location.href);
  invite.hash = new URLSearchParams({ key: secret, side: peer }).toString();
  const storageKey = session
    ? 'quietline-outbox-' + session.room + '-' + side
    : '';

  useEffect(() => {
    let active = true;
    void openRoom(secret)
      .then(value => {
        if (active) setSession(value);
      })
      .catch(() => setStatus('Encryption unavailable'));
    return () => {
      active = false;
    };
  }, [secret]);

  useEffect(() => {
    if (!session) return;
    const { room, key } = session;
    let active = true;
    let revisions = 0;
    let subscribed = false;
    setStatus('Connecting');
    setPending(Boolean(localStorage.getItem(storageKey)));
    const connection = ws.connect({ readyTimeoutMs: 8000 });
    async function refresh() {
      const revision = ++revisions;
      try {
        const { data } = await api.post('/api/history', { room });
        const rows = await Promise.all(
          (data.entries as Envelope[]).map(entry => unseal(room, key, entry))
        );
        if (active && revision === revisions) {
          setEvents(rows.filter((row): row is Event => row !== null));
          if (rows.includes(null))
            setNotice('An envelope could not be authenticated.');
        }
      } catch {
        if (active && revision === revisions)
          setNotice('History unavailable. Reconnect to retry.');
      }
    }
    void refresh();
    connection.onMessage(message => {
      if (
        message.type === 'entity.update' &&
        message.payload?.entity_type === 'conversation' &&
        message.payload?.entity_id === room &&
        active
      )
        void refresh();
    });
    connection.onClose(() => {
      if (active) setStatus('Disconnected');
    });
    connection.onError(() => {
      if (active) setStatus('Disconnected');
    });
    void connection.ready
      .then(async () => {
        if (!active) return;
        const payload = {
          room,
          connection_id: connection.connectionId,
          entity_type: 'conversation',
          entity_id: room,
        };
        await api.post('/api/subscriptions', payload);
        if (!active) {
          await api.post('/api/subscriptions/remove', payload);
          return;
        }
        subscribed = true;
        setStatus('Connected');
        await refresh();
      })
      .catch(() => {
        if (active) setStatus('Disconnected');
      });
    return () => {
      active = false;
      if (subscribed) {
        void api
          .post('/api/subscriptions/remove', {
            room,
            connection_id: connection.connectionId,
            entity_type: 'conversation',
            entity_id: room,
          })
          .catch(() => undefined);
      }
      connection.disconnect();
    };
  }, [session, retry, storageKey]);

  async function submit(event?: Event) {
    if (!session || busy) return;
    setBusy(true);
    setNotice('');
    try {
      const stored = localStorage.getItem(storageKey);
      let envelope: Envelope;
      if (stored) {
        if (event) throw new Error('Retry the queued event first.');
        envelope = JSON.parse(stored) as Envelope;
      } else if (event) {
        envelope = await seal(session.room, session.key, event);
        localStorage.setItem(storageKey, JSON.stringify(envelope));
        setPending(true);
        if (event.type === 'text') setDraft('');
      } else {
        return;
      }
      await api.post('/api/messages', { room: session.room, ...envelope });
      localStorage.removeItem(storageKey);
      setPending(false);
      const decoded = await unseal(session.room, session.key, envelope);
      if (decoded)
        setEvents(old =>
          old.some(row => row.id === decoded.id) ? old : [...old, decoded]
        );
    } catch {
      setNotice(
        'Could not send. Retry the queued event or start a fresh test chat if this one is full.'
      );
    } finally {
      setBusy(false);
    }
  }

  function receiptFor(id: string, sender: Side) {
    const matches = events.filter(
      row => row.side !== sender && row.type !== 'text' && row.target === id
    );
    return matches.some(row => row.type === 'read')
      ? 'read'
      : matches.some(row => row.type === 'delivered')
        ? 'delivered'
        : 'sent';
  }

  return (
    <section className="chat" aria-label="Test conversation">
      <header className="bar">
        <div>
          <strong>Test conversation</strong>
          <span>
            {side === 'host' ? 'Host' : 'Guest'} · {status}
          </span>
        </div>
        <button
          className="soft"
          onClick={() => setInviteVisible(!inviteVisible)}
        >
          Invite link
        </button>
      </header>
      {inviteVisible && (
        <div className="share">
          <label htmlFor="invite">
            Open this link in another browser to join as {peer}.
          </label>
          <input
            id="invite"
            readOnly
            value={invite.href}
            onFocus={e => e.currentTarget.select()}
          />
          <button
            className="soft"
            onClick={() => {
              void navigator.clipboard
                .writeText(invite.href)
                .then(() => setNotice('Invite copied.'))
                .catch(() =>
                  setNotice('Select the invite link and copy it manually.')
                );
            }}
          >
            Copy invite
          </button>
          <small>Anyone with this link can read and send test messages.</small>
        </div>
      )}
      <div className="stream" aria-live="polite">
        {!events.some(row => row.type === 'text') && (
          <div className="empty">
            <h2>Send a test message</h2>
            <p>
              Open the invite in another browser to test delivery and receipts.
            </p>
          </div>
        )}
        {events.map(row => {
          if (row.type !== 'text') return null;
          const own = row.side === side;
          const receipt = receiptFor(row.id, row.side);
          return (
            <article key={row.id} className={own ? 'bubble own' : 'bubble'}>
              <p>{row.text}</p>
              {own ? (
                <small>
                  {receipt === 'read'
                    ? 'Read'
                    : receipt === 'delivered'
                      ? 'Delivered'
                      : 'Sent'}
                </small>
              ) : (
                receipt !== 'read' && (
                  <button
                    className="receipt"
                    disabled={busy || pending}
                    onClick={() =>
                      void submit({
                        id: crypto.randomUUID(),
                        side,
                        type: receipt === 'sent' ? 'delivered' : 'read',
                        target: row.id,
                      })
                    }
                  >
                    {receipt === 'sent' ? 'Confirm delivery' : 'Mark as read'}
                  </button>
                )
              )}
            </article>
          );
        })}
      </div>
      <footer>
        {notice && <p role="status">{notice}</p>}        {status === 'Disconnected' && (
          <button className="soft" onClick={() => setRetry(retry + 1)}>
            Reconnect
          </button>
        )}
        {pending && (
          <button
            className="soft"
            disabled={busy}
            onClick={() => void submit()}
          >
            Retry queued event
          </button>
        )}
        <form
          onSubmit={e => {
            e.preventDefault();
            if (draft.trim() && !pending)
              void submit({
                id: crypto.randomUUID(),
                side,
                type: 'text',
                text: draft.trim(),
              });
          }}
        >
          <input
            aria-label="Test message"
            placeholder="Write a test message…"
            maxLength={1500}
            value={draft}
            onChange={e => setDraft(e.target.value)}
          />
          <button disabled={!session || !draft.trim() || pending || busy}>
            Send
          </button>
        </form>
      </footer>
    </section>
  );
}

export default function App() {
  const [route, setRoute] = useState(current);
  useEffect(() => {
    const change = () => setRoute(current());
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);
  const secret = route.get('key') ?? '';
  const side = route.get('side');
  return (
    <main>
      <header className="brand">
        <div>
          <span className="mark" aria-hidden="true">
            Q
          </span>
          <strong>Quietline</strong>
        </div>
        <button
          className="soft"
          onClick={() => {
            location.hash = new URLSearchParams({
              key: hex(crypto.getRandomValues(new Uint8Array(32))),
              side: 'host',
            }).toString();
          }}
        >
          New test chat
        </button>
      </header>
      <p className="banner">
        Browser prototype · Use sample text only. Invite links carry a shared
        key. Signal sessions and account verification are still pending.
      </p>
      {/^[a-f0-9]{64}$/.test(secret) &&
      (side === 'host' || side === 'guest') ? (
        <Conversation key={secret + side} secret={secret} side={side} />
      ) : (
        <section className="welcome">
          <h1>A quiet place to chat</h1>
          <p>
            Start a test chat or open an invite link from the other browser.
          </p>
        </section>
      )}
    </main>
  );
}
