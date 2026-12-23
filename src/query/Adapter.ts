import { Effect } from "effect";
import CustomCondition from "./CustomCondition.js";
import type Column from "../model/Column.js";
import Derived from "./Derived.js";
import type EffectPromise from "./EffectPromise.js";
import type Failure_ from "./Failure.js";
import type Orm from "../Orm.js";
import type Matcher from "./Matcher.js";
import type Query from "./Query.js";

// The execution boundary. The library builds IR; an adapter runs it — kysely,
// an HTTP endpoint (the IR is JSON, so it just POSTs it), a live PGlite
// store, or a wrapper around another ORM. Transactions and multi-tenancy both
// reduce to "everything is an adapter": a tenant is an adapter instance the
// app constructs; a transaction is a scoped adapter handed out by
// `transaction`.
//
// The IR contract: an adapter must execute every condition kind it receives
// or THROW — never silently skip one (a dropped condition mis-selects rows
// with no error, and the IR grows over time). An adapter that cannot compile
// uncorrelated subqueries inline mounts the lower-uncorrelated-subqueries plugin
// (`@pretty-good/orm/plugins/lower-uncorrelated-subqueries`) — see `plugins`; the statement then arrives with a
// literal `in` list where the subquery was. IR kinds with NO client-side
// plan (correlated exists, forwarded native predicates) are declared via
// `capabilities` instead, and core refuses up front when they're absent.
interface Adapter {
  /**
   * Runs a select and returns raw rows keyed by database column name.
   * Include trees come back nested: each row carries its loaded associations
   * under the IncludeNode's `key` (an array for hasMany, a row or null for
   * hasOne/belongsTo). An adapter that cannot nest an include tree mounts
   * `@pretty-good/orm/plugins/lower-includes` in its default set (the kysely
   * adapter does); one with neither must throw `Adapter.Refusal` on a
   * non-empty tree, never return rows without the associations.
   *
   * With `projection` present (projection.md) the contract changes shape:
   * rows come back keyed by the positional aliases (`$p:<index>`, one per
   * entry) instead of column names, `includes` is empty by the field's
   * contract, and `distinct` means SQL DISTINCT over the projected tuples.
   * An adapter that cannot project natively mounts the lower-projection
   * plugin (`@pretty-good/orm/plugins/lower-projection`); one with neither must THROW on
   * the field — never return unprojected rows.
   *
   * Every method returns an `Adapter.Outcome` (effect.md §6): a promise, or
   * an Effect already failing with the declared failure type. `options`
   * carries the statement's interruption signal; ignoring it is always safe.
   */
  select(query: Query.Select, options?: Adapter.Options): Adapter.Outcome<readonly Adapter.Row[]>;
  count(query: Query.Select, options?: Adapter.Options): Adapter.Outcome<number>;
  /** Inserts the rows (writes.md §10): the inserted rows, every column as
   * the database holds them, when `query.returning` is set, else the
   * number of rows written. `onConflict` resolves against the target
   * columns' unique index (or any unique key where the dialect has no
   * `conflictTargets`). A dialect without RETURNING emulates it; a
   * conflict clause the adapter cannot run is refused, never skipped. */
  insert(
    query: Query.Insert,
    options?: Adapter.Options,
  ): Adapter.Outcome<readonly Adapter.Row[] | number>;
  /** Returns the updated rows when `query.returning` is set, else the
   * number of affected rows. */
  update(
    query: Query.Update,
    options?: Adapter.Options,
  ): Adapter.Outcome<readonly Adapter.Row[] | number>;
  /** Returns the number of affected rows. */
  delete(query: Query.Delete, options?: Adapter.Options): Adapter.Outcome<number>;
  /**
   * Aggregation (Query.Group): one row per group — key columns by NAME plus
   * aggregate values by ALIAS, flat. With `keys: []` (a whole-relation
   * aggregate) exactly ONE row comes back, empty input included (SQL
   * semantics: `count` 0, every other aggregate null). NULL data never
   * contributes to an aggregate; NULL keys group together. Optional
   * capability BY CONSTRUCTION: an adapter that cannot aggregate simply
   * lacks the method, and core refuses the statement up front — there is no
   * client-side fallback that wouldn't load every row.
   */
  group?(query: Query.Group, options?: Adapter.Options): Adapter.Outcome<readonly Adapter.Row[]>;
  /** Live queries (ElectricSQL/PGlite). Optional capability. */
  subscribe?(
    query: Query.Select,
    onRows: (rows: readonly Adapter.Row[]) => void,
  ): () => void;
  /** Transactions, the controlled form (effect.md §7): begin, then commit or
   * roll back explicitly. Optional capability, and the one an adapter
   * author implements; `transaction` below is derived from it. A guarded
   * transaction's own `begin` joins it (same adapter, no-op commit and
   * rollback). */
  begin?(): Adapter.Outcome<Adapter.Transaction>;
  /** Whether this adapter's statements run inside a transaction. Core knows
   * it for the transactions `Orm.transaction` opened; an adapter answers it
   * for one the application opened on the driver itself, so that a row lock
   * is not refused there (row-locking.md). Absent reads as no. */
  readonly inTransaction?: boolean;
  /** The user-facing callback form, kept (it is what `tx.transaction(fn)`
   * reads as inside a transaction). `Adapter.Base` derives it from `begin`
   * (commit on return, roll back on throw); the guard's joins. An adapter
   * implementing the interface directly derives it the same way. */
  transaction?<T>(fn: (tx: Adapter) => Promise<T>): Promise<T>;
  /**
   * Maps a rejection from this adapter into its declared failure type
   * (effect.md §4). Required and total: own the unknown arm (an
   * `UnknownError` reason, or `QueryFailed` for an adapter with nothing
   * finer to say). An Effect returned by a method is trusted as already
   * classified; core wraps nothing.
   */
  classifyError(error: unknown): Adapter.Failure;
  /**
   * Optional matcher overrides so in-memory evaluation matches this
   * database's semantics (e.g. case-insensitive `like`).
   */
  matcher?: Matcher.Extension;
  /**
   * Capability flags — GATES, uniformly: each names an IR kind that has no
   * client-side plan at all, so when the flag is absent (on the adapter and
   * on every mounted plugin — see `Adapter.effectiveCapabilities`), core
   * refuses a query carrying that IR up front, before any round trip, with
   * an error naming the capability — instead of failing somewhere inside
   * the adapter. IR that CAN run everywhere is never a flag: the cure is a
   * plugin, and mounting it is the declaration (uncorrelated subqueries →
   * the lower-uncorrelated-subqueries plugin).
   *
   * `correlatedSubqueries` — this adapter executes `exists` conditions
   * (Query.Exists), whose truth varies per outer row (there is no literal
   * to splice, so no lowering exists).
   *
   * `nativeConditions` — this adapter executes forwarded native predicates
   * (`Condition.native` — conditions carrying a FUNCTION written against this
   * adapter's own query builder), for a stronger reason: the value is only
   * meaningful to the adapter whose surface typed it, so no other executor
   * — matcher, plugin, forwarding — can ever stand in. Declare it only if
   * `query`-style builders exist to hand the function (the kysely adapter
   * calls it with an expression builder and its `sql` tag).
   *
   * `scalarSubqueries` — this adapter executes scalar subqueries
   * (Query.Scalar: association aggregates and singular-path columns, in
   * condition and order positions), whose VALUE varies per outer row —
   * same force as `correlatedSubqueries`, its own flag from birth
   * (widening a deployed flag's meaning would silently break honest
   * forwarding adapters). Covers scalars in every position they appear:
   * condition arms, order entries, and projection/`pluck` entries.
   *
   * `orderableDurations` — this adapter's dialect gives durations a total
   * order (Postgres `interval`, which compares by a fixed convention: a
   * month as 30 days, a day as 24 hours). Unlike the flags above it is
   * DIALECT-dependent, not adapter-dependent: one adapter over several
   * dialects (the kysely adapter) declares it only for the dialects that
   * have it. When absent, a Duration column is storage plus by-value
   * equality only; the comparison surface (gt/lt/min/max/order) is gated on
   * it at the type level (the registered adapter's capabilities feed the
   * relation types). `groupBy` reads it too: with it, durations of one
   * length are one key; without it, each spelling is, because a database
   * that stores durations as text returns a group for each.
   *
   * `jsonEquality` — this adapter's dialect compares whole json values by
   * VALUE (Postgres jsonb and MySQL JSON normalize on write), or the
   * developer declared every stored json value canonical text
   * (`canonicalJson` on the kysely adapter), which makes a byte-comparing
   * dialect (SQLite) agree with the matcher's semantic comparison. Like
   * `orderableDurations` it is dialect-dependent and read at the type
   * level: without it, eq/neq/in, groupBy, and distinct on a json column
   * are refused at compile time; isNull stays.
   *
   * `compositeComparisons`: the adapter compiles `(a, b) <op> (x, y)` row
   * comparisons (`Condition.composite`); absent, core refuses the arm
   * before any round trip, and
   * `@pretty-good/orm/plugins/lower-composite-comparisons` cures it.
   *
   * `conflictTargets`: the dialect names the unique index an insert's
   * conflict clause resolves against (`ON CONFLICT (cols)`, Postgres and
   * SQLite). MySQL has none (`ON DUPLICATE KEY UPDATE` fires on any
   * unique key), so an insert carrying `onConflict.target` is refused
   * there before any round trip, and the `upsert` options refuse
   * `conflict` at the type level under a MySQL registration (writes.md
   * §2). Dialect-dependent, like `orderableDurations`.
   *
   * `firstRowSubqueries`: the adapter executes `Scalar.first`
   * (has-one-relation-target.md), a scalar subquery reading its first row
   * under an order (`ORDER BY … LIMIT 1`): what a where, order or
   * annotation through a hasOne whose target is an ordered relation
   * compiles to. Its own flag, like `scalarSubqueries`: widening that one
   * would change what a deployed forwarding adapter claims.
   *
   * `firstRowPerGroup`: the adapter executes `Select.first`, the first row
   * per value of a column (a window function in SQL): what an include of
   * such a member compiles to. Separate from `firstRowSubqueries` because
   * the two can be had apart: a database with ordered subqueries and no
   * window functions has the first only, and a plugin that cures this one
   * client-side (load every candidate row and keep the first per group)
   * would declare this flag alone.
   *
   * `polymorphicTargetIncludes`: the adapter loads a polymorphic include
   * node whose targets carry their own conditions, children and
   * annotations (`Query.PolymorphicTarget`: what `Preload.is(Target, …)`
   * compiles to). Its own flag because an adapter written before the
   * fields existed would ignore them, and answer with rows the query
   * filtered out and without the children it asked for. A whole load of
   * every target needs no flag. `@pretty-good/orm/plugins/lower-includes`
   * contributes it.
   *
   * Absent, core refuses a query carrying that form before any round
   * trip.
   *
   * `arrayColumns`: the stack executes the operators of an array column
   * (`Column.Array`: `has`, `contains`, `length`, `at`, …). Contributed by
   * the plugin that carries them (`postgresArrays()` on the kysely adapter)
   * rather than declared by the adapter, and read at the type level like
   * `jsonEquality`: without it every array operator and an array column's
   * slot in a write payload are refused at compile time.
   *
   * `timeDerivations`: the stack executes the derivations of
   * `@pretty-good/orm/plugins/time` (`Time.startOf`). Contributed by the
   * plugin that binds them (`postgresTime()` on the kysely adapter) and
   * read at the type level like `arrayColumns`: without it they are refused
   * at compile time. At run time a derivation with no binding is refused by
   * name, whatever the flag says.
   *
   * `arrayAggregates`: the adapter computes the values of a set of rows as
   * one array (`Query.PluckAggregate`: `pluck` per record and per group).
   * Declared by the adapter, whose aggregate expression it is, and read at
   * the type level like `arrayColumns`.
   *
   * The member is required, and `jsonEquality` is the one required flag
   * inside it. The other flags read as false when absent, which is the
   * honest reading; `jsonEquality` is normally true, so an adapter author's
   * silence would quietly gate a basic surface for every user of the
   * adapter. The type makes the author say it.
   */
  capabilities: {
    readonly correlatedSubqueries?: boolean;
    readonly nativeConditions?: boolean;
    readonly scalarSubqueries?: boolean;
    readonly orderableDurations?: boolean;
    /** Row-value comparison (`Condition.composite`) compiles natively.
     * Cured by @pretty-good/orm/plugins/lower-composite-comparisons. */
    readonly compositeComparisons?: boolean;
    readonly conflictTargets?: boolean;
    readonly firstRowSubqueries?: boolean;
    readonly firstRowPerGroup?: boolean;
    /** `IncludeNode.order` (ordered-has-many.md): the array an ordered
     * hasMany attaches to each parent is in the node's order. The
     * lower-includes plugin declares it (it sends the order on the child
     * statement); an adapter that nests an include tree itself declares
     * it when it orders the arrays. Absent, core refuses an include of
     * an ordered hasMany before any round trip. */
    readonly orderedIncludes?: boolean;
    readonly polymorphicTargetIncludes?: boolean;
    readonly arrayColumns?: boolean;
    readonly timeDerivations?: boolean;
    readonly arrayAggregates?: boolean;
    /** `Select.lock` (row-locking.md): the rows a locked select returns
     * are held for the transaction, by row locks, or because the database
     * lets one transaction write at a time (SQLite). Absent, core refuses
     * a locked select before any round trip. */
    readonly rowLocks?: boolean;
    readonly jsonEquality: boolean;
  };
  /**
   * The plugin stack, outermost first — THE extension entrypoint, for
   * statement middleware and declarative contributions alike: client-side
   * plans (`@pretty-good/orm/plugins/lower-uncorrelated-subqueries` splits uncorrelated subqueries into round
   * trips for adapters that can't compile them inline), observability,
   * caching, routing, capability contributions, custom-condition bindings
   * (`Plugin.conditions`). Core drives every portable statement through the
   * stack (`Execute`), so a plugin cannot be applied to `select` but
   * forgotten on `update`. Plugins do NOT see the native surfaces
   * (`query`/`filter`) — those execute later, outside statement dispatch.
   * `Adapter.Base` adapters compose the stack at CONSTRUCTION: plugins the
   * consumer mounts (the `plugins` option) wrap outermost, around the
   * implementation's own default set (or, in the option's function form,
   * compute the whole stack from it). This member is the RESOLVED stack —
   * always flat; mounting surfaces accept nested presets and falsy
   * conditionals (`Adapter.PluginEntry`) and flatten before assigning.
   */
  plugins?: readonly Adapter.Plugin[];
  /**
   * Native composition (optional capability): the adapter's own query-builder
   * surface anchored at one table — what `Model.query` and `relation.query`
   * surface. With `conditions` (a relation's accumulated WHERE), the anchor
   * comes back pre-filtered and statement kinds a row filter cannot apply to
   * (insert) are omitted. The shape is entirely the adapter's (the kysely
   * adapter returns select/insert/update/delete builders); declare its
   * types under the phantom `Adapter.queryTypes` key, an interface
   * extending `Adapter.QueryTypes` that reads the table as `this["table"]`,
   * so `Adapter.QueryOf` / `RelationQuery` can project them.
   *
   * Contract: exposing `query` means accepting the FULL condition IR
   * inline, subqueries included — the builders it returns execute later,
   * outside statement dispatch, so no plugin can split a subquery into
   * round trips for them (a through anchor pre-applies an
   * `id IN (<join table>)` condition). An adapter whose native surface
   * cannot compile a subquery must not expose one.
   */
  query?(table: string, conditions?: readonly Query.Condition[]): unknown;
  /**
   * Composed predicates (optional capability): compile a relation's
   * accumulated WHERE into a filter value for the adapter's native query
   * builders — what `adapter.filter(relation)`, `relation.filter`, and
   * `relation.filterAs(alias)` surface. Pure: nothing executes. With
   * `alias`, conditions are qualified by the name the query binds the table
   * under (self-joins, aliased joins, CTEs) instead of the table itself.
   * Declare the produced types on the same interface (`filter`,
   * `filterAs`, plus `row` for the column seam check) so `RelationFilter` /
   * `RelationFilterAs` can project them.
   */
  filter?(relation: unknown, alias?: string): unknown;
}

