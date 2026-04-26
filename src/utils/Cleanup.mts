import Chainable from "./Chainable.mts";

export default class Cleanup {
  static current() {
    return Cleanup.scopeStack.at(-1);
  }

  private static scopeStack: Cleanup[] = [];

  private cleanups: (() => void)[] = [];

  collect = Chainable.create(
    Chainable.wrapFactory(({ patchTimers = false }) => (fn: () => void) => {
      const originalSetTimeout = setTimeout;
      const originalSetInterval = setInterval;
      if (patchTimers) {
        globalThis.setTimeout = ((fn, timeout) => {
          const timeoutId = originalSetTimeout(fn, timeout);
          this.add(() => clearTimeout(timeoutId));
          return timeoutId;
        }) as typeof setTimeout<any[]> as typeof setTimeout;
        globalThis.setInterval = ((fn, interval) => {
          const intervalId = originalSetInterval(fn, interval);
          this.add(() => clearInterval(intervalId));
          return intervalId;
        }) as typeof setInterval<any[]> as typeof setInterval;
      }

      Cleanup.scopeStack.push(this);

      try {
        return fn();
      } finally {
        Cleanup.scopeStack.pop();
        if (patchTimers) {
          globalThis.setTimeout = originalSetTimeout;
          globalThis.setInterval = originalSetInterval;
        }
      }
    }),
    { patchTimers: { patchTimers: true } },
  );

  setTimeout(fn: () => void, timeout: number) {
    const timeoutId = setTimeout(fn, timeout);
    this.add(() => clearTimeout(timeoutId));
    return timeoutId;
  }

  setInterval(fn: () => void, interval: number) {
    const intervalId = setInterval(fn, interval);
    this.add(() => clearInterval(intervalId));
    return intervalId;
  }

  add(cleanup: () => void) {
    this.cleanups.push(cleanup);
  }

  dispose() {
    for (const cleanup of this.cleanups) {
      cleanup();
    }
  }
}
