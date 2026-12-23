import { RecordTuple } from "record-tuple";
import Wire from "../query/Wire.js";
import Column from "./Column.js";

/** One component of a group key: the column its values encode through
 * (undefined for a value with no column, already its wire form), the name
 * a refusal gives it, and its alias in the object form. */
export type BucketEntry = {
  readonly column: Column.Any | undefined;
  readonly label: string;
  readonly alias: string | undefined;
};

export type BucketShape = "bare" | "tuple" | "object";

type Pair = { readonly key: unknown; readonly value: unknown };

/** A lookup key that cannot be this container's shape (a bare value for an
 * object pick, a tuple of the wrong length, an object missing an alias):
 * a miss, as on a Map, before any component is encoded. */
const miss = Symbol("Buckets.miss");

/** The structurally keyed container `groupBy` returns, keyed by WIRE form
 * through the pick's columns (docs/designing/custom-columns.md "Group keys
 * intern by wire form"). The stored key is each component encoded through
 * its column (what the door does to a condition value), checked to be JSON,
 * and reduced to what equal temporal values share (`Column.keyOf`:
 * durations of one length have one key, where the database groups them so),
 * shaped like the decoded key; record-tuple interns that plain
 * shape. The decoded key is kept beside the bucket and is what iteration
 * yields, and `get`/`has`/`delete` encode the key they are given the same
 * way, so a lookup by a fresh Temporal value, a plain json object, or a
 * decoded instance finds its bucket with nothing registered anywhere.
 * For those kinds bucket equality is the "same value" the matcher's `eq`
 * means; every other kind meets by its wire form. A component that is not JSON after encoding (a
 * declared column whose decoded value has no codec, a driver Date) is
 * refused naming the key. */
class Buckets<E extends readonly [unknown, unknown]> extends RecordTuple.Map<E> {
  constructor(
    private readonly shape: BucketShape,
    private readonly components: readonly BucketEntry[],
    /** Whether the database groups durations by length, as Postgres'
     * `interval` does. One that stores them as text returns a group per
     * spelling, and one key for two of its groups would lose one. */
    private readonly durationsByLength: boolean,
  ) {
    super();
  }

  /** The decoded key's components, aligned with the entries, or `miss`
   * when the key is not this container's shape. */
  private split(key: unknown): readonly unknown[] | typeof miss {
    if (this.shape === "bare") return [key];
    if (this.shape === "tuple")
      return Array.isArray(key) && key.length === this.components.length ? key : miss;
    if (key === null || typeof key !== "object" || Array.isArray(key)) return miss;
    const object = key as { readonly [alias: string]: unknown };
    return this.components.every((entry) => entry.alias! in object)
      ? this.components.map((entry) => object[entry.alias!])
      : miss;
  }

  /** The wire key: each component encoded through its column and checked
   * to be JSON, shaped like the decoded key; `miss` for a key of the wrong
   * shape. A component the column's own encode refuses (a Date handed to
   * a text column, an instance a hand-rolled declaration cannot encode) is
   * refused by the key's name too, as the wire check names it. */
  private wire(key: unknown): unknown {
    const components = this.split(key);
    if (components === miss) return miss;
    const encoded = components.map((component, i) => {
      const entry = this.components[i]!;
      const position = `groupBy key "${entry.label}"`;
      let value: unknown;
      try {
        value = Column.encode(entry.column, component);
      } catch (error) {
        throw new Error(
          `${position}: the value does not encode through its column: ` +
            `${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      Wire.assert(value, position);
      const byText =
        !this.durationsByLength &&
        entry.column !== undefined &&
        Column.info(entry.column).kind === "duration";
      return byText ? value : Column.keyOf(entry.column, value);
    });
    if (this.shape === "bare") return encoded[0];
    if (this.shape === "tuple") return encoded;
    return Object.fromEntries(this.components.map((entry, i) => [entry.alias!, encoded[i]]));
  }

  private pairs(): readonly Pair[] {
    return [...(super.values() as Iterable<Pair>)];
  }

  /** Map's own upsert: the bucket under a key, or the one `callback`
   * builds, stored under that key. Overridden so the key is encoded once,
   * where `get` then `set` would encode it twice. */
  override getOrInsertComputed(key: E[0], callback: (key: E[0]) => E[1]): E[1] {
    const wire = this.wire(key);
    const found = super.get(wire as never) as Pair | undefined;
    if (found !== undefined) return found.value as E[1];
    const value = callback(key);
    this.store(wire, key, value);
    return value;
  }

  override get<Key extends E[0]>(key: Key): RecordTuple.Map.Value<E, Key> | undefined {
    const wire = this.wire(key);
    if (wire === miss) return undefined;
    const pair = super.get(wire as never) as Pair | undefined;
    return pair?.value as RecordTuple.Map.Value<E, Key> | undefined;
  }

  override has(key: E[0]): boolean {
    const wire = this.wire(key);
    return wire !== miss && super.has(wire as never);
  }

  override set<Key extends E[0]>(key: Key, value: RecordTuple.Map.Value<E, Key>): this {
    this.store(this.wire(key), key, value);
    return this;
  }

  override delete(key: E[0]): boolean {
    const wire = this.wire(key);
    return wire !== miss && super.delete(wire as never);
  }

  /** Stores a pair under its wire key. Only core sets, with keys of the
   * pick's own shape, so a mismatch here is a bug and is refused. */
  private store(wire: unknown, key: unknown, value: unknown): void {
    if (wire === miss)
      throw new Error(`groupBy: a key of the wrong shape for a "${this.shape}" pick cannot be stored.`);
    super.set(wire as never, { key, value } as never);
  }

  override entries(): MapIterator<RecordTuple.Map.Pair<E>> {
    return this.pairs()
      .map((pair) => [pair.key, pair.value] as RecordTuple.Map.Pair<E>)
      .values() as unknown as MapIterator<RecordTuple.Map.Pair<E>>;
  }

  override keys(): MapIterator<E[0]> {
    return this.pairs()
      .map((pair) => pair.key as E[0])
      .values() as unknown as MapIterator<E[0]>;
  }

  override values(): MapIterator<E[1]> {
    return this.pairs()
      .map((pair) => pair.value as E[1])
      .values() as unknown as MapIterator<E[1]>;
  }

  override forEach(
    callback: (value: E[1], key: E[0], map: Map<E[0], E[1]>) => void,
    thisArg?: unknown,
  ): void {
    for (const pair of this.pairs()) callback.call(thisArg, pair.value as E[1], pair.key as E[0], this);
  }

  override [Symbol.iterator](): MapIterator<RecordTuple.Map.Pair<E>> {
    return this.entries();
  }
}

export default Buckets;
