import type Adapter from "./query/Adapter.js";
import type Matcher from "./query/Matcher.js";

// Library-level configuration and execution scoping. All scoping is explicit
// argument passing — never AsyncLocalStorage (not isomorphic). Resolution
// order for a query's adapter: explicit `.on(adapter)` > per-model override
// (`User.adapter = ...`) > the default configured here.
namespace Orm {
  export type Configuration = {
    adapter?: Adapter;
    /** App-level matcher extension: custom ops / semantics for in-memory
     * condition evaluation. Wins over adapter-shipped semantics. */
    matcher?: Matcher.Extension;
  };

  export const config: Configuration = {};

  export const configure = (options: Configuration): void => {
    Object.assign(config, options);
  };

  export const adapter = (): Adapter => {
    if (!config.adapter)
      throw new Error(
        "No adapter configured. Call Orm.configure({ adapter }) once at " +
          "startup, set a per-model override (User.adapter = ...), or bind " +
          "one explicitly with User.on(adapter).",
      );
    return config.adapter;
  };

  /**
   * Sugar over the default adapter's `transaction` capability. Route chains
   * through the scoped adapter explicitly: `User.on(tx).where(...)`. Records
   * loaded inside capture `tx` as their executor, so lazy loads read
   * consistently within the transaction — and refuse to run after it
   * completes rather than silently escaping it.
   */
  export const transaction = async <T>(
    fn: (tx: Adapter) => Promise<T>,
  ): Promise<T> => {
    const base = adapter();
    if (!base.transaction)
      throw new Error(
        "The configured adapter does not support transactions (no " +
          "`transaction` capability). HTTP-style adapters typically don't; " +
          "run this against a database-backed adapter.",
      );
    let finish = () => {};
    try {
      return await base.transaction((inner) => {
        const [tx, done] = guard(inner);
        finish = done;
        return fn(tx);
      });
    } finally {
      finish();
    }
  };

  const guard = (inner: Adapter): [Adapter, () => void] => {
    let done = false;
    const check = () => {
      if (done)
        throw new Error(
          "This transaction has completed; a record loaded inside it tried " +
            "to run a query through it (usually a lazy association load). " +
            "Preload what you need inside the transaction, or re-query " +
            "outside it.",
        );
    };
    const tx: Adapter = {
      select: (query) => {
        check();
        return inner.select(query);
      },
      count: (query) => {
        check();
        return inner.count(query);
      },
      update: (query) => {
        check();
        return inner.update(query);
      },
      delete: (query) => {
        check();
        return inner.delete(query);
      },
      ...(inner.subscribe
        ? {
            subscribe: (query: Parameters<NonNullable<Adapter["subscribe"]>>[0], onRows: Parameters<NonNullable<Adapter["subscribe"]>>[1]) => {
              check();
              return inner.subscribe!(query, onRows);
            },
          }
        : {}),
      // A nested transaction JOINS the current one (the Rails default): the
      // callback runs against the same guarded adapter, needing no adapter
      // capability, never leaking the raw inner adapter, and completing only
      // when the OUTER transaction does.
      transaction: async <T>(fn: (nested: Adapter) => Promise<T>) => {
        check();
        return fn(tx);
      },
      ...(inner.matcher ? { matcher: inner.matcher } : {}),
    };
    return [tx, () => (done = true)];
  };
}

export default Orm;
