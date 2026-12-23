import { Effect, Schema } from "effect";
import Adapter_ from "../query/Adapter.js";
import type Adapter from "../query/Adapter.js";
import Orm from "../Orm.js";
import Matcher from "../query/Matcher.js";
import Execute from "../query/Execute.js";
import Failure from "../query/Failure.js";
import Query from "../query/Query.js";
import Association from "./Association.js";
import Column from "./Column.js";
import Payload_ from "./Payload.js";
import Polymorphic from "../query/Polymorphic.js";
import {
  $state,
  handleConditions,
  inheritState,
  materialize,
  throughCondition,
  type MaterializeMemo,
  type PreloadBranch,
  type RecordState,
} from "./Record.js";
import Reflect_ from "./Reflect.js";
import * as Relation_ from "./Relation.js";
import type Scope from "./Scope.js";

// The runtime pipeline of writes (writes.md): generation, hooks, encoding,
// the statements of every verb (create, insertAll, update, delete,
// updateAll, upsert, upsertAll, findOrCreateBy, the handle verbs), the
// nested-payload walk, transaction wrapping, and the materialization of
// the result. Relation.ts and Record.ts call into it; neither grows the
// logic itself.
namespace Write {
  export type Wire = { readonly [column: string]: unknown };

  // ------------------------------ generation ------------------------------
  // The `.generate` chain step (writes.md §5): a block of row-aware
  // generators, keyed by column, run in chain order after the column-level
  // generators. `Model.generate(fn, options)` carries the options on the
  // function itself, the `Model.scope` precedent, so the block's shape stays
  // a plain object of functions.

  /** The options `Model.generate` carries. Closed: `onUpdate` is the one
   * knob (`Column.generate`'s). */
  export type GenerateOptions = {
    readonly onUpdate?: boolean;
    /** The host's hatch for a generator colliding with an applied trait's
     * (traits.md "Scopes and generators"): the override drops the earlier
     * generator entirely. */
    readonly override?: true;
  };
  export const generateOptionsKey = Symbol("orm.generate.options");

  /** One `.generate` entry as the runtime sees it. */
  export type Generator = ((draft: any, q: any) => unknown) & {
    readonly [generateOptionsKey]?: GenerateOptions;
  };
  /** One `.generate` block: generators keyed by property name. */
  export type GenerateBlock = { readonly [prop: string]: Generator };

  /** `Model.generate(fn, options)`: the options ride the function (an
   * intersection, not a wrapper, so the block's inference is unchanged).
   * `F` admits `undefined` because a block entry is an optional property:
   * the contextual type that reaches this call is `Entry | undefined`, and
   * a constraint refusing it would fall back to untyped parameters
   * (probed 2026-10-21); the parameter itself still demands a function. */
  export const tagGenerator = <
    F extends ((...args: never[]) => unknown) | undefined,
    const O extends GenerateOptions,
  >(
    fn: F & ((...args: never[]) => unknown),
    options?: O,
  ): F & { readonly [generateOptionsKey]: O } =>
    // A wrapper, never a mutation of `fn`: one function may serve several
    // entries with different options.
    Object.assign((...args: never[]) => (fn as (...args: never[]) => unknown)(...args), {
      [generateOptionsKey]: options,
    }) as never;

  const generateOptionsOf = (generator: Generator): GenerateOptions | undefined =>
    generator[generateOptionsKey];

  /** A generator's result as an effect: a plain value or an Effect. */
  const produced = (value: unknown): Effect.Effect<unknown, unknown, unknown> =>
    Effect.isEffect(value) ? (value as Effect.Effect<unknown, unknown, unknown>) : Effect.succeed(value);

  /** Runs generation over a draft (writes.md §5): column generators first,
   * then each `.generate` block in chain order, each block over the draft
   * as the earlier ones left it (a same-block sibling is not visible). A
   * generator fills its column only when the draft leaves it out, and on
   * update only when it opted in (`onUpdate`). Query-backed generators
   * receive the model's relation over `adapter`, and every generator runs
   * with that adapter as the `Orm.Adapter` service, so `q` joins the
   * write's transaction. Returns a new draft; the input is untouched. */
  export const generate = (
    model: any,
    draft: { readonly [prop: string]: unknown },
    mode: "create" | "update",
    adapter: Adapter,
    /** On update, the receiver's current columns: what a block's draft
     * shows beneath the request (writes.md §6, `this` is `previous` with
     * the changes applied). Fill decisions read the request alone. */
    previous: { readonly [prop: string]: unknown } = {},
  ): Effect.Effect<{ readonly [prop: string]: unknown }, any, any> =>
    Effect.gen(function* () {
      const meta = Reflect_.of(model);
      const out: { [prop: string]: unknown } = { ...draft };
      const wanted = (prop: string, onUpdate: boolean) =>
        out[prop] === undefined && (mode === "create" || onUpdate);
      for (const [prop, column] of Object.entries(meta.columns)) {
        const generator = Column.info(column).generate;
        if (generator !== undefined && wanted(prop, generator.onUpdate))
          out[prop] = yield* produced(generator.make());
      }
      const q = Relation_.create(model, { adapter });
      // a block reached twice (a trait applied directly and through a
      // composing trait) runs once
      const ran = new Set<Write.GenerateBlock>();
      for (const block of meta.generators) {
        if (ran.has(block)) continue;
        ran.add(block);
        const seen = { ...previous, ...out };
        for (const [prop, generator] of Object.entries(block))
          if (wanted(prop, generateOptionsOf(generator)?.onUpdate === true))
            out[prop] = yield* produced(generator(seen, q));
      }
      return out;
    }).pipe(Effect.provideService(Orm.Adapter, adapter as never));

  /** The columns a bulk update cannot generate: `.generate` entries with
   * `onUpdate` need the row. Refused by name unless the changes supply
   * them (writes.md §2), the runtime twin of `Payload.BulkGenerators`. */
  const refuseRowGenerators = (
    model: any,
    changes: { readonly [prop: string]: unknown },
    verb = "updateAll",
  ): void => {
    const meta = Reflect_.of(model);
    for (const block of meta.generators)
      for (const [prop, generator] of Object.entries(block))
        if (generateOptionsOf(generator)?.onUpdate === true && changes[prop] === undefined)
          throw new Error(
            `${verb} on ${meta.name}: "${prop}" is generated from the row (a .generate entry with ` +
              `onUpdate), which a bulk update has none of. Supply the column, or update records one by one.`,
          );
  };

  // --------------------------------- hooks ---------------------------------
  // Hooks are instance methods discovered by reserved name (writes.md §6).
  // A hook may return a plain value, an Effect, or a promise; a promise
  // hook follows the Effect lane's rules (`Execute.lift`): a rejection is
  // a defect unless it is a failure the stack already produced, which
  // passes through as itself. A synchronous throw is a defect too.

  type Payload = { readonly [prop: string]: unknown };

  /** One hook call as an effect: `fn(subject, context)` (traits.md "Hooks:
   * a chain step"; a trait's parameters ride as the trailing argument). */
  const invoke = (
    hook: Reflect_.HookFn,
    subject: any,
    context: unknown,
  ): Effect.Effect<unknown, unknown, unknown> => Execute.callback(() => hook(subject, context));

  /** A before-hook's outcome as a patch: an object, else nothing. */
  const patchOf = (outcome: unknown): Payload =>
    typeof outcome === "object" && outcome !== null && !Array.isArray(outcome) ? (outcome as Payload) : {};

  /** The draft a before-hook or `validate` receives (writes.md §6): an
   * instance of the class with the draft's columns assigned, no record
   * state, and `patch` as an own const identity. */
  const makeDraft = (cls: any, columns: Payload): any => {
    const draft = new cls();
    for (const prop of Reflect_.of(cls).columnNames.keys()) draft[prop] = columns[prop];
    Object.defineProperty(draft, "patch", { value: (patch: unknown) => patch });
    return draft;
  };

  /** Runs the named before-hook across the blocks in chain order, each
   * block's patch merging over the change set before the next block sees
   * it; returns the set as the blocks left it. `subjectOf` builds the
   * draft's columns from the set so far (the set itself on create,
   * `previous` with it applied on update), `contextOf` the context. */
  const runBefore = (
    cls: any,
    name: "beforeCreate" | "beforeUpdate",
    changes: Payload,
    subjectOf: (changes: Payload) => Payload,
    contextOf: (changes: Payload) => unknown,
  ): Effect.Effect<Payload, unknown, unknown> =>
    Effect.gen(function* () {
      let current = changes;
      for (const fn of Reflect_.hooksOf(cls, name)) {
        const patch = patchOf(yield* invoke(fn, makeDraft(cls, subjectOf(current)), contextOf(current)));
        current = { ...current, ...requested(patch) };
      }
      return current;
    });

  /** Runs `validate` across the blocks: every block runs, the
   * `ValidationFailed` issues concatenate into one failure naming the
   * host, and a failure of any other kind stops at the first. */
  const runValidate = (cls: any, draft: Payload, context: unknown): Effect.Effect<void, unknown, unknown> =>
    Effect.gen(function* () {
      const issues: Failure.ValidationFailed["issues"][number][] = [];
      for (const fn of Reflect_.hooksOf(cls, "validate")) {
        const refused = yield* invoke(fn, makeDraft(cls, draft), context).pipe(
          Effect.map(() => undefined),
          Effect.catch((error) =>
            error instanceof Failure.ValidationFailed ? Effect.succeed(error) : Effect.fail(error),
          ),
        );
        if (refused !== undefined) issues.push(...refused.issues);
      }
      if (issues.length > 0)
        return yield* Effect.fail(new Failure.ValidationFailed({ model: Reflect_.of(cls).name, issues }));
    });