namespace Adapter {
  export type Row = { readonly [key: string]: unknown };

  export type Failure = Failure_.Base;

  /** What an adapter method or a plugin returns: a promise, or an Effect
   * already failing with the declared failure type. Core normalizes both
   * in one place (`Execute.lift`). */
  export type Outcome<T, F extends Failure = Failure> = Promise<T> | Effect.Effect<T, F>;

  /** Per-call options core passes to adapter methods. Ignoring `signal` is
   * always safe (the fiber detaches and the query completes in the void). */
  export type Options = { readonly signal?: AbortSignal };

  export type Transaction = {
    readonly adapter: Adapter;
    commit(): Outcome<void>;
    rollback(): Outcome<void>;
    /** Set when the adapter was already inside a transaction the ORM did
     * not open (a driver transaction handed to the app): `commit` and
     * `rollback` are no-ops, and the ORM never sees the real commit, so
     * work that must follow it (`afterCommit` hooks) is refused over it. */
    readonly joined?: true;
  };

  /** Phantom under which an adapter declares its failure type, beside
   * `queryTypes`: `declare readonly [Adapter.failureType]: SqlError`, a
   * required `declare` member (nothing at runtime). `Adapter.Base<P, E, F>`
   * sets it from its third parameter. Required, not optional, so the
   * readers below match a declaration structurally and an undeclared
   * adapter is a genuine key miss, never a weak-type rejection. */
  export const failureType = Symbol("orm.adapter.failureType");

