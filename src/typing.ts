// Accept a boolean only. Draft content stays in the composer.
export function createTypingReporter(report: (typing: boolean) => Promise<void>, now = Date.now) {
  let sharing = false;
  let advertisedUntil = 0;
  let nextUpdate = 0;

  function send(typing: boolean) {
    // Typing is best-effort and does not enter the durable message outbox.
    void report(typing).catch(() => undefined);
  }

  function clear() {
    if (advertisedUntil > now()) send(false);
    advertisedUntil = 0;
    nextUpdate = 0;
  }

  return {
    enable(enabled: boolean) {
      sharing = enabled;
      if (!sharing) clear();
    },
    edited(hasDraft: boolean) {
      if (!sharing) return;
      if (!hasDraft) {
        clear();
        return;
      }
      const stamp = now();
      if (stamp < nextUpdate) return;
      advertisedUntil = stamp + 7000;
      nextUpdate = stamp + 2500;
      send(true);
    },
    clear,
  };
}
