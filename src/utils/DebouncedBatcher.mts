import Batcher from "./Batcher.mts";

export default class DebouncedBatcher<T, R> extends Batcher<T, R> {
  private timeout: NodeJS.Timeout | undefined = undefined;

  constructor(
    protected readonly delay: number,
    protected readonly fn: (buffer: T[]) => R,
  ) {
    super();
  }

  protected scheduleFlush(): void {
    clearTimeout(this.timeout);

    this.timeout = setTimeout(() => {
      this.flush();
    }, this.delay);
  }

  flush() {
    clearTimeout(this.timeout);
    if (this.buffer.length === 0) return;

    return this.call();
  }
}