  /** `true` for `any`, the one type every conditional distributes over both
   * arms of. A registration typed `any` is a mistake, and the readers below
   * answer it the undeclared way instead of widening to their constraint. */
  export type IsAny<A> = 0 extends 1 & A ? true : false;

  /** `true` when `A` declares the phantom `K` as an OPTIONAL member: the
   * one declaration shape the readers below cannot match (a required
   * pattern never matches an optional property), so instead of reading as
   * undeclared it is refused by name (Orm.TypeError). */
  type DeclaredOptional<A, K extends PropertyKey> = K extends keyof A
    ? {} extends Pick<A, K>
      ? true
      : false
    : false;

  /** The registered adapter's failure type, `QueryFailed` when none is
   * declared (the unregistered program, an `any` registration, or an
   * adapter that classifies into core's own error); a refusal when it is
   * declared optional. */
  export type FailureOf<A> = IsAny<A> extends true
    ? Failure_.QueryFailed
    : DeclaredOptional<A, typeof failureType> extends true
      ? Orm.TypeError<"declare the failure phantom as a required member: `declare readonly [Adapter.failureType]: F`">
      : A extends { readonly [failureType]: infer F extends Failure }
        ? F
        : Failure_.QueryFailed;

  /** What an adapter or plugin throws for IR it cannot run (the contract:
   * execute every condition kind you receive or throw, never skip). A
   * refusal is deterministic per (program, adapter), so it is a defect,
   * never a classified failure: `Execute.lift` dies on it instead of
   * calling `classifyError`. Thrown synchronously or as a rejection, same
   * result. */
  export class Refusal extends Error {
    override readonly name = "AdapterRefusal";
  }