  /** Runs an after-hook or `beforeDelete` across the blocks in chain
   * order, stopping at the first failure. */
  const runEach = (cls: any, name: Payload_.HookName, subject: any, context: unknown): Effect.Effect<void, unknown, unknown> =>
    Effect.gen(function* () {
      for (const fn of Reflect_.hooksOf(cls, name)) yield* invoke(fn, subject, context);
    });

  /** The create-side pipeline for one row up to the wire (writes.md §6):
   * generation, `beforeCreate` (its patch merging OVER the values),
   * `validate` on the final draft, encoding. `values` holds columns only
   * (the nested walk resolved the slots). */
  const prepareCreate = (
    cls: any,
    values: Payload,
    state: Relation_.State,
    adapter: Adapter,
  ): Effect.Effect<Wire, Failure.ValidationFailed, any> =>
    Effect.gen(function* () {
      const generated: Payload = yield* generate(cls, { ...defaults(cls, state.conditions), ...requested(values) }, "create", adapter);
      const draft = yield* runBefore(cls, "beforeCreate", generated, (changes) => changes, () => ({ tx: adapter }));
      yield* runValidate(cls, draft, { tx: adapter });
      return yield* encodeValues(cls, draft);
    });

  // ------------------------------ nested writes -----------------------------
  // The payload's association slots (writes.md §3, §4): a record points the
  // association at that row (writing the key on whichever side holds it),
  // a plain object or `Target.values` inserts a row, `Target.changes`
  // patches the one row reached. Inline belongsTo members build first,
  // then the node, then has-side members with the key injected. The
  // walk produces a tree of ROWS plus the records passed by reference, so
  // the result can be materialized twice: over the transaction for the
  // after-hooks, over the caller's adapter for the return.

  type Slot =
    | { readonly kind: "record"; readonly record: any }
    /** `target` is the class `Target.values(...)` named; a plain object
     * leaves it undefined and the caller resolves the association's
     * target (a code-split one may still be in flight). */
    | { readonly kind: "values"; readonly values: Payload; readonly target: any }
    | { readonly kind: "changes"; readonly changes: Payload; readonly target: any }
    | { readonly kind: "null" };

  const isRecord = (value: unknown): boolean =>
    typeof value === "object" && value !== null && (value as { [$state]?: unknown })[$state] !== undefined;

  /** The property a database column name belongs to on a model. */
  const propOf = (model: any, column: string): string => {
    const meta = Reflect_.of(model);
    const prop = meta.propNames.get(column);
    if (prop === undefined) throw new Error(`${meta.name}: no column is named "${column}".`);
    return prop;
  };

  /** What a slot value means (writes.md §4): decided by what the value IS,
   * never by its shape. */
  const slotOf = (model: any, key: string, association: Association.Any, value: unknown): Slot => {
    const meta = Reflect_.of(model);
    if (value === null) return { kind: "null" };
    if (isRecord(value)) return { kind: "record", record: value };
    const marked = (value as { [Payload_.payloadMark]?: { kind: Payload_.PayloadKind; target: any } })[
      Payload_.payloadMark
    ];
    if (marked !== undefined)
      return marked.kind === "values"
        ? { kind: "values", values: value as Payload, target: marked.target }
        : { kind: "changes", changes: value as Payload, target: marked.target };
    if (association.kind === "polymorphicBelongsTo")
      throw new Error(
        `"${key}" on ${meta.name}: a plain object cannot name its polymorphic target; use Target.values({...}) ` +
          `(or pass a record).`,
      );
    if (typeof value !== "object" || Array.isArray(value))
      throw new Error(`"${key}" on ${meta.name}: a slot takes a record, an inline insert, or Target.changes(...).`);
    return { kind: "values", values: value as Payload, target: undefined };
  };

  /** The association's target class, awaited (a code-split target). */
  const targetOf = (association: Association.Any): Effect.Effect<any> =>
    Effect.promise(() => Association.resolveTarget(association as Association.Targeted));

  /** The tree a nested create or update built: the node's row, and per
   * slot key what the member became. */
  type Node = {
    readonly cls: any;
    readonly row: Adapter.Row;
    readonly branches: Map<string, Branch>;
    /** The record the after-hook saw (over the transaction): when the
     * write joined the caller's transaction it is the record returned,
     * so one record serves both (writes.md §6). */
    readonly record?: any;
    /** The record this node replaces (a re-parented child, an updated
     * receiver): its loaded state is inherited by the new record. */
    readonly inherit?: any;
    /** Members the inherited state must drop (routed through a changed
     * column). */
    readonly dropped?: ReadonlySet<string>;
  };
  // A belongsTo or polymorphic slot given a record is the record itself
  // (`ref`); a has-side item is always a node (a re-parented or unwritten
  // child is a new record over its row).
  type Branch =
    | { readonly kind: "ref"; readonly record: any }
    | { readonly kind: "node"; readonly node: Node }
    | { readonly kind: "nodes"; readonly items: readonly { readonly kind: "node"; readonly node: Node }[] }
    | { readonly kind: "none" };

  /** Refuses, before any child row is written, a plural slot whose member
   * orders by a derivation this adapter's matcher cannot evaluate: the
   * array the write returns is sorted in memory (`inMemberOrder`), and a
   * sort that failed after the rows were written would leave them written
   * with no record returned. */
  const assertOrderEvaluable = (cls: any, key: string, association: Association.Any, adapter: Adapter): void => {
    const order = Reflect_.relationTarget(cls, key, association)?.order;
    if (order === undefined) return;
    const matcher = Matcher.forAdapter(adapter, Orm.config.matcher);
    for (const entry of order)
      Query.Operand.fold<void>(entry.operand, {
        column: () => {},
        scalar: () => {},
        derived: (_inner, node) => {
          if (!matcher.evaluable(node))
            throw new Error(
              `"${key}" on ${Reflect_.of(cls).name}: the member is ordered by the derivation "${node.name}", ` +
                `which has no in-memory evaluation here, so the array a write returns cannot be put in the ` +
                `member's order. Write the rows through the target model, or give the derivation an \`evaluate\`.`,
            );
        },
      });
  };

  /** The rows a write built for a plural member, in the member's order
   * (ordered-has-many.md): an ordered hasMany's array is in its order
   * wherever it comes from, so the record a write returns and the record
   * a later load returns agree. Sorted by the adapter's own comparison
   * (text by its collation, text-ordering.md). A member with no order
   * keeps the payload's order. */
  const inMemberOrder = <I extends { readonly node: Node }>(
    cls: any,
    key: string,
    association: Association.Any,
    items: readonly I[],
    adapter: Adapter,
  ): readonly I[] => {
    const order = items.length < 2 ? undefined : Reflect_.relationTarget(cls, key, association)?.order;
    if (order === undefined) return items;
    const target = Association.syncTarget(association as Association.Targeted);
    const meta = Reflect_.of(target);
    const byRow = new Map(items.map((item) => [item.node.row, item] as const));
    return Matcher.forAdapter(adapter, Orm.config.matcher, { columns: () => meta.columnsByName })
      .sorted([...byRow.keys()], order, meta.table)
      .map((row) => byRow.get(row)!);
  };

  /** Serves the parent on the has-side children of one branch (writes.md
   * §3): every member of the child routed through the injected columns
   * (the inverse belongsTo or polymorphic member) is loaded from the
   * parent's row as a bare record of its own (`parent`, built by the
   * caller once per parent and shared by every branch: a fresh memo, since
   * the parent record itself carries preloads the child's type does not
   * claim). `injected` is the caller's, computed once per branch. The
   * write holds the parent's row on every path, so the child never has to
   * load it. */
  const serveParent = (
    children: readonly any[],
    parentCls: any,
    parent: () => any,
    target: any,
    injected: Payload,
  ): void => {
    if (children.length === 0) return;
    const routed = routedThroughInjected(target, injected);
    if (routed.size === 0) return;
    const record = parent();
    for (const child of children) {
      const state = stateOf(child);
      for (const member of routed) {
        state.preloads.set(member, { dnf: "all", target: parentCls, children: {}, value: record, bare: true });
        state.rawIncludes.set(member, {});
      }
    }
  };
  /** The parent's bare record over `adapter`, built on the first read. */
  const bareParent = (parentCls: any, parentRow: Adapter.Row, adapter: Adapter): (() => any) => {
    let record: any;
    return () => (record ??= materialize(parentCls, parentRow, adapter, {}, new WeakMap()));
  };
  /** The child's members routed through the injected columns (the named
   * inverse, belongsTo or polymorphic). */
  const routedThroughInjected = (target: any, injected: Payload): ReadonlySet<string> => {
    const targetMeta = Reflect_.of(target);
    return Reflect_.routedMembers(target, new Set(Object.keys(injected).map((prop) => targetMeta.columnNames.get(prop)!)));
  };

