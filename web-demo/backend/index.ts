import { db, router, json, error, ws } from '@appdeploy/sdk';

type Envelope = { id: string; data: string };
type Room = {
  id: string;
  version: number;
  entries: Envelope[];
  listeners: string[];
};
type Input = Partial<Envelope & { room: string; connection_id: string }>;

async function getRoom(id: string) {
  const [room] = await db.get<Room>('lab_rooms', [id], { consistent: true });
  return room;
}

async function change(
  id: string,
  update: (room: Room) => Partial<Room> | null
) {
  await db.tx.add('lab_rooms', [
    { id, version: 0, entries: [], listeners: [] },
  ]);
  for (let attempt = 0; attempt < 5; attempt++) {
    const room = await getRoom(id);
    if (!room) throw new Error('Room unavailable');
    const patch = update(room);
    if (!patch) return room;
    const record = { ...patch, version: room.version + 1 };
    const [ok] = await db.tx.update(
      'lab_rooms',
      [{ id, record, if: { version: room.version } }],
      { patch: true }
    );
    if (ok) return { ...room, ...record };
  }
  throw new Error('Room busy. Retry the action.');
}

const validRoom = (id?: string): id is string =>
  typeof id === 'string' && /^[a-f0-9]{64}$/.test(id);

export const handler = router({
  'GET /api/_healthcheck': [async () => json({ message: 'Success' })],
  'POST /api/history': [
    async ({ body }) => {
      const { room } = (body || {}) as Input;
      if (!validRoom(room)) return error('Invalid conversation', 400);
      return json({ entries: (await getRoom(room))?.entries ?? [] });
    },
  ],
  'POST /api/subscriptions': [
    async ({ body }) => {
      const { room, connection_id } = (body || {}) as Input;
      if (
        !validRoom(room) ||
        typeof connection_id !== 'string' ||
        !/^[\w+=/-]{1,128}$/.test(connection_id)
      ) {
        return error('Invalid subscription', 400);
      }
      await change(room, current => ({
        listeners: [
          ...current.listeners.filter(id => id !== connection_id),
          connection_id,
        ].slice(-8),
      }));
      return json({ ok: true });
    },
  ],
  'POST /api/subscriptions/remove': [
    async ({ body }) => {
      const { room, connection_id } = (body || {}) as Input;
      if (!validRoom(room) || typeof connection_id !== 'string')
        return error('Invalid subscription', 400);
      if (await getRoom(room)) {
        await change(room, current => ({
          listeners: current.listeners.filter(id => id !== connection_id),
        }));
      }
      return json({ ok: true });
    },
  ],
  'POST /api/messages': [
    async ({ body }) => {
      const { room, id, data } = (body || {}) as Input;
      if (
        !validRoom(room) ||
        typeof id !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(id) ||
        typeof data !== 'string' ||
        data.length < 40 ||
        data.length > 12000 ||
        !/^[A-Za-z0-9+/=]+$/.test(data)
      ) {
        return error('Invalid envelope', 400);
      }
      const saved = await change(room, current => {
        if (current.entries.some(entry => entry.id === id)) return null;
        if (current.entries.length >= 18) return null;
        return { entries: [...current.entries, { id, data }] };
      });
      const existing = saved.entries.find(entry => entry.id === id);
      if (!existing)
        return error('This test conversation is full. Start a new one.', 409);
      if (existing.data !== data)
        return error('Envelope ID already in use', 409);
      if (saved.listeners.length) {
        await ws
          .send(saved.listeners, {
            v: 1,
            type: 'entity.update',
            payload: {
              entity_type: 'conversation',
              entity_id: room,
              data: { changed: true },
            },
          })
          .catch(() => undefined);
      }
      return json({ id });
    },
  ],
});