  /** The database dialects core knows the semantics of. Declared on an
   * adapter at construction, never sniffed (driver-dates.md). */
  export type Dialect = "postgres" | "mysql" | "sqlite";

  /** Default NULL placement in ORDER BY, per dialect and direction:
   * Postgres sorts NULLs as larger than every value (last ascending, first
   * descending); MySQL and SQLite sort them as smaller (the opposite).
   * In-memory executors mirror the declared dialect with this, so an
   * ordered list agrees with SQL without the author saying anything; an
   * explicit `nulls` flag on the entry overrides it. */
  export const nullsFirst = (dialect: Dialect, direction: "asc" | "desc"): boolean =>
    dialect === "postgres" ? direction === "desc" : direction === "asc";

  /** One portable statement execution, reified for the plugin seam. `count`
   * runs a `Query.Select` (its own kind — the result shape differs). */
  export type Request =
    | { readonly kind: "select"; readonly query: Query.Select }
    | { readonly kind: "count"; readonly query: Query.Select }
    | { readonly kind: "group"; readonly query: Query.Group }
    | { readonly kind: "insert"; readonly query: Query.Insert }
    | { readonly kind: "update"; readonly query: Query.Update }
    | { readonly kind: "delete"; readonly query: Query.Delete };

  /** A request's result, keyed on the request: rows for a select or a
   * group, rows for an insert or an update whose query sets `returning`,
   * a count otherwise (writes.md §10). A request whose `returning` is not
   * the literal `true` reads as a count; core builds its returning
   * requests with the literal. */
  export type Result<R extends Request> = R extends { readonly kind: "select" | "group" }
    ? readonly Row[]
    : R extends {
          readonly kind: "insert" | "update";
          readonly query: { readonly returning: true };
        }
      ? readonly Row[]
      : number;

  /** Runs one request through a full execution stack (gates, every plugin,
   * the adapter) — what `context.run` re-enters for a plugin's own inner
   * round trips, so outer plugins observe them too. The value is the dual
   * (effect.md §6): a promise-style plugin awaits it, an Effect-style
   * plugin yields it. */
  export type Next = <R extends Request>(
    request: R,
  ) => EffectPromise<Result<R>, Failure, never>;
  export type Execute = Next;

  export type Context = {
    readonly adapter: Adapter;
    /** Re-enters the full stack, gates included. */
    readonly run: Next;
    /** The statement's interruption signal; `context.run` re-entries share it. */
    readonly signal: AbortSignal;
  };

  /**
   * One plugin: statement middleware and/or declarative contributions.
   * `execute` may transform the request before calling `next`,
   * short-circuit (return without calling it — the
   * lower-uncorrelated-subqueries plugin's known-empty `in []` fast path), observe, or
   * retry. A plugin
   * that transforms IR carries the standing parity obligation: identical IR
   * must select the same rows through it as everywhere else.
   *
   * `capabilities` are contributed to the stack's effective set: a plugin
   * that executes an IR kind the adapter can't declares the flag and
   * intercepts the statements that carry it (a client-side correlated
   * fallback would declare `correlatedSubqueries`). Contributions apply to
   * STATEMENT execution only — surfaces that bypass statements (the native
   * `query` anchor) are governed by the adapter's own contract.
   *
   * `conditions` are custom-condition bindings (`Conditions.Binding` —
   * definition + compiler pairs from the adapter's binder), the second
   * declarative facet: mounting the plugin IS the mount, `Adapter.Base`
   * collects them at construction. A plugin may carry bindings alone — a
   * distributable condition package's adapter subpath exports exactly such
   * a plugin. `P` is the mounting adapter's native-predicate form; it
   * defaults to `any` so plain middleware (`Adapter.Plugin`) mounts on any
   * adapter, while a binding compiled for one adapter's builder is refused
   * where a constructor typed to a DIFFERENT `P` meets it.
   */
  export type Plugin<P = any, E = P> = {
    readonly name: string;
    readonly capabilities?: Partial<Adapter["capabilities"]>;
    readonly conditions?: readonly Conditions.Binding<P>[];
    /** Derivation bindings (`Derivations.Binding`), the third declarative
     * facet: mounting the plugin IS the mount, `Adapter.Base` collects
     * them at construction, identity-first resolution and wire-name
     * collision refusals as for conditions. */
    readonly derivations?: readonly Derivations.Binding<E>[];
    /** Derivation definitions with no compiler: in-memory semantics only,
     * for an adapter that compiles nothing itself (an in-memory one, or one
     * that sends the IR over HTTP and serves preloads from loaded records).
     * What `Derivation.define` returns, listed as it is. A `derivations`
     * binding already carries its definition. */
    readonly definitions?: readonly Derived.Carrier<any>[];
    readonly execute?: <R extends Request>(
      request: R,
      next: (request: R) => EffectPromise<Result<R>, Failure, never>,
      context: Context,
    ) => Outcome<Result<R>>;
  };

