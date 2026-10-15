import type Adapter from "./query/Adapter.js";
import type Matcher from "./query/Matcher.js";

/**
 * The app-level type registry — the same declaration-merging pattern as
 * redux's `DefaultRootState`. Register the concrete adapter type once and
 * everything the library hands back (`Orm.adapter()`, the `tx` in
 * `Orm.transaction`) carries it, no generics threading:
 *
 *     declare module "@repo/orm" {
 *       interface Registry {
 *         adapter: KyselyAdapter<Database>;
 *       }
 *     }
 *
 * Unregistered, everything falls back to the plain `Adapter` interface.
 */
export interface Registry {}

// Library-level configuration and execution scoping. All scoping is explicit
// argument passing — never AsyncLocalStorage (not isomorphic). Resolution
// order for a query's adapter: explicit `.on(adapter)` > per-model override
// (`User.adapter = ...`) > the default configured here.
namespace Orm {
  /** The registered default-adapter type ([[Registry]]), or `Adapter` when
   * the app registered none. Registering a non-Adapter is a loud error type
   * rather than a silent fallback. */
  export type DefaultAdapter = Registry extends { adapter: infer A }
    ? A extends Adapter
      ? A
      : {
          "the registered adapter type does not implement Adapter": A;
        }
    : Adapter;

  /** A type-level refusal, in the ecosystem's shape (Drizzle's
   * `DrizzleTypeError`): a branded object carrying the message, RETURNED
   * by the surface that cannot be offered so the error reads at the point
   * of use, and hover shows the sentence. Under the Effect-first rework
   * the same refusal is the E channel of a `Pending<never, TypeError<...>>`
   * (effect.md "Type-level refusals"). */
  export type TypeError<Message extends string> = {
    readonly "~orm.typeError": Message;
  };

  /** The registered type-affecting settings ([[Registry]] `settings`) — the
   * second use of the declaration-merge pattern after the adapter, and the
   * home for any future setting that loadedness types must see:
   *
   *     declare module "@repo/orm" {
   *       interface Registry { settings: { matcher: { enabled: false } } }
   *     }
   */
  export type Settings = Registry extends { settings: infer S } ? S : {};

  /** Undeclared metadata: any key, `unknown` value — so tooling metadata
   * works before an app declares its shape, just untyped on read. */
  type OpenMeta = { readonly [key: string]: unknown };

  /**
   * The app's declared SCOPE metadata ([[Registry]] `scopeMeta`) — the bag
   * `Model.scope(fn, { meta })` carries and `Model.scopes` reads back. The
   * ORM never interprets a key of it; core's own scope vocabulary is
   * `narrows`, which lives beside `meta`, not in it:
   *
   *     declare module "@repo/orm" {
   *       interface Registry {
   *         scopeMeta: { title?: string; expose?: boolean };
   *       }
   *     }
   *
   * Declared, the definition site is checked (a typo is an unknown key) and
   * reads are typed. Undeclared, the bag is open.
   */
  export type ScopeMeta = Registry extends { scopeMeta: infer M }
    ? M extends object
      ? M
      : { "the registered scope metadata is not an object type": M }
    : OpenMeta;

  /** The app's declared COLUMN metadata ([[Registry]] `columnMeta`) — the bag
   * `Column.meta({ ... })` attaches and `Column.info`/`Model.columns` read
   * back, on the same terms as [[ScopeMeta]]. Core's own column vocabulary
   * (kind, primaryKey, tags) is separate: those are `Column.Info` fields. */
  export type ColumnMeta = Registry extends { columnMeta: infer M }
    ? M extends object
      ? M
      : { "the registered column metadata is not an object type": M }
    : OpenMeta;

  /** Whether DERIVED preload serving is on (`settings.matcher.enabled`,
   * default true): serving a chained subset by matcher-filtering loaded
   * rows in memory. Disabled, only exact-identity and full-set-bare
   * accesses serve — every derived chain types (and runs) as a lazy
   * database query. The gate points are the exact-vs-derived split in
   * Record.ts (`ChainServed`, the serves phantom's exact channel) — the
   * same split the per-scope opacity brand rides. */
  export type MatcherServingEnabled = Settings extends {
    matcher: { enabled: infer E extends boolean };
  }
    ? E
    : true;

  export type Configuration = {
    /** The default adapter. Checked against the registered type ([[Registry]])
     * so a configured adapter that doesn't live up to the registration —
     * which code reading `Orm.adapter()` will assume — fails here, at the
     * one place the promise is made. */
    adapter?: DefaultAdapter;
    /** App-level matcher extension: custom ops / semantics for in-memory
     * condition evaluation. Wins over adapter-shipped semantics. Also home
     * of the `enabled` switch over the matcher's one IMPLICIT use — derived
     * preload serving ("never serve a subset the database didn't literally
     * return"). Loadedness types read the setting from the [[Registry]]
     * `settings` channel, so this field is TYPED as the registered literal:
     * a runtime value contradicting the registration (which would make
     * loadedness types lie in the crash direction) fails to compile here,
     * at the one place the promise is made. Explicit matcher uses —
     * FakeAdapter query evaluation, registered `ops` — are not governed. */
    matcher?: Matcher.Extension & { readonly enabled?: MatcherServingEnabled };
    /** The default delimiter of `Column.PolymorphicRef.delimited()` columns
     * that declare none (built-in ":"). The layout itself is declared by
     * the columns, never configured. */
    polymorphic?: {
      readonly delimiter?: string;
    };
    /** Annotation members' visibility to plain JavaScript (spread, keys,
     * snapshots; annotations.md): the program default, overridden per spec
     * by `Preload.annotate(..., { enumerable })`. Built-in default true. */
    annotations?: {
      readonly enumerable?: boolean;
    };
  };

  export const config: Configuration = {};

  export const configure = (options: Configuration): void => {
    Object.assign(config, options);
  };

  export const adapter = (): DefaultAdapter => {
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
    fn: (tx: DefaultAdapter) => Promise<T>,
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

  const guard = (inner: Adapter): [DefaultAdapter, () => void] => {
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
    // The guard PROTOTYPE-DELEGATES to the inner adapter: only the Adapter
    // query surface is wrapped with the completion check; anything else the
    // concrete adapter exposes (a typed `db`, composition helpers like the
    // kysely adapter's `filter`) rides through untouched — which is what lets
    // `tx` honestly carry the registered adapter type. Direct escape hatches
    // (`tx.db.updateTable(...)`) bypass the completion check by construction.
    const overrides: Adapter = {
      capabilities: inner.capabilities,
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
    };
    const tx: Adapter = Object.assign(Object.create(inner), overrides);
    return [tx as DefaultAdapter, () => (done = true)];
  };
}

export default Orm;
