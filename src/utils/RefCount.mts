import EventEmitter from "./EventEmitter.mts";

export default class RefCount<T> extends EventEmitter<[["create", T]]> {
  private count = 0;

  private subject: T | null = null;
  get weakRef() {
    return this.subject;
  }

  constructor(
    private create: () => T,
    private cleanup: (subject: T) => void,
  ) {
    super();
  }

  aquire() {
    ++this.count;
    if (this.count === 1)
      try {
        this.subject = this.create();
        this.emit("create", this.subject as any);
      } catch (e) {
        const wrapperError = new Error(`RefCount.create failed with: ${e}`, {
          cause: e,
        });
        console.error(wrapperError);
        throw wrapperError;
      }
    return this.subject!;
  }
  release() {
    if (this.count < 1)
      throw new Error("RefCount: Tried to release more refs than aquired.");

    --this.count;
    if (this.count === 0)
      try {
        this.cleanup(this.subject!);
        this.subject = null;
      } catch (e) {
        throw new Error(`RefCount.destroy failed with: ${e}`, { cause: e });
      }
  }
}