  /** A plugin's `execute` as a plugin author writes it: one function over
   * the `Request` union with the generic `next` (so `next(request)` is
   * typed by the kind the body narrowed to) and the context, returning the
   * dual value or a promise. */
  export type Middleware = (
    request: Request,
    next: Next,
    context: Context,
  ) => Outcome<unknown>;

  /** Builds a plugin's `execute` from its middleware form. The generic
   * signature on `Plugin` promises that the result matches the request's
   * kind, which no body can prove to the checker (narrowing `request.kind`
   * narrows the request, never the type parameter), so every plugin would
   * otherwise carry the same cast; it lives here once, recording that a
   * middleware preserves each request's kind (transform in place, observe,
   * or short-circuit with that kind's result). */
  export const middleware = (fn: Middleware): NonNullable<Plugin["execute"]> =>
    fn as NonNullable<Plugin["execute"]>;

  /** One entry of a plugins MOUNTING list (the Vite composition shape): a
   * plugin, a nested list — a PRESET: one factory returning a whole stack
   * slice composes as one entry — or a falsy conditional
   * (`options.debug && tracing()`). Mounting surfaces flatten depth-first,
   * preserving order, and drop falsy entries (`flattenPlugins`); the
   * RESOLVED `Adapter.plugins` member stays a flat `readonly Plugin[]`, so
   * statement dispatch and the capability fold never see nesting. */
  export type PluginEntry<P = any, E = P> =
    | Plugin<P, E>
    | false
    | null
    | undefined
    | readonly PluginEntry<P, E>[];

  /** Resolves a mounting list to the flat stack: depth-first, order
   * preserved (a preset's plugins mount adjacently, in the preset's own
   * order), falsy entries dropped. `Adapter.Base` applies it to both
   * constructor channels; structural adapters accepting nested mounts
   * (FakeAdapter) call it themselves. */
  export const flattenPlugins = <P, E = P>(
    entries: readonly PluginEntry<P, E>[],
  ): Plugin<P, E>[] =>
    entries.flatMap((entry) =>
      entry === false || entry === null || entry === undefined
        ? []
        : Array.isArray(entry)
          ? flattenPlugins(entry as readonly PluginEntry<P, E>[])
          : [entry as Plugin<P, E>],
    );

  /** The stack's capability set: the adapter's own flags plus every mounted
   * plugin's contributions — what core's statement gates consult.
   * Contributions are ADDITIVE only (a plugin declares what it handles; it
   * cannot mask a capability the adapter has). */
  export const effectiveCapabilities = (
    adapter: Adapter,
  ): Adapter["capabilities"] => {
    const merged: { [flag: string]: boolean | undefined } = {
      ...adapter.capabilities,
    };
    for (const plugin of adapter.plugins ?? [])
      for (const [flag, value] of Object.entries(plugin.capabilities ?? {}))
        if (value === true) merged[flag] = true;
    return merged as Adapter["capabilities"];
  };

  /** The derivation definitions the stack mounts, by wire name: those its
   * plugins list (`Plugin.definitions`) and those their bindings carry.
   * What the matcher evaluates a node by when the node carries no
   * definition of its own. Two different definitions under one name are
   * refused; `owner` names the adapter in that error. */
  export const definitions = (
    adapter: Pick<Adapter, "plugins">,
    owner = "The adapter",
  ): ReadonlyMap<string, Derived.Definition<any>> => {
    const mounted = new Map<
      string,
      { readonly definition: Derived.Definition<any>; readonly plugin: string }
    >();
    for (const plugin of adapter.plugins ?? [])
      for (const definition of [
        ...(plugin.definitions ?? []).map((carrier) => carrier[Derived.ref]),
        ...(plugin.derivations ?? []).map((binding) => binding.definition),
      ]) {
        const existing = mounted.get(definition.name);
        if (existing !== undefined && existing.definition !== definition)
          throw new Error(
            `${owner}: two different derivations are mounted under the wire ` +
              `name "${definition.name}" (plugins "${existing.plugin}" and ` +
              `"${plugin.name}"). Wire names must be unique per adapter, so ` +
              `package-prefix them (e.g. "app.twice").`,
          );
        if (existing === undefined)
          mounted.set(definition.name, { definition, plugin: plugin.name });
      }
    return new Map([...mounted].map(([name, { definition }]) => [name, definition]));
  };

  /** What an adapter's default plugins contribute to its capabilities, for
   * the types (a type-only member beside `queryTypes`): a plugin's
   * contribution is a run-time value the types cannot see. An app that
   * mounts such a plugin itself registers `SomeAdapter &
   * Adapter.Contributes<{ arrayColumns: true }>`. */
  export declare const contributes: unique symbol;
  export type Contributes<C extends Partial<Adapter["capabilities"]>> = {
    readonly [contributes]: C;
  };

  /** The custom-condition mounting vocabulary shared by every adapter that
   * COMPILES custom conditions (`Condition.custom`) — the common half the
   * user-facing design promises: one binding shape, one plugin facet
   * (`Plugin.conditions`), one set of mount/resolve semantics. `P` is the
   * only adapter-specific piece: the adapter's own native-predicate form
   * (kysely: `(eb, sql) => Expression<SqlBool>`), which is also what
   * `Condition.native` callbacks are — a binding turns args into a rung-3
   * predicate. */
  export namespace Conditions {
    /** One mounted binding: a definition paired with its compiler for this
     * adapter — args in, the adapter's native predicate out. Rides a
     * plugin's `conditions` entry. */
    export type Binding<P = unknown> = {
      readonly definition: CustomCondition.Definition<any>;
      readonly compile: (args: any) => P;
    };

    /** What an adapter's `Condition` static holds — see `binder`. */
    export type Binder<P> = {
      /** Bind a custom condition (`Condition.custom(...)`) to this
       * adapter's compiler — the dialect-BOUND half; the definition itself
       * stays adapter-free. `args` arrives exactly as authored; the
       * returned predicate lives in DB space (the adapter's own checking),
       * like every forwarded surface. */
      custom<Args>(
        definition: CustomCondition.Carrier<Args>,
        compile: (args: Args) => P,
      ): Binding<P>;
    };

