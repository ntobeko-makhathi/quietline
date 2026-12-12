const idleDelay = 4000;
const drainDelay = 250;
const initialBackoff = 2000;
const maxBackoff = 30000;

type Timer = ReturnType<typeof setTimeout>;
type Result = {more: boolean};
export type SyncStatus = 'synced' | 'retrying' | 'blocked';

export function createForegroundSync(
  sync: () => Promise<Result>,
  onStatus: (status: SyncStatus, error?: unknown) => void,
  isPermanent: (error: unknown) => boolean,
  timers = {set: setTimeout, clear: clearTimeout},
) {
  let active = false;
  let closed = false;
  let inFlight = false;
  let requested = false;
  let timer: Timer | undefined;
  let failures = 0;

  function clear() {
    if (timer !== undefined) {
      timers.clear(timer);
      timer = undefined;
    }
  }

  function schedule(delay: number) {
    clear();
    if (!active || closed) return;
    timer = timers.set(() => {
      timer = undefined;
      void run();
    }, delay);
  }

  async function run() {
    if (inFlight || !active || closed) return;
    inFlight = true;
    requested = false;
    let next: number | undefined;
    try {
      const result = await sync();
      failures = 0;
      if (active && !closed) onStatus('synced');
      next = result.more ? drainDelay : idleDelay;
    } catch (error) {
      if (isPermanent(error)) {
        requested = false;
        if (active && !closed) onStatus('blocked', error);
      } else {
        next = Math.min(maxBackoff, initialBackoff * 2 ** Math.min(failures, 4));
        failures++;
        if (active && !closed) onStatus('retrying', error);
      }
    } finally {
      inFlight = false;
      if (requested) schedule(0);
      else if (next !== undefined) schedule(next);
    }
  }

  function request() {
    if (closed || !active) return;
    if (inFlight) requested = true;
    else schedule(0);
  }

  return {
    request,
    setActive(value: boolean) {
      if (value === active || closed) return;
      active = value;
      if (active) request();
      else {
        clear();
        requested = false;
      }
    },
    close() {
      closed = true;
      clear();
    },
  };
}