  /** Materializes a node tree over `adapter`: the record from its row, the
   * inherited state, and each slot as a loaded branch (a passed record by
   * reference, built rows as records, has-side children with the parent
   * served as their inverse). */
  const materializeNode = (node: Node, adapter: Adapter, memo: MaterializeMemo = new WeakMap()): any => {
    if (node.record !== undefined && stateOf(node.record).adapter === adapter) return node.record;
    const record = materialize(node.cls, node.row, adapter, {}, memo);
    if (node.inherit !== undefined) inheritState(node.inherit, record, node.dropped ?? new Set());
    const state = stateOf(record);
    const meta = Reflect_.of(node.cls);
    const parent = bareParent(node.cls, node.row, adapter);
    for (const [key, branch] of node.branches) {
      const association = meta.associations.get(key)!;
      const value =
        branch.kind === "none"
          ? null
          : branch.kind === "ref"
            ? branch.record
            : branch.kind === "node"
              ? materializeNode(branch.node, adapter, memo)
              : inMemberOrder(node.cls, key, association, branch.items, adapter).map((item) =>
                  materializeNode(item.node, adapter, memo),
                );
      const target =
        association.kind === "polymorphicBelongsTo"
          ? value === null
            ? undefined
            : (value as { constructor: unknown }).constructor
          : Association.syncTarget(association as Association.Targeted);
      if (association.kind === "hasOne" || association.kind === "hasMany")
        serveParent(
          Array.isArray(value) ? value : [value],
          node.cls,
          parent,
          target,
          injectedColumns(node.cls, key, association, target, idOf(node.cls, node.row)),
        );
      const plural = association.kind === "hasMany";
      const preload: PreloadBranch = plural
        ? { dnf: "all", target, children: {}, value }
        : { dnf: "all", target, children: {}, value, bare: true };
      state.preloads.set(key, preload);
      state.rawIncludes.set(key, {});
    }
    return record;
  };

  /** The columns a belongsTo or polymorphic slot writes on the receiver:
   * the foreign key, or the polymorphic reference by its layout. */
  const referenceColumns = (
    model: any,
    key: string,
    association: Association.Any,
    target: any,
    id: unknown,
  ): Payload => {
    if (association.kind === "belongsTo")
      return { [propOf(model, Reflect_.belongsToForeignKey(model, key, association))]: id };
    const ref = Reflect_.polymorphicRef(model, key, association as Association.PolymorphicBelongsTo<any>);
    const type = target === undefined ? null : Reflect_.of(target).name;
    if (ref.layout === "columns")
      return { [propOf(model, ref.typeColumn)]: type, [propOf(model, ref.idColumn)]: id };
    if (type === null) return { [propOf(model, ref.column)]: null };
    // the decoded value of the single column: text for the delimited
    // layout, the object for the json one
    return { [propOf(model, ref.column)]: ref.layout === "json" ? jsonRef(type, id) : Polymorphic.refValue(ref, type, id) };
  };
  /** The json layout's decoded reference: JSON holds no bigint, so a
   * bigint id is its decimal string (what `Polymorphic.refValue` writes). */
  const jsonRef = (type: string, id: unknown) => ({ type, id: typeof id === "bigint" ? id.toString() : id });

  /** The columns the parent injects into a has-side child: the named
   * inverse's key, or, for a polymorphic inverse, its reference columns
   * pointing at the parent. */
  const injectedColumns = (model: any, key: string, association: Association.HasMany<any> | Association.HasOne<any>, target: any, parentId: unknown): Payload => {
    const routing = Reflect_.polymorphicRouting(model, key, association, target);
    if (routing === undefined) return { [propOf(target, Reflect_.hasForeignKey(model, key, association, target))]: parentId };
    const ownerType = Reflect_.of(model).name;
    if (routing.via === undefined) {
      const typeColumn = (routing.typeCondition as { operand: { column: string } }).operand.column;
      return { [propOf(target, typeColumn)]: ownerType, [propOf(target, routing.foreignKey)]: parentId };
    }
    return {
      [propOf(target, routing.foreignKey)]:
        routing.via.ref.layout === "json"
          ? jsonRef(ownerType, parentId)
          : Polymorphic.refValue(routing.via.ref, ownerType, parentId),
    };
  };