    /** The typed binder — an adapter exposes the whole authoring surface as
     * ONE static line: `static readonly Condition =
     * Adapter.Conditions.binder<ItsPredicate>()`. Statics cannot reference
     * class type parameters, which is why this is a factory beside
     * `Adapter.Base` rather than an inherited member. */
    export const binder = <P>(): Binder<P> => ({
      custom: (definition, compile) => ({
        definition: definition[CustomCondition.ref],
        compile,
      }),
    });
  }

  /**
   * The base adapter class — the producer-side skeleton. It declares the
   * required execution contract as abstract members (so a concrete adapter
   * writes `extends Adapter.Base<P>` and nothing else; the `Adapter`
   * interface stays the structural CONSUMER contract, still satisfiable by
   * shape for test doubles and delegating wrappers) and carries the plugin
   * machinery: the `plugins` constructor option, stack composition against
   * the implementation's default set, and custom-condition mounting
   * (`Plugin.conditions`) with mount-time validation and resolution.
   *
   * Mount semantics (identical for every adapter): two DIFFERENT
   * definitions under one wire name are refused at construction — across
   * plugins too, and the error names both; the same binding twice dedupes.
   * Resolution is identity-first (the definition riding the condition),
   * wire-name fallback only for conditions rehydrated from JSON; an
   * impostor definition meeting a mounted name is refused at compile.
   * Errors are prefixed with the concrete class name.
   */
  /** The derivation mounting vocabulary shared by every adapter that
   * COMPILES derived operands (`Derivation.define`): one binding shape, one
   * plugin facet (`Plugin.derivations`), the mount and resolve semantics of
   * `Plugin.conditions`. `E` is the adapter's own expression form (kysely:
   * `(eb, sql) => Expression<any>`); a binding turns args into a function
   * from the compiled child expression to the derived one. */
  export namespace Derivations {
    export type Binding<E = unknown> = {
      readonly definition: Derived.Definition<any>;
      /** Args in, the node's output kind beside them (an output applied at
       * the use is not in the args), a function from the compiled child to
       * the derived expression out. */
      readonly compile: (args: any, kind: Column.Kind) => (of: E) => E;
    };

    export type Binder<E> = {
      /** Bind a derivation (`Derivation.define(...)`) to this adapter's
       * compiler. `args` arrives exactly as authored, `kind` is the node's
       * output kind; `of` is the compiled child; the returned expression
       * lives in DB space. */
      define<Args>(
        definition: Derived.Carrier<Args>,
        compile: (args: Args, kind: Column.Kind) => (of: E) => E,
      ): Binding<E>;
    };

    export const binder = <E>(): Binder<E> => ({
      define: (definition, compile) => ({
        definition: definition[Derived.ref],
        compile,
      }),
    });
  }

  export abstract class Base<P, E = P, F extends Failure = Failure_.QueryFailed> implements Adapter {
    /** The declared failure type (effect.md §4), read by `FailureOf`. */
    declare readonly [failureType]: F;
    /** Declared by every adapter class (`Adapter.capabilities`): the one
     * required flag is `jsonEquality`. */
    abstract readonly capabilities: Adapter["capabilities"];
    abstract select(query: Query.Select, options?: Options): Outcome<readonly Row[], F>;
    abstract count(query: Query.Select, options?: Options): Outcome<number, F>;
    abstract insert(query: Query.Insert, options?: Options): Outcome<readonly Row[] | number, F>;
    abstract update(query: Query.Update, options?: Options): Outcome<readonly Row[] | number, F>;
    abstract delete(query: Query.Delete, options?: Options): Outcome<number, F>;
    abstract classifyError(error: unknown): F;
    begin?(): Outcome<Transaction, F>;

    /** The callback form, derived from `begin` (`Adapter.transactionOver`).
     * Reachable only when the subclass implements `begin`; without it the
     * derived form refuses with the same message `Orm.transaction` gives. */
    transaction<T>(fn: (tx: Adapter) => Promise<T>): Promise<T> {
      if (!this.begin)
        throw new Error(
          `${this.constructor.name} does not support transactions (no ` +
            `\`begin\` capability). HTTP-style adapters typically don't; ` +
            `run this against a database-backed adapter.`,
        );
      return transactionOver(this as Adapter & { begin: NonNullable<Adapter["begin"]> }, fn);
    }

    /** The composed stack (`Adapter.plugins`): consumer-mounted plugins
     * (the `plugins` option) OUTERMOST, then the implementation's default
     * set (the subclass's second `super` argument) — observability a
     * consumer adds wraps around the cures an adapter ships with. The
     * array option is append-only — defaults are part of the adapter's
     * contract; surgery on them takes the option's FUNCTION form, which
     * receives the defaults and returns the whole stack. */
    readonly plugins: readonly Plugin<P, E>[];

    /** Mounted custom-condition bindings, by definition identity and by
     * wire name (the rehydration fallback; the plugin name rides along for
     * collision errors). */
    private readonly customConditions = new Map<
      CustomCondition.Definition<any>,
      Conditions.Binding<P>
    >();
    private readonly customConditionsByName = new Map<
      string,
      { readonly binding: Conditions.Binding<P>; readonly plugin: string }
    >();

    /** Mounted derivation bindings, the same two indexes. */
    private readonly derivations = new Map<
      Derived.Definition<any>,
      Derivations.Binding<E>
    >();
    private readonly derivationsByName = new Map<string, Derivations.Binding<E>>();

