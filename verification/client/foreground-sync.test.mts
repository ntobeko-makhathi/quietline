import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createForegroundSync} from '../../src/foreground-sync.ts';

function clock() {
  let nextId = 0;
  const jobs = new Map<number, {action: () => void; delay: number}>();
  const timers = {
    set(action: () => void, delay: number) {
      const id = ++nextId;
      jobs.set(id, {action, delay});
      return id;
    },
    clear(id: number) { jobs.delete(id); },
  } as unknown as NonNullable<Parameters<typeof createForegroundSync>[3]>;
  return {
    timers,
    delays: () => [...jobs.values()].map(job => job.delay),
    async tick() {
      const first = jobs.entries().next().value;
      assert.ok(first);
      const [id, job] = first;
      jobs.delete(id);
      job.action();
      await new Promise<void>(resolve => setImmediate(resolve));
    },
  };
}

test('foreground sync backs off, resets on success, and stops scheduling while backgrounded', async () => {
  const fake = clock();
  const status: string[] = [];
  let failures = 6;
  const sync = createForegroundSync(async () => {
    if (failures-- > 0) throw new Error('offline');
    return {more: false};
  }, state => status.push(state), () => false, fake.timers);
  assert.deepEqual(fake.delays(), []);
  sync.setActive(true);
  assert.deepEqual(fake.delays(), [0]);
  for (const delay of [2000, 4000, 8000, 16000, 30000, 30000]) {
    await fake.tick();
    assert.deepEqual(fake.delays(), [delay]);
  }
  await fake.tick();
  assert.deepEqual(fake.delays(), [4000]);
  assert.equal(status.at(-1), 'synced');
  sync.setActive(false);
  sync.request();
  assert.deepEqual(fake.delays(), []);
  sync.setActive(true);
  assert.deepEqual(fake.delays(), [0]);
  sync.close();
  assert.deepEqual(fake.delays(), []);
});

test('in-flight work is coalesced and cleanup suppresses scheduling and status updates', async () => {
  const fake = clock();
  let finish: ((result: {more: boolean}) => void) | undefined;
  let runs = 0;
  const statuses: string[] = [];
  const sync = createForegroundSync(() => {
    runs++;
    return new Promise(resolve => { finish = resolve; });
  }, status => statuses.push(status), () => false, fake.timers);
  sync.setActive(true);
  await fake.tick();
  sync.request();
  sync.request();
  assert.equal(runs, 1);
  assert.deepEqual(fake.delays(), []);
  finish?.({more: true});
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(fake.delays(), [0]);
  await fake.tick();
  assert.equal(runs, 2);
  sync.close();
  finish?.({more: true});
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(fake.delays(), []);
  assert.deepEqual(statuses, ['synced']);
});

test('permanent errors stop automatic retries, and manual sync can recover', async () => {
  const fake = clock();
  const status: string[] = [];
  let blocked = true;
  const sync = createForegroundSync(async () => {
    if (blocked) throw new Error('unauthorized');
    return {more: true};
  }, state => status.push(state), error => error instanceof Error && error.message === 'unauthorized', fake.timers);
  sync.setActive(true);
  await fake.tick();
  assert.deepEqual(fake.delays(), []);
  assert.deepEqual(status, ['blocked']);
  blocked = false;
  sync.request();
  await fake.tick();
  assert.deepEqual(status, ['blocked', 'synced']);
  assert.deepEqual(fake.delays(), [250]);
});