  /** Whether a child record already points at the parent by the injected
   * columns, compared on the decoded values: a json reference by its type
   * and id (never by key order), ids across number and bigint kinds by
   * their decimal text. */
  const alreadyPoints = (child: any, injected: Payload): boolean =>
    Object.entries(injected).every(([prop, value]) => sameReference(child[prop], value));
  const sameReference = (a: unknown, b: unknown): boolean => {
    if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
      const x = a as { type?: unknown; id?: unknown };
      const y = b as { type?: unknown; id?: unknown };
      return x.type === y.type && sameId(x.id, y.id);
    }
    return sameId(a, b);
  };
  const sameId = (a: unknown, b: unknown): boolean =>
    a === b || ((typeof a === "bigint" || typeof b === "bigint") && a != null && b != null && String(a) === String(b));

  /** A `ValidationFailed` from a nested write, its issue paths prefixed
   * with the slot key (and index). */
  const nested = <A, E, R>(effect: Effect.Effect<A, E, R>, ...prefix: readonly (string | number)[]) =>
    Effect.mapError(effect, (error) =>
      error instanceof Failure.ValidationFailed
        ? new Failure.ValidationFailed({
            model: error.model,
            issues: error.issues.map((issue) => ({ ...issue, path: [...prefix, ...issue.path] })),
          })
        : error,
    ) as Effect.Effect<A, E, R>;

  /** The exactly-one-of rule, closed at runtime for the pairs the type
   * cannot see (a payload typed around it, a nested slot's elements): a
   * payload that supplies a reference member AND that member's key
   * column with a different value is refused as `ValidationFailed` at
   * the key column, naming both. An inline insert's row has no id
   * before it runs, so a key supplied beside one can never agree. */
  const disagreement = (
    model: any,
    key: string,
    payload: Payload,
    columns: Payload,
    inserting: boolean,
  ): Failure.ValidationFailed | undefined =>
    disagreeing(model, payload, columns, inserting, (prop, value, supplied) =>
      `the member "${key}" and its key column "${prop}" disagree: ` +
      (inserting
        ? `"${key}" inserts a new row, so "${prop}" cannot be supplied beside it`
        : `"${key}" points at ${show(value)}, "${prop}" says ${show(supplied)}`) +
      `; supply one of them.`);

  /** The has-side twin of `disagreement`: a child created under a parent
   * (a handle `create` or `insertAll`, a has-side slot) that supplies one
   * of the injected columns with a value other than the parent's is
   * refused as `ValidationFailed` on the child at that column; one that
   * supplies a member routed through them (the inverse) pointing
   * elsewhere is refused at that member, naming the injected column it
   * disagrees with (the payload never carried the column, so the column
   * is not what is blamed). A key or member that agrees is simply the
   * injected value, spelled out. */
  const injectedDisagreement = (
    target: any,
    ownerName: string,
    key: string,
    values: Payload,
    injected: Payload,
  ): Failure.ValidationFailed | undefined => {
    const refused = disagreeing(target, values, injected, false, (prop, value, supplied) =>
      `"${prop}" disagrees with the "${key}" parent on ${ownerName} this row is created under: ` +
      `the parent routes by ${show(value)}, "${prop}" says ${show(supplied)}; leave it out or make them agree.`);
    if (refused !== undefined) return refused;
    const meta = Reflect_.of(target);
    for (const member of routedThroughInjected(target, injected)) {
      const supplied = values[member];
      if (supplied === undefined) continue;
      const association = meta.associations.get(member)!;
      const slot = slotOf(target, member, association, supplied);
      const issue = (message: string) =>
        new Failure.ValidationFailed({ model: meta.name, issues: [{ path: [member], message }] });
      const under = `the "${key}" parent on ${ownerName} this row is created under`;
      if (slot.kind === "values")
        return issue(
          `the member "${member}" disagrees with ${under}: "${member}" inserts a new row, while the parent ` +
            `injects ${Object.keys(injected).map((prop) => `"${prop}"`).join(" and ")}; leave it out.`,
        );
      if (slot.kind !== "record" && slot.kind !== "null") continue;
      const named =
        slot.kind === "null"
          ? referenceColumns(target, member, association, undefined, null)
          : referenceColumns(target, member, association, slot.record.constructor, slot.record["id"]);
      for (const [prop, value] of Object.entries(injected)) {
        if (!(prop in named) || sameReference(named[prop], value)) continue;
        return issue(
          `the member "${member}" disagrees with ${under}: the parent injects "${prop}" = ${show(value)}, ` +
            `"${member}" ${slot.kind === "null" ? "is null" : `points at ${show(named[prop])}`}; leave it out or make them agree.`,
        );
      }
    }
    return undefined;
  };

  /** The first column of `columns` the payload supplies with another
   * value (every supplied value when `inserting`, since the row has no
   * id yet), as a `ValidationFailed` at that column with the given
   * message; undefined when every supplied value agrees. */
  const disagreeing = (
    model: any,
    payload: Payload,
    columns: Payload,
    inserting: boolean,
    message: (prop: string, value: unknown, supplied: unknown) => string,
  ): Failure.ValidationFailed | undefined => {
    for (const [prop, value] of Object.entries(columns)) {
      const supplied = payload[prop];
      if (supplied === undefined || (!inserting && sameReference(supplied, value))) continue;
      return new Failure.ValidationFailed({
        model: Reflect_.of(model).name,
        issues: [{ path: [prop], message: message(prop, value, supplied) }],
      });
    }
    return undefined;
  };
  const show = (v: unknown) => (typeof v === "object" && v !== null ? JSON.stringify(v) : String(v));
  const injectedAgreed = (target: any, ownerName: string, key: string, values: Payload, injected: Payload) => {
    const refused = injectedDisagreement(target, ownerName, key, values, injected);
    return refused === undefined ? Effect.void : Effect.fail(refused);
  };

  /** The reference members of a payload resolved to their columns
   * (writes.md §3: inline belongsTo members build first). */
  const resolveReferences = (
    model: any,
    payload: Payload,
    tx: Adapter,
    branches: Map<string, Branch>,
    allowChanges: boolean,
    receiver: any,
  ): Effect.Effect<Payload, any, any> =>
    Effect.gen(function* () {
      const meta = Reflect_.of(model);
      let columns: Payload = {};
      for (const [key, value] of Object.entries(requested(payload))) {
        const association = meta.associations.get(key);
        if (association === undefined || (association.kind !== "belongsTo" && association.kind !== "polymorphicBelongsTo"))
          continue;
        const slot = slotOf(model, key, association, value);
        const agreed = (resolved: Payload, inserting = false) => {
          const refused = disagreement(model, key, payload, resolved, inserting);
          return refused === undefined ? Effect.succeed(resolved) : Effect.fail(refused);
        };
        switch (slot.kind) {
          case "null":
            columns = { ...columns, ...(yield* agreed(referenceColumns(model, key, association, undefined, null))) };
            branches.set(key, { kind: "none" });
            break;
          case "record":
            columns = {
              ...columns,
              ...(yield* agreed(referenceColumns(model, key, association, slot.record.constructor, slot.record["id"]))),
            };
            branches.set(key, { kind: "ref", record: slot.record });
            break;
          case "values": {
            const target = slot.target ?? (yield* targetOf(association));
            yield* agreed(referenceColumns(model, key, association, target, undefined), true);
            const node = yield* nested(createNode(target, slot.values, Relation_.stateOf(Relation_.create(target, { adapter: tx }))!, tx), key);
            columns = { ...columns, ...referenceColumns(model, key, association, target, idOf(target, node.row)) };
            branches.set(key, { kind: "node", node });
            break;
          }
          case "changes": {
            if (!allowChanges)
              throw new Error(`"${key}" on ${meta.name}: changes have nothing to reference on create; pass values or a record.`);
            // the row the member currently reaches is the referent: a key
            // column supplied beside the changes must name the same row
            const current = Object.fromEntries(
              Object.keys(referenceColumns(model, key, association, undefined, null)).map((prop) => [prop, receiver[prop]]),
            );
            yield* agreed(current);
            const node = yield* nested(changeReferent(model, key, association, slot, receiver, tx), key);
            branches.set(key, { kind: "node", node });
            break;
          }
        }
      }
      return columns;
    });

  /** `Target.changes` on a belongsTo or polymorphic member: the row the
   * receiver currently reaches, updated through the target's pipeline;
   * no referent or a differing polymorphic class is `StaleRecord` naming
   * the member (writes.md §3). */
  const changeReferent = (
    model: any,
    key: string,
    association: Association.Any,
    slot: Extract<Slot, { kind: "changes" }>,
    receiver: any,
    tx: Adapter,
  ): Effect.Effect<Node, any, any> =>
    Effect.gen(function* () {
      const meta = Reflect_.of(model);
      const stale = () =>
        Effect.fail(new Failure.StaleRecord({ model: meta.name, id: receiver["id"], member: key }));
      const state = stateOf(receiver);
      let id: unknown;
      if (association.kind === "belongsTo") {
        id = state.row[Reflect_.belongsToForeignKey(model, key, association)];
      } else {
        const ref = Reflect_.polymorphicRef(model, key, association as Association.PolymorphicBelongsTo<any>);
        const parsed = Polymorphic.read(ref, state.row);
        if (parsed === null || parsed.type !== Reflect_.of(slot.target).name) return yield* stale();
        id = Polymorphic.targetId(ref, parsed, Reflect_.referenceIdKind(slot.target, ref));
      }
      if (id === null || id === undefined) return yield* stale();
      const current = yield* loadOne(slot.target, [{ operand: { column: "id" }, op: "eq", value: id }], tx);
      if (current === undefined) return yield* stale();
      return yield* updateNode(current, slot.changes, tx);
    });

  /** One row of the target by its conditions, materialized over `adapter`. */
  const loadOne = (target: any, conditions: readonly Query.Condition[], adapter: Adapter) =>
    Effect.gen(function* () {
      const meta = Reflect_.of(target);
      const rows = yield* Execute.select(adapter, {
        type: "select",
        model: meta.name,
        table: meta.table,
        conditions,
        order: [],
        limit: 1,
        includes: [],
      });
      const row = rows[0];
      return row === undefined
        ? undefined
        : yield* Failure.decoding(meta.name, () => materialize(target, row, adapter, {}, new WeakMap()));
    });

  /** The has-side members of a payload, after the node exists (writes.md
   * §3): records re-parented through the child's update pipeline unless
   * already pointing, inline inserts with the key injected, `changes` on
   * the current child. */
  const resolveChildren = (
    model: any,
    payload: Payload,
    parentId: unknown,
    tx: Adapter,
    branches: Map<string, Branch>,
    allowChanges: boolean,
    receiver: any,
  ): Effect.Effect<void, any, any> =>
    Effect.gen(function* () {
      const meta = Reflect_.of(model);
      for (const [key, value] of Object.entries(requested(payload))) {
        const association = meta.associations.get(key);
        if (association === undefined) continue;
        if (association.kind !== "hasOne" && association.kind !== "hasMany") {
          if (association.kind === "hasManyThrough" || association.kind === "hasOneThrough")
            throw new Error(`"${key}" on ${meta.name}: a through member has no join row to write; it is not a payload slot.`);
          continue;
        }
        // A hasOne that is the first row of an ordered relation
        // (has-one-relation-target.md): a row written through it would be
        // the member only if it also sorted first.
        if (association.kind === "hasOne" && association.first)
          throw new Error(
            `"${key}" on ${meta.name} is the first row of an ordered relation: it is not a payload slot. ` +
              `Write the row through the hasMany over the same table, or on the target model.`,
          );
        const target = yield* targetOf(association);
        const injected = injectedColumns(model, key, association, target, parentId);
        const one = (
          element: unknown,
          ...prefix: readonly (string | number)[]
        ): Effect.Effect<{ readonly kind: "node"; readonly node: Node }, any, any> =>
          Effect.gen(function* () {
            const slot = slotOf(model, key, association, element);
            switch (slot.kind) {
              case "record": {
                // A relation target's plain-value conditions are written
                // onto the record beside the key, the values a new row
                // gets (has-one-relation-target.md): the member must be
                // what was written.
                const written = {
                  ...defaults(target, Reflect_.relationTarget(model, key, association)?.conditions ?? []),
                  ...injected,
                };
                if (!alreadyPoints(slot.record, written))
                  return { kind: "node", node: yield* nested(updateNode(slot.record, written, tx), ...prefix) };
                // already pointing: not written, but a NEW record over the
                // same row, since the parent is served as its inverse and a
                // record is never changed in place
                const childState = stateOf(slot.record);
                return {
                  kind: "node",
                  node: {
                    cls: target,
                    row: childState.row,
                    branches: new Map(),
                    inherit: slot.record,
                    dropped: routedThroughInjected(target, injected),
                  },
                };
              }
              case "values":
                yield* nested(injectedAgreed(target, meta.name, key, slot.values, injected), ...prefix);
                return {
                  kind: "node",
                  node: yield* nested(
                    // a relation target's conditions ride the insert's
                    // relation, so its plain-value equalities fill the row
                    // as `Model.where({...}).create(...)` does
                    createNode(
                      target,
                      { ...slot.values, ...injected },
                      Relation_.stateOf(
                        Relation_.create(target, {
                          adapter: tx,
                          conditions: Reflect_.relationTarget(model, key, association)?.conditions ?? [],
                        }),
                      )!,
                      tx,
                    ),
                    ...prefix,
                  ),
                };
              case "changes": {
                if (!allowChanges)
                  throw new Error(`"${key}" on ${meta.name}: changes have nothing to reference on create; pass values or a record.`);
                // every routing condition: the key and, under a polymorphic inverse with
                // the columns layout, the type arm
                const current = yield* loadOne(target, handleConditions(receiver, key, association, target, [], "update"), tx);
                if (current === undefined)
                  return yield* Effect.fail(new Failure.StaleRecord({ model: meta.name, id: parentId, member: key }));
                return { kind: "node", node: yield* nested(updateNode(current, slot.changes, tx), ...prefix) };
              }
              case "null":
                throw new Error(`"${key}" on ${meta.name}: a has-side slot takes a record or an inline insert, not null.`);
            }
          });
        if (association.kind === "hasMany") {
          // plural slots exist on create only (`allowChanges` is the update side)
          if (allowChanges)
            throw new Error(`"${key}" on ${meta.name}: a plural slot is a create-only slot; use handle.create or handle.updateAll.`);
          if (!Array.isArray(value))
            throw new Error(`"${key}" on ${meta.name}: a hasMany slot takes the full set as an array.`);
          if (value.length > 1) assertOrderEvaluable(model, key, association, tx);
          const items: { readonly kind: "node"; readonly node: Node }[] = [];
          for (const [index, element] of value.entries()) items.push(yield* one(element, key, index));
          branches.set(key, { kind: "nodes", items });
        } else branches.set(key, yield* one(value, key));
      }
    });
  /** The columns of a payload (the slots removed). */
  const columnsOnly = (model: any, payload: Payload): Payload => {
    const meta = Reflect_.of(model);
    return Object.fromEntries(Object.entries(payload).filter(([key]) => !meta.associations.has(key)));
  };

  /** One node of a nested create (writes.md §3 "Order of a nested create"):
   * inline belongsTo members, then the node's own pipeline and insert,
   * then the has-side members, then `afterCreate` with the nested
   * members loaded (over the transaction). */
  const createNode = (
    cls: any,
    payload: Payload,
    state: Relation_.State,
    tx: Adapter,
  ): Effect.Effect<Node, any, any> =>
    Effect.gen(function* () {
      const meta = Reflect_.of(cls);
      const branches = new Map<string, Branch>();
      const references = yield* resolveReferences(cls, payload, tx, branches, false, undefined);
      const wire = yield* prepareCreate(cls, { ...columnsOnly(cls, payload), ...references }, state, tx);
      const rows = yield* Execute.insert(tx, { ...insertStatement(cls, [wire], true), returning: true as const });
      const row = rows[0];
      if (row === undefined) throw new Error(`create on ${meta.name}: the adapter returned no row for the inserted one.`);
      yield* resolveChildren(cls, payload, idOf(cls, row), tx, branches, false, undefined);
      const node: Node = { cls, row, branches };
      enqueueAfterCommit(cls, tx, (base) => Failure.decoding(meta.name, () => materializeNode(node, base)), () => ({}));
      if (!hooked(cls, ["afterCreate"])) return node;
      const record = yield* Failure.decoding(meta.name, () => materializeNode(node, tx));
      yield* runEach(cls, "afterCreate", record, { tx });
      return { ...node, record };
    });

  /** A returned row's id as the model's id column decodes it (the wire
   * form is the driver's; the keys written from it go through the
   * children's codecs, which take the decoded form). */
  const idOf = (cls: any, row: Adapter.Row): unknown => Column.decode(Reflect_.of(cls).columns["id"]!, row["id"]);

  /** Whether a payload names any association slot. */
  const hasSlots = (model: any, payload: Payload): boolean =>
    Object.keys(requested(payload)).some((key) => Reflect_.of(model).associations.has(key));

  /** Whether the slots add a statement of their own (writes.md §9: a
   * write of more than one statement runs in a transaction; a reference
   * slot that only sets the node's key, or a has-side record already
   * pointing at the receiver, adds none). `receiver` is the record under
   * update, undefined on create (where a has-side record always needs
   * its key written, the parent's id not existing yet). */
  const slotsAddStatements = (model: any, payload: Payload, receiver: any): boolean => {
    const meta = Reflect_.of(model);
    return Object.entries(requested(payload)).some(([key, value]) => {
      const association = meta.associations.get(key);
      if (association === undefined || association.kind === "hasManyThrough" || association.kind === "hasOneThrough")
        return false;
      const adds = (element: unknown): boolean => {
        if (element === null || typeof element !== "object") return false;
        if (!isRecord(element)) return true; // an inline insert or a patch
        if (association.kind === "belongsTo" || association.kind === "polymorphicBelongsTo") return false;
        if (receiver === undefined) return true;
        const target = Association.syncTarget(association);
        if (target === undefined) return true;
        return !alreadyPoints(element, injectedColumns(model, key, association, target, receiver["id"]));
      };
      return Array.isArray(value) ? value.some(adds) : adds(value);
    });
  };

  /** One node of an update, nested or not (writes.md §3, §6): singular
   * members resolve before the receiver's own pipeline (`onUpdate`
   * generation, `beforeUpdate`, `validate`, the statement), which runs
   * only when the receiver has column changes of its own; has-side
   * members after; then `afterUpdate` with the nested members loaded,
   * over the transaction. */
  const updateNode = (record: any, changes: Payload, tx: Adapter): Effect.Effect<Node, any, any> =>
    Effect.gen(function* () {
      const state = stateOf(record);
      const cls = state.cls;
      const meta = Reflect_.of(cls);
      const branches = new Map<string, Branch>();
      const references = yield* resolveReferences(cls, changes, tx, branches, true, record);
      const columns = { ...columnsOnly(cls, changes), ...references };
      let row = state.row;
      let dropped: ReadonlySet<string> = new Set();
      let resolved: Payload | undefined;
      if (Object.keys(requested(columns)).length > 0) {
        resolved = yield* prepareUpdate(cls, record, columns, tx);
        const written = yield* updateRow(record, resolved, tx);
        row = written.row;
        dropped = written.dropped;
      }
      yield* resolveChildren(cls, changes, record["id"], tx, branches, true, record);
      const node: Node = { cls, row, branches, inherit: record, dropped };
      // `previous` rebuilt over the base adapter too: the receiver may be
      // over the transaction, closed by the time the entry runs
      if (resolved !== undefined)
        enqueueAfterCommit(cls, tx, (base) => Failure.decoding(meta.name, () => materializeNode(node, base)), (base) => ({
          previous: overAdapter(cls, state.row, base, record),
          changes: resolved,
        }));
      if (!hooked(cls, ["afterUpdate"]) || resolved === undefined) return node;
      const next = yield* Failure.decoding(meta.name, () => materializeNode(node, tx));
      yield* runEach(cls, "afterUpdate", next, { tx, previous: record, changes: resolved });
      return { ...node, record: next };
    });

  /** The update-side pipeline for one row up to the resolved change set
   * (writes.md §6): `onUpdate` generation over the current columns,
   * `beforeUpdate` (its patch merging over the changes), `validate` on
   * the final draft. */
  const prepareUpdate = (cls: any, record: any, columns: Payload, tx: Adapter): Effect.Effect<Payload, any, any> =>
    Effect.gen(function* () {
      const current = currentColumns(record);
      const generated: Payload = yield* generate(cls, columns, "update", tx, current);
      // the draft a before-hook sees is `previous` with the changes applied
      const resolved = yield* runBefore(
        cls,
        "beforeUpdate",
        generated,
        (changes) => ({ ...current, ...changes }),
        (changes) => ({ tx, previous: record, changes }),
      );
      yield* runValidate(cls, { ...current, ...resolved }, { tx, previous: record, changes: resolved });
      return resolved;
    });

  /** Whether a write on the model runs any of the named hooks. */
  const hooked = (cls: any, names: readonly Payload_.HookName[]): boolean =>
    names.some((name) => Reflect_.hooksOf(cls, name).length > 0);

  /** Queues the model's `afterCommit` blocks on the write's transaction
   * (traits.md "Hooks: a chain step"): they run after the commit of the
   * transaction's opener, with the record built over the adapter the
   * transaction was opened over, so it is usable after the commit. */
  const enqueueAfterCommit = (
    cls: any,
    tx: Adapter,
    subject: (base: Adapter) => Effect.Effect<any, any, any>,
    context: (base: Adapter) => unknown,
  ): void => {
    if (!hooked(cls, ["afterCommit"])) return;
    Orm.queueAfterCommit(tx, (base) =>
      Effect.flatMap(subject(base), (record) => runEach(cls, "afterCommit", record, context(base))),
    );
  };

  /** The record an after-hook sees as `this`: over the transaction. When
   * the write joined an enclosing transaction the adapter IS the
   * transaction and one record serves both; otherwise a second record is
   * materialized over the caller's adapter for the return (§6). */
  const overAdapter = (cls: any, row: Adapter.Row, adapter: Adapter, from?: any): any => {
    const record = materialize(cls, row, adapter, {}, new WeakMap());
    if (from !== undefined) inheritState(from, record, new Set());
    return record;
  };

  /** A write that runs more than one statement, or any hook, runs inside
   * a transaction (writes.md §9): joined when the adapter is a guarded
   * transaction, opened through `begin` otherwise, refused without `begin`
   * before any round trip, naming the write and the cure. */
  export const transactional = <A, E, R>(
    adapter: Adapter,
    what: string,
    why: string,
    use: (tx: Adapter) => Effect.Effect<A, E, R>,
    /** The model written: a write with afterCommit hooks inside a driver
     * transaction the ORM did not open is refused here, before its first
     * statement, since that transaction cannot undo a partial write. */
    model?: any,
  ): Effect.Effect<A, E | Orm.WriteError, Exclude<R, Orm.Adapter>> =>
    Orm.transactionOver(
      adapter,
      ((tx: Adapter) =>
        model !== undefined && hooked(model, ["afterCommit"]) && Orm.commitsBlindly(tx)
          ? Effect.die(Orm.blindAfterCommit())
          : use(tx)) as (tx: Orm.DefaultAdapter) => Effect.Effect<A, E, R>,
      { what, why },
    );

  // ------------------------------- the verbs -------------------------------

  /** The relation's equality defaults (writes.md §2): every `eq` arm on a
   * column at the top-level AND of the conditions, descending into `and`
   * groups (scope calls included) and never into `or` groups, as DECODED
   * values keyed by property (condition values are wire form). */
  const defaults = (model: any, conditions: readonly Query.Condition[]): Payload => {
    const meta = Reflect_.of(model);
    const out: { [prop: string]: unknown } = {};
    const fill = (column: string, value: unknown) => {
      // a condition on a column the model does not declare (a scope's
      // native arm) fills nothing
      const prop = meta.propNames.get(column);
      if (prop === undefined) return;
      out[prop] = Column.decode(meta.columns[prop]!, value);
    };
    const walk = (list: readonly Query.Condition[]) => {
      for (const condition of list) {
        if ("and" in condition) walk(condition.and);
        else if ("operand" in condition && "column" in condition.operand && "value" in condition) {
          if (condition.op === "eq") fill(condition.operand.column, condition.value);
          // a one-element in-list is an equality (it narrows like one)
          else if (condition.op === "in" && Array.isArray(condition.value) && condition.value.length === 1)
            fill(condition.operand.column, condition.value[0]);
        }
      }
    };
    walk(conditions);
    return out;
  };

  /** One row of an insert in wire form: the request over the relation's
   * defaults, generated, encoded. */
  const insertRow = (
    model: any,
    values: Payload,
    state: Relation_.State,
    adapter: Adapter,
  ): Effect.Effect<Wire, Failure.ValidationFailed, any> =>
    Effect.gen(function* () {
      const draft = { ...defaults(model, state.conditions), ...requested(values) };
      const generated = yield* generate(model, draft, "create", adapter);
      return yield* encodeValues(model, generated);
    });

  const insertStatement = (model: any, rows: readonly Wire[], returning: boolean, onConflict?: Query.Insert["onConflict"]) => {
    const meta = Reflect_.of(model);
    return {
      type: "insert" as const,
      model: meta.name,
      table: meta.table,
      rows,
      ...(returning ? { returning: true as const } : {}),
      ...(onConflict === undefined ? {} : { onConflict }),
    };
  };

  /** `create` for one or several rows: one insert with returning, the
   * records materialized over the adapter the write resolved from, in
   * row order (writes.md §2). With hooks on the model, or a nested
   * payload, the write runs in a transaction (§9): generation,
   * `beforeCreate`, `validate`, the insert, then `afterCreate` on each
   * record over the transaction (§6); nested slots build around the node
   * (§3). */
  export const createMany = Effect.fn("orm.Model.create")(function* (
    model: any,
    values: readonly Payload[],
    state: Relation_.State,
  ) {
    const adapter = yield* Relation_.executor(state);
    const meta = Reflect_.of(model);
    if (values.some((value) => hasSlots(model, value))) {
      const walk = (tx: Adapter) =>
        Effect.gen(function* () {
          const nodes: Node[] = [];
          for (const value of values) nodes.push(yield* createNode(model, value, state, tx));
          return { nodes, tx };
        });
      const { nodes, tx } =
        hooked(model, ["beforeCreate", "validate", "afterCreate", "afterCommit"]) ||
        values.length > 1 ||
        values.some((value) => slotsAddStatements(model, value, undefined))
          ? yield* transactional(adapter, `create on ${meta.name}`, "a nested payload", walk, model)
          : yield* walk(adapter);
      const memo: MaterializeMemo = new WeakMap();
      return yield* Failure.decoding(meta.name, () =>
        nodes.map((node) => materializeNode(node, tx === adapter ? tx : adapter, memo)),
      );
    }
    if (!hooked(model, ["beforeCreate", "validate", "afterCreate", "afterCommit"])) {
      const rows: Wire[] = [];
      for (const value of values) rows.push(yield* insertRow(model, value, state, adapter));
      const returned = yield* Execute.insert(adapter, { ...insertStatement(model, rows, true), returning: true as const });
      const memo: MaterializeMemo = new WeakMap();
      return yield* Failure.decoding(meta.name, () => returned.map((row) => materialize(model, row, adapter, {}, memo)));
    }
    const { rows, seen, tx } = yield* transactional(
      adapter,
      `create on ${meta.name}`,
      "hooks",
      (tx) =>
      Effect.gen(function* () {
        const wires: Wire[] = [];
        for (const value of values) wires.push(yield* prepareCreate(model, value, state, tx));
        const returned = yield* Execute.insert(tx, { ...insertStatement(model, wires, true), returning: true as const });
        const seen: any[] = [];
        for (const row of returned)
          enqueueAfterCommit(model, tx, (base) => Failure.decoding(meta.name, () => overAdapter(model, row, base)), () => ({}));
        if (hooked(model, ["afterCreate"]))
          for (const row of returned) {
            const record = yield* Failure.decoding(meta.name, () => overAdapter(model, row, tx));
            seen.push(record);
            yield* runEach(model, "afterCreate", record, { tx });
          }
        return { rows: returned, seen, tx };
      }),
      model,
    );
    // joined the caller's transaction: the records the after-hook saw are
    // the records returned (§6); otherwise a second materialization over
    // the caller's adapter
    if (tx === adapter && seen.length === rows.length) return seen;
    const memo: MaterializeMemo = new WeakMap();
    return yield* Failure.decoding(meta.name, () =>
      rows.map((row) => materialize(model, row, tx === adapter ? tx : adapter, {}, memo)),
    );
  });

  export const create = (model: any, values: Payload, state: Relation_.State) =>
    Effect.map(createMany(model, [values], state), (records) => records[0]);

  /** `insertAll`: a count back, generation per row, `skip` as the
   * do-nothing conflict clause (writes.md §2). */
  export const insertAll = Effect.fn("orm.Model.insertAll")(function* (
    model: any,
    values: readonly Payload[],
    options: { readonly onConflict?: "skip" } | undefined,
    state: Relation_.State,
  ) {
    if (values.length === 0) return 0;
    const adapter = yield* Relation_.executor(state);
    const rows: Wire[] = [];
    for (const value of values) rows.push(yield* insertRow(model, value, state, adapter));
    const onConflict = options?.onConflict === "skip" ? { action: "nothing" as const } : undefined;
    return yield* Execute.insert(adapter, insertStatement(model, rows, false, onConflict));
  });

  /** `updateAll`: the changes plus the `onUpdate` generators, encoded
   * inside the effect; an empty request is a no-op (writes.md §2). */
  export const updateAll = (model: any, changes: Payload, state: Relation_.State) =>
    Effect.suspend(() => {
      const request = requested(changes);
      if (Object.keys(request).length === 0) return Effect.succeed(0);
      refuseRowGenerators(model, request);
      return Effect.gen(function* () {
        const adapter = yield* Relation_.executor(state);
        const generated = yield* generate(model, request, "update", adapter);
        const encoded = yield* encodeChanges(model, generated);
        const meta = Reflect_.of(model);
        return yield* Execute.update(adapter, {
          type: "update",
          model: meta.name,
          table: meta.table,
          conditions: state.conditions,
          changes: encoded,
        });
      });
    });

  // ------------------------------- upserts --------------------------------

  /** The upsert options as the runtime sees them: pickers over the
   * keys-echo (`Reflect_.keyEcho`). */
  export type UpsertOptions = {
    readonly conflict?: (c: any) => readonly unknown[];
    readonly update?: (c: any) => readonly unknown[];
  };

  /** A column pick resolved to database column names; a pick that names
   * no column is refused by name. */
  const pickColumns = (model: any, pick: (c: any) => readonly unknown[], what: string): string[] => {
    const meta = Reflect_.of(model);
    return pick(Reflect_.keyEcho).map((picked) => {
      const column = typeof picked === "string" ? meta.columnNames.get(picked) : undefined;
      if (column === undefined)
        throw new Error(`${what} on ${meta.name}: the pick must return columns of ${meta.name} ((c) => [c.email]).`);
      return column;
    });
  };

  const hasConflictTargets = (adapter: Adapter): boolean =>
    Adapter_.effectiveCapabilities(adapter).conflictTargets === true;

  /** The conflict branch's update set (writes.md §2): the picked columns,
   * else every supplied column except the target, database-generated,
   * immutable, lock-version and insert-only app-generated ones; `onUpdate`
   * generators join either way. Supplied means present in some row. */
  const updateSet = (
    model: any,
    rows: readonly Wire[],
    target: readonly string[] | undefined,
    pick: ((c: any) => readonly unknown[]) | undefined,
    verb: string,
  ): string[] => {
    const meta = Reflect_.of(model);
    // Every row must supply the same columns: one SET clause serves the
    // whole statement, and a column one row left out would write that
    // row's default over the existing value on its conflict branch.
    const supplied = new Set(Object.keys(rows[0] ?? {}));
    for (const row of rows) {
      const keys = Object.keys(row);
      const missing = [...supplied].find((column) => !keys.includes(column)) ?? keys.find((column) => !supplied.has(column));
      if (missing !== undefined)
        throw new Error(
          `${verb} on ${meta.name}: "${missing}" is supplied by some rows and not others; every row of a bulk ` +
            `upsert must supply the same columns (the conflict branch writes one set for the whole statement).`,
        );
    }
    // A `.generate` block entry is insert-only unless it opted into onUpdate.
    const blockOnUpdate = new Map<string, boolean>();
    for (const block of meta.generators)
      for (const [prop, generator] of Object.entries(block))
        blockOnUpdate.set(meta.columnNames.get(prop)!, generateOptionsOf(generator)?.onUpdate === true);
    const onUpdate: string[] = [];
    const defaults: string[] = [];
    for (const [prop, column] of Object.entries(meta.columns)) {
      const name = meta.columnNames.get(prop)!;
      if (!supplied.has(name) || target?.includes(name)) continue;
      const info = Column.info(column);
      if (info.generate?.onUpdate === true || blockOnUpdate.get(name) === true) {
        onUpdate.push(name);
        continue;
      }
      if (info.generated || info.immutable || info.lockVersion || info.generate !== undefined || blockOnUpdate.has(name))
        continue;
      defaults.push(name);
    }
    const picked = pick === undefined ? defaults : pickColumns(model, pick, `${verb}'s update`);
    for (const column of picked)
      if (!supplied.has(column))
        throw new Error(
          `${verb} on ${meta.name}: "${column}" is not supplied by the payload, so the conflict branch cannot write it.`,
        );
    const set = [...new Set([...picked, ...onUpdate])];
    if (set.length === 0)
      throw new Error(
        `upsert on ${meta.name}: the update set is empty, so the conflict branch has nothing to write; ` +
          `pick a column, or use insertAll with onConflict: "skip".`,
      );
    return set;
  };

  const upsertRows = (
    model: any,
    values: readonly Payload[],
    options: UpsertOptions | undefined,
    state: Relation_.State,
    returning: boolean,
  ) =>
    Effect.gen(function* () {
      const adapter = yield* Relation_.executor(state);
      for (const value of values) refuseRowGenerators(model, requested(value), returning ? "upsert" : "upsertAll");
      const rows: Wire[] = [];
      for (const value of values) rows.push(yield* insertRow(model, value, state, adapter));
      const verb = values.length === 1 && returning ? "upsert" : "upsertAll";
      const target =
        options?.conflict !== undefined
          ? pickColumns(model, options.conflict, `${verb}'s conflict`)
          : hasConflictTargets(adapter)
            ? [Reflect_.of(model).columnNames.get("id")!]
            : undefined;
      const update = updateSet(model, rows, target, options?.update, verb);
      const onConflict = { ...(target === undefined ? {} : { target }), action: { update } };
      return { adapter, statement: insertStatement(model, rows, returning, onConflict) };
    });

  /** `upsert` (writes.md §2): one insert with the conflict clause and
   * returning; no hooks. */
  export const upsert = Effect.fn("orm.Model.upsert")(function* (
    model: any,
    values: Payload,
    options: UpsertOptions | undefined,
    state: Relation_.State,
  ) {
    const { adapter, statement } = yield* upsertRows(model, [values], options, state, true);
    const rows = yield* Execute.insert(adapter, { ...statement, returning: true as const });
    const row = rows[0];
    if (row === undefined)
      throw new Error(`upsert on ${Reflect_.of(model).name}: the adapter returned no row for the written one.`);
    return yield* Failure.decoding(Reflect_.of(model).name, () =>
      materialize(model, row, adapter, {}, new WeakMap()),
    );
  });

  /** `upsertAll`: the bulk form, a count back. */
  export const upsertAll = Effect.fn("orm.Model.upsertAll")(function* (
    model: any,
    values: readonly Payload[],
    options: UpsertOptions | undefined,
    state: Relation_.State,
  ) {
    if (values.length === 0) return 0;
    const { adapter, statement } = yield* upsertRows(model, values, options, state, false);
    return yield* Execute.insert(adapter, statement);
  });

  /** `findOrCreateBy` (writes.md §2): select by the criteria (and the
   * relation's conditions), insert-skip `{ ...criteria, ...extra }` with
   * the criteria columns as the target where the dialect names one, and a
   * second select when the insert returned nothing (a race lost). */
  export const findOrCreateBy = Effect.fn("orm.Model.findOrCreateBy")(function* (
    model: any,
    criteria: Payload,
    extra: Payload | undefined,
    state: Relation_.State,
  ) {
    const adapter = yield* Relation_.executor(state);
    const meta = Reflect_.of(model);
    if (state.lock !== undefined) Execute.assertHolds(adapter, meta.name);
    const encoded = yield* encodeValues(model, criteria);
    const arms: Query.Condition[] = Object.entries(encoded).map(([column, value]) => ({
      operand: { column },
      op: "eq",
      value,
    }));
    // Three statements, one transaction (§9); the create hooks run on the
    // create path only; the record comes back over the adapter the write
    // resolved from (§6).
    const row = yield* transactional(adapter, `findOrCreateBy on ${meta.name}`, "up to three statements", (tx) =>
      Effect.gen(function* () {
        const select = () =>
          Execute.select(tx, {
            type: "select",
            model: meta.name,
            table: meta.table,
            conditions: [...state.conditions, ...arms],
            order: [],
            limit: 1,
            includes: [],
            // the row found is held, as any locked read's; one created here
            // is this transaction's own
            ...(state.lock === undefined ? {} : { lock: state.lock }),
          });
        const found = (yield* select())[0];
        if (found !== undefined) return found;
        const draft = yield* prepareCreate(model, { ...criteria, ...extra }, state, tx);
        const onConflict = {
          ...(hasConflictTargets(tx) ? { target: Object.keys(encoded) } : {}),
          action: "nothing" as const,
        };
        const inserted = yield* Execute.insert(tx, {
          ...insertStatement(model, [draft], true, onConflict),
          returning: true as const,
        });
        const created = inserted[0];
        if (created !== undefined) {
          enqueueAfterCommit(model, tx, (base) => Failure.decoding(meta.name, () => overAdapter(model, created, base)), () => ({}));
          if (hooked(model, ["afterCreate"]))
            yield* runEach(model, "afterCreate", yield* Failure.decoding(meta.name, () => overAdapter(model, created, tx)), { tx });
          return created;
        }
        const raced = (yield* select())[0];
        if (raced === undefined)
          throw new Error(
            `findOrCreateBy on ${meta.name}: the insert was skipped by a conflicting row, and the select ` +
              `by the criteria found none; the criteria columns need a unique index over exactly them.`,
          );
        return raced;
      }),
      model,
    );
    return yield* Failure.decoding(meta.name, () => materialize(model, row, adapter, {}, new WeakMap()));
  });

  const stateOf = (record: any): RecordState => record[$state];

  /** The record's current column values by property, from the decoded
   * record (what a block's draft shows beneath an update's request). */
  const currentColumns = (record: any): Payload => {
    const meta = Reflect_.of(stateOf(record).cls);
    const out: { [prop: string]: unknown } = {};
    for (const prop of meta.columnNames.keys()) out[prop] = record[prop];
    return out;
  };

  /** The row's identity conditions for a record write: the id, and the
   * lock version when the model declares one (writes.md §8). */
  const identity = (model: any, record: any): Query.Condition[] => {
    const lock = lockVersionArm(model, record);
    return [
      { operand: { column: "id" }, op: "eq", value: record["id"] },
      ...(lock === undefined ? [] : [lock]),
    ];
  };

  /** The receiver's own update statement from a resolved change set: the
   * lock version bumped, returning the row; the members routed through a
   * changed column are what the new record drops. */
  const updateRow = (record: any, resolved: Payload, adapter: Adapter) =>
    Effect.gen(function* () {
      const state = stateOf(record);
      const cls = state.cls;
      const meta = Reflect_.of(cls);
      const encoded = yield* encodeChanges(cls, { ...resolved, ...lockVersionIncrement(cls, record) });
      const rows = yield* Execute.update(adapter, {
        type: "update",
        model: meta.name,
        table: meta.table,
        conditions: identity(cls, record),
        changes: encoded,
        returning: true as const,
      });
      const row = rows[0];
      if (row === undefined) return yield* Effect.fail(new Failure.StaleRecord({ model: meta.name, id: record["id"] }));
      return { row, dropped: Reflect_.routedMembers(cls, new Set(Object.keys(encoded))) };
    });

  /** `record.update` (writes.md §1, §3, §6): the update node walk, in a
   * transaction when the model has update hooks or the payload's slots
   * add a statement (§9), directly otherwise; the new record over the
   * caller's adapter (the after-hook's own when the write joined the
   * caller's transaction). An empty change set is a no-op returning the
   * receiver. */
  export const update = (record: any, changes: Payload) =>
    Effect.suspend(() => {
      const request = requested(changes);
      if (Object.keys(request).length === 0) return Effect.succeed(record);
      const state = stateOf(record);
      const cls = state.cls;
      const meta = Reflect_.of(cls);
      return Effect.gen(function* () {
        const walk = (tx: Adapter) => Effect.map(updateNode(record, request, tx), (node) => ({ node, tx }));
        const { node, tx } =
          hooked(cls, ["beforeUpdate", "validate", "afterUpdate", "afterCommit"]) || slotsAddStatements(cls, request, record)
            ? yield* transactional(state.adapter, `update on ${meta.name}`, hasSlots(cls, request) ? "a nested payload" : "hooks", walk, cls)
            : yield* walk(state.adapter);
        return yield* Failure.decoding(meta.name, () => materializeNode(node, tx === state.adapter ? tx : state.adapter));
      }).pipe(Effect.withSpan("orm.Record.update"));
    });

  /** `create` on a handle (writes.md §2): the child's create pipeline with
   * the handle's routing conditions as the relation's equalities, over
   * the receiver's adapter. */
  export const createThrough = Effect.fn("orm.Record.create")(function* (
    record: any,
    key: string,
    association: Association.HasMany<any> | Association.HasOne<any>,
    chain: readonly Scope.RuntimeEntry[],
    values: Payload,
  ) {
    const state = stateOf(record);
    const target = yield* Effect.promise(() => Association.resolveTarget(association));
    const conditions = handleConditions(record, key, association, target, chain, "create");
    // the injected columns ride the payload itself (after the explicit-key
    // check), so a reference member supplied beside them is checked
    // against them by `resolveReferences` like any disagreeing pair
    const injected = injectedColumns(state.cls, key, association, target, idOf(state.cls, state.row));
    yield* injectedAgreed(target, Reflect_.of(state.cls).name, key, values, injected);
    const relation = Relation_.stateOf(Relation_.create(target, { adapter: state.adapter, conditions }))!;
    const created = yield* create(target, { ...values, ...injected }, relation);
    serveParent([created], state.cls, bareParent(state.cls, state.row, state.adapter), target, injected);
    return created;
  });

  /** The bulk verbs on a plural handle (writes.md §2): the handle's
   * routing conditions (a through member's join subquery, else the key and
   * the polymorphic pair) plus the chain's scopes as the relation's conditions,
   * over the receiver's adapter; `insertAll` fills the routing from the
   * equalities like `create`. */
  export const bulkThrough = Effect.fn("orm.Record.bulk")(function* (
    record: any,
    key: string,
    association: Association.HasMany<any> | Association.HasManyThrough<any>,
    chain: readonly Scope.RuntimeEntry[],
    verb: "updateAll" | "deleteAll" | "insertAll",
    args: readonly unknown[],
  ) {
    const state = stateOf(record);
    const target = yield* Effect.promise(() => Association.resolveTarget(association));
    let conditions: Query.Condition[];
    if (association.kind === "hasManyThrough") {
      const hopClasses = yield* Effect.promise(() => Association.resolveHops(association));
      const id = record["id"];
      if (id === undefined)
        throw new Error(`"${key}".${verb} on ${Reflect_.of(state.cls).name}: the record has no "id" column value.`);
      conditions = [
        throughCondition(state.cls, key, association, hopClasses, target, id),
        ...Relation_.scopeChainConditions(target, chain),
      ];
    } else {
      conditions = handleConditions(record, key, association, target, chain, verb);
      if (verb === "insertAll") {
        const injected = injectedColumns(state.cls, key, association, target, idOf(state.cls, state.row));
        const rows = (args[0] ?? []) as readonly Payload[];
        for (const [index, row] of rows.entries())
          yield* nested(injectedAgreed(target, Reflect_.of(state.cls).name, key, row, injected), index);
      }
    }
    const relation = Relation_.create(target, { adapter: state.adapter, conditions }) as {
      readonly [V in typeof verb]: (...args: unknown[]) => Orm.EffectPromise<number, unknown, unknown>;
    };
    return yield* relation[verb](...args);
  });

  /** `record.delete` (writes.md §1): one delete by identity; zero rows is
   * `StaleRecord`. */
  export const delete_ = Effect.fn("orm.Record.delete")(function* (record: any) {
    const state = stateOf(record);
    const cls = state.cls;
    const meta = Reflect_.of(cls);
    const statement = (adapter: Adapter) =>
      Effect.gen(function* () {
        const affected = yield* Execute.delete_(adapter, {
          type: "delete",
          model: meta.name,
          table: meta.table,
          conditions: identity(cls, record),
        });
        if (affected === 0) return yield* Effect.fail(new Failure.StaleRecord({ model: meta.name, id: record["id"] }));
      });
    if (!hooked(cls, ["beforeDelete", "afterDelete", "afterCommit"])) return yield* statement(state.adapter);
    yield* transactional(state.adapter, `delete on ${meta.name}`, "hooks", (tx) =>
      Effect.gen(function* () {
        // `this` over the transaction: the receiver itself when the write
        // joined one, else the same row materialized over it.
        const self = tx === state.adapter ? record : overAdapter(cls, state.row, tx, record);
        yield* runEach(cls, "beforeDelete", self, { tx });
        yield* statement(tx);
        yield* runEach(cls, "afterDelete", self, { tx });
        // the row is gone: the record as it was, rebuilt over the base
        // adapter so its loaded branches stay readable after the commit
        enqueueAfterCommit(cls, tx, (base) => Effect.sync(() => overAdapter(cls, state.row, base, record)), () => ({}));
      }),
      cls,
    );
  });

  /** The keys a payload actually requests: a key whose value is
   * `undefined` is absent (the optional-property reading; `null` is a
   * value). What the empty-request rule (writes.md §2) and the encoder
   * both read. */
  export const requested = <P extends { readonly [prop: string]: unknown }>(payload: P): P =>
    Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined)) as P;

  /** A payload's column values in wire form, keyed by database column
   * name, through each column's full encode direction (`Column.encode`);
   * every failing column is collected into one `ValidationFailed` naming
   * the model, each issue's path starting at the payload key. A key that
   * names no column is an issue too (the nested walk hands association
   * slots elsewhere before encoding), and `null` on a non-nullable column
   * is the schema's own refusal, so validation on write stays symmetric
   * with decode on read (writes.md §8). */
  /** A write that supplies a polymorphic member's reference columns
   * (by slot or as plain columns) runs the member's target checks first
   * (the declared list, the id tags, the value-type rule: `Reflect_.
   * polymorphicTargets`, what a load awaits at resolution), so a value is
   * never encoded through a column the targets disagree with. A payload
   * naming none of them awaits nothing. */
  const checkedReferences = (model: any, payload: { readonly [prop: string]: unknown }): Effect.Effect<void> =>
    Effect.suspend(() => {
      const meta = Reflect_.of(model);
      const keys = Object.keys(payload);
      const pending: Promise<unknown>[] = [];
      for (const [key, association] of meta.associations)
        if (
          association.kind === "polymorphicBelongsTo" &&
          Reflect_.polymorphicProps(model, key, association).some((prop) => keys.includes(prop))
        )
          pending.push(Reflect_.polymorphicTargets(model, key, association));
      return pending.length === 0 ? Effect.void : Effect.promise(() => Promise.all(pending));
    });

  const encode = (
    model: any,
    payload: { readonly [prop: string]: unknown },
  ): Effect.Effect<Wire, Failure.ValidationFailed> =>
    Effect.andThen(checkedReferences(model, requested(payload)), encodeWire(model, payload));
  const encodeWire = (
    model: any,
    payload: { readonly [prop: string]: unknown },
  ): Effect.Effect<Wire, Failure.ValidationFailed> =>
    Effect.suspend(() => {
      const meta = Reflect_.of(model);
      const wire: { [column: string]: unknown } = {};
      const issues: { path: readonly (string | number)[]; message: string }[] = [];
      for (const [prop, value] of Object.entries(requested(payload))) {
        const column = meta.columns[prop];
        const name = meta.columnNames.get(prop);
        if (column === undefined || name === undefined) {
          issues.push({ path: [prop], message: `"${prop}" is not a column of ${meta.name}` });
          continue;
        }
        try {
          wire[name] =
            value === null && !Column.isNullable(column)
              ? Schema.encodeUnknownSync(column as any)(null, { reportInput: true })
              : Column.encode(column, value);
        } catch (error) {
          if (!Schema.isSchemaError(error)) throw error;
          issues.push(...Failure.issuesOf(error, [prop]));
        }
      }
      return issues.length === 0
        ? Effect.succeed(wire)
        : Effect.fail(new Failure.ValidationFailed({ model: meta.name, issues }));
    });

  /** `create`'s payload in wire form (writes.md §8). */
  export const encodeValues = encode;
  /** `update`'s change set in wire form (writes.md §8). */
  export const encodeChanges = encode;

  /** The model's `Column.lockVersion` column as `[property, column]`, or
   * undefined when it declares none. */
  const lockVersionColumn = (model: any): readonly [string, string] | undefined => {
    const meta = Reflect_.of(model);
    for (const [prop, column] of Object.entries(meta.columns))
      if (Column.info(column).lockVersion === true) return [prop, meta.columnNames.get(prop)!];
    return undefined;
  };

  /** The optimistic-lock condition for a record write (writes.md §8):
   * `lock_version = <the record's current value>`, or undefined when the
   * model declares no lock version. */
  export const lockVersionArm = (model: any, record: any): Query.Condition | undefined => {
    const found = lockVersionColumn(model);
    if (found === undefined) return undefined;
    const [prop, column] = found;
    return { operand: { column }, op: "eq", value: record[prop] as number };
  };

  /** The change `update` adds to bump the lock version, keyed by property
   * name (it joins the change set before encoding); empty when the model
   * declares none. */
  export const lockVersionIncrement = (model: any, record: any): { readonly [prop: string]: number } => {
    const found = lockVersionColumn(model);
    if (found === undefined) return {};
    const [prop] = found;
    return { [prop]: (record[prop] as number) + 1 };
  };
}

export default Write;