    constructor(
      protected readonly options?: Base.Options<P, E>,
      defaults?: readonly PluginEntry<P, E>[],
    ) {
      // Both channels take MOUNTING lists (nested presets, falsy
      // conditionals — PluginEntry); the composed stack is flat. The
      // function form receives the defaults already flattened, so surgery
      // code indexes and filters plainly.
      const flatDefaults = flattenPlugins(defaults ?? []);
      const given = options?.plugins;
      this.plugins =
        typeof given === "function"
          ? flattenPlugins(given(flatDefaults))
          : [...flattenPlugins(given ?? []), ...flatDefaults];
      // Refuses two definitions under one wire name, across both facets.
      definitions(this, this.constructor.name);
      for (const plugin of this.plugins) {
        for (const binding of plugin.conditions ?? []) {
          const name = binding.definition.name;
          const existing = this.customConditionsByName.get(name);
          if (existing && existing.binding.definition !== binding.definition)
            throw new Error(
              `${this.constructor.name}: two different custom conditions ` +
                `are mounted under the wire name "${name}" (plugins ` +
                `"${existing.plugin}" and "${plugin.name}"). Wire names ` +
                `must be unique per adapter — package-prefix them (e.g. ` +
                `"geo.withinRadius").`,
            );
          this.customConditions.set(binding.definition, binding);
          this.customConditionsByName.set(name, {
            binding,
            plugin: plugin.name,
          });
        }
        for (const binding of plugin.derivations ?? []) {
          this.derivations.set(binding.definition, binding);
          this.derivationsByName.set(binding.definition.name, binding);
        }
      }
    }

    /** Resolve a custom condition to its predicate in this adapter's form
     * (the mounted binding's compile, applied to the condition's args) —
     * what a concrete adapter calls from its condition compiler. */
    protected customPredicate(condition: {
      readonly custom: string;
      readonly args: unknown;
    }): P {
      const definition = CustomCondition.of(condition);
      const byName = this.customConditionsByName.get(condition.custom);
      // Identity-first; the name path serves rehydrated conditions only. A
      // definition that misses identity while ANOTHER holds its name is the
      // wire-name collision (refused at mount when both are mounted; refused
      // here when they meet across the mount boundary).
      if (definition && byName && !this.customConditions.has(definition))
        throw new Error(
          `${this.constructor.name}: the custom condition ` +
            `"${condition.custom}" is not the one mounted under that wire ` +
            `name — two different definitions share it. Wire names must be ` +
            `unique — package-prefix them (e.g. "geo.withinRadius").`,
        );
      const binding = definition
        ? this.customConditions.get(definition)
        : byName?.binding;
      if (!binding)
        throw new Error(
          `${this.constructor.name}: no binding mounted for the custom ` +
            `condition "${condition.custom}". Mount a plugin carrying it ` +
            `at construction — { plugins: [{ name: "app.conditions", ` +
            `conditions: [YourAdapter.Condition.custom(theCondition, ` +
            `(args) => ...)] }] }.`,
        );
      return binding.compile(condition.args);
    }

    /** Resolve one derived node to its expression in this adapter's form:
     * the mounted binding's compile applied to the args, then to the
     * compiled child. Identity-first; the name path serves rehydrated
     * nodes only; an impostor definition meeting a mounted name is
     * refused, and an unmounted derivation is refused by name. */
    protected derivedExpression(node: Query.Derived<unknown>, inner: E): E {
      const definition = Derived.of(node);
      const byName = this.derivationsByName.get(node.name);
      if (definition && byName && !this.derivations.has(definition))
        throw new Error(
          `${this.constructor.name}: the derivation "${node.name}" is not ` +
            `the one mounted under that wire name; two different ` +
            `definitions share it. Wire names must be unique, so ` +
            `package-prefix them (e.g. "app.twice").`,
        );
      const binding = definition
        ? this.derivations.get(definition)
        : byName;
      if (!binding)
        throw new Error(
          `${this.constructor.name}: no binding mounted for the derivation ` +
            `"${node.name}". Mount a plugin carrying it at construction: ` +
            `{ plugins: [{ name: "app.derivations", derivations: ` +
            `[YourAdapter.Derivation.define(theDerivation, (args) => (of) => ...)] }] }.`,
        );
      return binding.compile(node.args, node.kind)(inner);
    }
  }

  export namespace Base {
    /** The common constructor-options shape `Adapter.Base` accepts — the
     * mounting entrypoint every subclass shares. */
    export type Options<P, E = P> = {
      /** Consumer-mounted plugins — THE extension entry, for statement
       * middleware and declarative contributions (capabilities,
       * custom-condition bindings) alike. Entries compose by FLATTENING
       * (`PluginEntry`): nested lists are presets, falsy entries are
       * conditionals. The ARRAY form is append-only: it wraps OUTERMOST,
       * around the implementation's default set. The FUNCTION form
       * receives the defaults (flat) and returns the ENTIRE stack — the
       * one door for dropping, reordering, or wrapping a default,
       * deliberately explicit about taking that responsibility. */
      readonly plugins?:
        | readonly PluginEntry<P, E>[]
        | ((defaults: readonly Plugin<P, E>[]) => readonly PluginEntry<P, E>[]);
    };
  }

  /** Runs an `Outcome` to a promise, for the derived promise-world doors
   * (`Base.transaction`): an Effect is run on its own, under no services
   * (a transaction effect an adapter returns must be self-contained to come
   * through this door; `Orm.transaction` runs it on the caller's fiber), a
   * promise is itself. Statement execution never comes through here
   * (`Execute.lift`). */
  export const settle = <T>(out: Outcome<T, any>): Promise<T> =>
    Effect.isEffect(out) ? Effect.runPromise(out) : out;

  /** The callback transaction form derived from `begin`, shared by
   * `Adapter.Base` and any adapter implementing the interface directly:
   * commit on return, roll back on throw, and roll back after a failed
   * commit too (the server already has; the driver releases its connection
   * on the call) before rethrowing the commit's error. A rollback failure
   * never masks the error that caused it. */
  export const transactionOver = async <T>(
    adapter: { begin(): Outcome<Transaction, any> },
    fn: (tx: Adapter) => Promise<T>,
  ): Promise<T> => {
    const tx = await settle(adapter.begin());
    // A rollback failure, thrown or rejected, never masks the error that
    // caused the rollback.
    const rollback = async () => {
      try {
        await settle(tx.rollback());
      } catch {
        // swallowed on purpose
      }
    };
    let result: T;
    try {
      result = await fn(tx.adapter);
    } catch (error) {
      await rollback();
      throw error;
    }
    try {
      await settle(tx.commit());
    } catch (error) {
      await rollback();
      throw error;
    }
    return result;
  };

  /** Phantom key an adapter declares its native query types under:
   * `declare readonly [Adapter.queryTypes]: MyQueryTypes`, an interface
   * extending [[QueryTypes]]. Purely
   * type-level on adapters (a required `declare` field, nothing at
   * runtime), but a real symbol so third-party adapters can reference it
   * without ambient tricks. Required like `failureType`, for the same
   * reason: the readers match a declaration structurally, and the bare
   * `Adapter` interface is a genuine key miss. */
  export const queryTypes = Symbol("orm.adapter.queryTypes");

  /** What an adapter declares under `queryTypes`: its native types as a
   * function of ONE table name, `this["table"]`, never a map over all of
   * them.
   *
   *     interface MyQueryTypes extends Adapter.QueryTypes {
   *       readonly tables: keyof Schema & string;
   *       readonly model: MyTable<this["table"]>;
   *       readonly relation: MyScopedTable<this["table"]>;
   *     }
   *
   * `tables` are the names the adapter types. `model` is the whole-table
   * anchor (`Model.query`), `relation` the condition-scoped one
   * (`relation.query`); optional beside them are `row`, `filter`,
   * `filterAs` (the composed predicates and the column seam check) and
   * `native` (`Condition.native`). Core applies it to a table WITHOUT asking
   * whether `tables` has the name: with a schema derived from the models
   * that question resolves every model's class, and core asks for these
   * types while a class is still being resolved. So each type here says
   * [[MissingTable]] itself for a table it does not know, inside the
   * object it returns rather than instead of it. */
  export interface QueryTypes {
    /** The table the types are read for; core sets it. */
    readonly table: string;
    readonly tables: string;
  }

  /** The explanatory type for a table the adapter does not type. Written
   * as a lookup so that the compiler prints the sentence in an error, not
   * this alias's name. */
  export type MissingTable<T extends string> = {
    printed: { "the registered adapter declares no native query surface for this table": T };
  }["printed"];

  /** The registered adapter's `queryTypes` entry for one table (a conditional
   * over the adapter's GENERIC `query` method cannot work: conditional
   * inference does not instantiate generic signatures — probed). Resolves to
   * an explanatory error type when no adapter type is registered (or it is
   * registered as `any`), or the adapter declares no native surface, or
   * the table is not one it types (a missing literal, or `string` for a
   * model whose table name is not a literal).
   *
   * At `UnknownTable` the entry is `unknown`: the surface every table's
   * entry is assignable to and that nothing can be read from. */
  type NoSurface<A> = {
    "no native query surface is typed — register your concrete adapter type in the Registry (declare module \"@pretty-good/orm\" { interface Registry { adapter: ... } })": A;
  };
  /** The table of a view that cannot know its table: `Model.Trait.With`,
   * the host of a generic trait static. Every table name is assignable to
   * it, and the native surface there is `unknown`, so every host's typed
   * surface is assignable to the view's. Kept distinct from `string` (an
   * intersection the compiler does not reduce), so a model whose table is
   * typed `string` keeps the explanatory error: typed as the error, the
   * view's surface matched no registered host and every generic trait
   * static failed with TS2684. */
  export type UnknownTable = string & {};
  type IsUnknownTable<T> = (<G>() => G extends T ? 1 : 2) extends <G>() => G extends UnknownTable ? 1 : 2
    ? true
    : false;
  export type QueryEntry<A, T extends string> = IsAny<A> extends true
    ? NoSurface<A>
    : DeclaredOptional<A, typeof queryTypes> extends true
      ? Orm.TypeError<"declare the native query phantom as a required member: `declare readonly [Adapter.queryTypes]: MyQueryTypes`">
      : A extends { readonly [queryTypes]: infer M }
        ? // by its keys: comparing `tables` would resolve the names
          "table" | "tables" extends keyof M
          ? IsUnknownTable<T> extends true
            ? unknown
            : string extends T
              ? string extends M["tables" & keyof M]
                ? M & { readonly table: T }
                : MissingTable<T>
              : M & { readonly table: T }
          : Orm.TypeError<"declare `Adapter.queryTypes` as an interface extending Adapter.QueryTypes, whose members read the table as this[\"table\"]">
        : NoSurface<A>;

  /** The whole-table native anchor (`Model.query`); error types pass through. */
  export type QueryOf<A, T extends string> = QueryMember<A, T, "model">;

  /** One member of the entry, or the error type the entry is. Read by its
   * key, never by `extends { model: infer Q }`: that compares the member
   * with itself in depth, which asks for the table names. */
  export type QueryMember<A, T extends string, K extends string> = MemberOf<QueryEntry<A, T>, K>;
  type MemberOf<E, K extends string> = K extends keyof E ? E[K] : E;

  /** The table names the registered adapter types a native surface for —
   * `string` when no adapter type is registered. `Condition.native` does not
   * constrain its table by it: a scope calls it while its model's class is
   * still being resolved, when a schema derived from the models has no
   * names yet. `where` checks the table against the relation's. */
  export type NativeTables<A> = IsAny<A> extends true
    ? string
    : A extends { readonly [queryTypes]: infer M }
      ? M extends QueryTypes
        ? M["tables"]
        : string
      : string;

  /** The forwarded-predicate callback type the registered adapter declares
   * for one table (the `native` member of its `queryTypes`) — what types
   * `Condition.native`'s second argument. The error type of an unregistered
   * adapter passes through; the kysely adapter types a table it does not
   * know as one without columns; a registered surface without a `native` entry gets
   * its own explanatory type. */
  export type NativeOf<A, T extends string> = "native" extends keyof QueryEntry<A, T>
    ? QueryMember<A, T, "native">
    : "model" extends keyof QueryEntry<A, T>
      ? {
          "the registered adapter declares no forwarded native predicate type (queryTypes `native` entry) for this table": T;
        }
      : QueryEntry<A, T>;
}

export default Adapter;
