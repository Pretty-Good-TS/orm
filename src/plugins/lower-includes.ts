import { Effect } from "effect";
import Adapter from "../query/Adapter.js";
import Distinct from "../query/Distinct.js";
import Failure from "../query/Failure.js";
import Polymorphic from "../query/Polymorphic.js";
import Query from "../query/Query.js";

// The reference include plan as statement middleware (`Adapter.Plugin`):
// the per-node batched walk every SQL adapter would otherwise write for
// itself (include-execution.md "The reference plan as a plugin"). A select
// carrying an include tree arrives; the root runs with the tree stripped,
// then one child statement per record node (`fk IN (parent ids)`, or
// `id IN (distinct fks)` for belongsTo), one per polymorphic target, and
// one projection statement per level holding every aggregate node at that
// level (rung 1). Child statements go through `context.run`, so they
// re-enter the full stack: the next level lowers there, gates run again,
// outer plugins observe every round trip, and the other lowering plugins
// cure what the child statements carry. Rows handed back through the
// stack belong to the plugin that holds them (driver rows are fresh
// objects), so associations attach in place, the lower-projection
// precedent. The lowering path is written on the Effect lane: `yield*`
// on the dual value propagates an inner statement's failure typed, and
// the one failure this plugin can name, a stored polymorphic ref the
// program cannot read (`DecodeFailed`, effect.md), is raised typed rather
// than rejected for the adapter's classifier to misread as a database
// error. The in-memory FakeAdapter keeps its own walk and never mounts
// this plugin: it is the oracle the plan is checked against.

const NAME = "lower-includes";

type Row = { [key: string]: unknown };
type RecordNode = Extract<Query.IncludeNode, { kind: "hasMany" | "hasOne" | "belongsTo" }>;
type PolymorphicNode = Extract<Query.IncludeNode, { kind: "polymorphicBelongsTo" }>;
type AggregateNode = Extract<Query.IncludeNode, { kind: "aggregate" }>;

const present = (value: unknown): boolean => value !== null && value !== undefined;

const distinct = Distinct.values;

const select = (run: Adapter.Execute, query: Query.Select) => run({ kind: "select", query });

/** The child statement of a record node: the node's own conditions plus
 * the batching condition, its children as the next level's tree, and its
 * annotations at root level (where the adapter, or lower-projection,
 * handles them as a root list). `scope` is dropped: the IR documents that
 * the equivalent row filter is always in `conditions` (for a node with
 * `first`, in `first.filter`). A node with `first`
 * (a hasOne whose target is an ordered relation) asks for the first row
 * per value of its foreign key column, so one statement answers every
 * parent. */
const childStatement = (node: RecordNode, batch: Query.Condition): Query.Select => ({
  type: "select",
  model: node.model,
  table: node.table,
  conditions: [...node.conditions, batch],
  // an ordered hasMany: one ordered list for all parents, grouped below in
  // the order the rows arrive, so each parent's array is in order. (On a
  // first-row hasOne the node's order goes into `first` instead.)
  order: node.first === undefined ? (node.order ?? []) : [],
  includes: node.children,
  ...(node.annotations !== undefined ? { annotations: node.annotations } : {}),
  // a first-row hasOne: the node's order is the order within each parent
  ...(node.first !== undefined
    ? {
        first: {
          per: node.foreignKey,
          order: node.order ?? [],
          ...(node.first.filter === undefined ? {} : { filter: node.first.filter }),
        },
      }
    : {}),
});

const attachBelongsTo = (run: Adapter.Execute, rows: Row[], node: RecordNode) =>
  Effect.gen(function* () {
    const keys = distinct(rows.map((row) => row[node.foreignKey]));
    const children =
      keys.length === 0
        ? []
        : yield* select(
            run,
            childStatement(node, { operand: { column: "id" }, op: "in", value: keys }),
          );
    // One child object per id, shared by every parent that references it.
    const byId = new Map<unknown, Adapter.Row>(
      children.map((child) => [child["id"], child] as const),
    );
    for (const row of rows) row[node.key] = byId.get(row[node.foreignKey]) ?? null;
  });

const attachHas = (run: Adapter.Execute, rows: Row[], node: RecordNode) =>
  Effect.gen(function* () {
    // With `via` (a single-column polymorphic member on the target) the join
    // values are whole refs computed from the owner's type and id, in wire
    // form (canonical json text for the json layout); plain ids otherwise.
    // Grouping keys go through Polymorphic.key so json refs collide by
    // value, matching jsonb equality. Each parent's value and key are
    // computed once. A child whose stored ref cannot be read never matches
    // (the batched predicate is false for it in SQL, and the oracle skips
    // it the same way); the row that holds it surfaces it on its own reads.
    const via = node.via;
    const parents = rows.map((row) => {
      const id = row["id"];
      if (!present(id)) return { row, value: undefined, key: undefined };
      const value = via ? Polymorphic.refValue(via.ref, via.type, id) : id;
      return { row, value, key: via ? Polymorphic.key(via.ref, value) : id };
    });
    const values = distinct(parents.map((parent) => parent.value));
    const children =
      values.length === 0
        ? []
        : yield* select(
            run,
            childStatement(node, { operand: { column: node.foreignKey }, op: "in", value: values }),
          );
    const childKey = (child: Adapter.Row): unknown =>
      via ? Polymorphic.tryKey(via.ref, child[node.foreignKey]) : child[node.foreignKey];
    const grouped = new Map<unknown, Adapter.Row[]>();
    for (const child of children) {
      const key = childKey(child);
      if (key === undefined) continue;
      const group = grouped.get(key);
      if (group) group.push(child);
      else grouped.set(key, [child]);
    }
    for (const { row, key } of parents) {
      const mine = (key === undefined ? undefined : grouped.get(key)) ?? [];
      row[node.key] = node.kind === "hasMany" ? mine : (mine[0] ?? null);
    }
  });

const attachPolymorphic = (
  run: Adapter.Execute,
  rows: Row[],
  model: string,
  node: PolymorphicNode,
) =>
  Effect.gen(function* () {
    // One id lookup per declared target, over the rows whose ref names it,
    // with that target's own conditions, children and annotations when the
    // query gave it any (a row its conditions reject stays null).
    // A row with no ref, or a type no target claims, stays null (the record
    // layer fails the unclaimed type as a decode failure); a ref that
    // cannot be read, or whose id cannot be read as the target's id kind,
    // is a decode failure on these rows' model here.
    const parsed = yield* Failure.decoding(model, () =>
      rows.map((row) => ({ row, ref: Polymorphic.read(node.ref, row) })),
    );
    for (const { row } of parsed) row[node.key] = null;
    for (const target of node.targets) {
      // The id as the target's id column holds it (by layout and kind),
      // restored once per row.
      const mine = yield* Failure.decoding(model, () =>
        parsed
          .filter(({ ref }) => ref?.type === target.type)
          .map(({ row, ref }) => ({ row, id: Polymorphic.targetId(node.ref, ref!, target.idKind) })),
      );
      const keys = distinct(mine.map(({ id }) => id));
      if (keys.length === 0) continue;
      const children = yield* select(run, {
        type: "select",
        model: target.model,
        table: target.table,
        conditions: [
          ...(target.conditions ?? []),
          { operand: { column: "id" }, op: "in", value: keys },
        ],
        order: [],
        includes: target.children ?? [],
        ...(target.annotations !== undefined ? { annotations: target.annotations } : {}),
      });
      // Keyed by string on purpose: the restored id and the fetched id may
      // differ in representation.
      const byId = new Map<string, Adapter.Row>(
        children.map((child) => [String(child["id"]), child] as const),
      );
      for (const { row, id } of mine) row[node.key] = byId.get(String(id)) ?? null;
    }
  });

/** Every aggregate node of one level in one projection statement (rung 1):
 * the id first, then one scalar entry per node, over exactly the level's
 * ids. Every node at a level names the same `parentTable` by construction
 * (checked before any round trip, `assertTree`), and the enclosing
 * statement's `model` is the statement's model. Values come back under
 * positional aliases: `$p:0` is the id and `$p:<i + 1>` is node i's value.
 * A parent without an id gets undefined, as the batched plan always has. */
const attachAggregates = (
  run: Adapter.Execute,
  rows: Row[],
  model: string,
  nodes: readonly AggregateNode[],
) =>
  Effect.gen(function* () {
    const ids = distinct(rows.map((row) => row["id"]));
    const values = new Map<unknown, Adapter.Row>();
    if (ids.length > 0) {
      const fetched = yield* select(run, {
        type: "select",
        model,
        table: nodes[0]!.parentTable,
        conditions: [{ operand: { column: "id" }, op: "in", value: ids }],
        order: [],
        includes: [],
        projection: {
          entries: [
            { key: "id", value: { column: "id" } },
            ...nodes.map((node) => ({ key: node.alias, value: { scalar: node.scalar } })),
          ],
        },
      });
      for (const row of fetched) values.set(row["$p:0"], row);
    }
    for (const row of rows) {
      const fetched = values.get(row["id"]);
      nodes.forEach((node, index) => {
        row[node.alias] = fetched?.[`$p:${index + 1}`];
      });
    }
  });

/** The include walks switch over every node kind, so a kind added to the IR
 * is a compile error here until it has a plan. A tree off the wire can
 * still carry a kind this version does not know: that is refused by name,
 * never run as another kind. */
const unknownNode = (node: never): never => {
  const { key, kind } = node as { readonly key: string; readonly kind: string };
  throw new Adapter.Refusal(
    `${NAME}: the include node "${key}" has the kind "${kind}", which this plugin does not know how to load.`,
  );
};

/** One level: the rows an adapter returned for a statement, with every
 * node of the tree attached. Record and polymorphic nodes run one by one
 * in node order, so adapter call logs stay deterministic (sibling nodes
 * are independent and could run concurrently later); the level's
 * aggregate nodes are collected on the way and run as one statement after
 * them. An empty level runs no side statement. */
const attachLevel = (
  run: Adapter.Execute,
  rows: Row[],
  model: string,
  nodes: readonly Query.IncludeNode[],
) =>
  Effect.gen(function* () {
    if (rows.length === 0) return rows;
    const aggregates: AggregateNode[] = [];
    for (const node of nodes) {
      switch (node.kind) {
        case "aggregate":
          aggregates.push(node);
          break;
        case "polymorphicBelongsTo":
          yield* attachPolymorphic(run, rows, model, node);
          break;
        case "belongsTo":
          yield* attachBelongsTo(run, rows, node);
          break;
        case "hasMany":
        case "hasOne":
          yield* attachHas(run, rows, node);
          break;
        default:
          unknownNode(node);
      }
    }
    if (aggregates.length > 0) yield* attachAggregates(run, rows, model, aggregates);
    return rows;
  });

/** The checks that need no rows, made over the whole tree before any round
 * trip. Every node kind is one this plugin loads (`unknownNode`), and the
 * aggregate nodes of one level share a parent table: core builds them over
 * the enclosing table, and a tree that does not (hand-built, or rehydrated
 * off the wire) is refused by name rather than run against the first
 * node's table. */
const assertTree = (nodes: readonly Query.IncludeNode[]): void => {
  const first = nodes.find((node) => node.kind === "aggregate");
  for (const node of nodes)
    switch (node.kind) {
      case "aggregate":
        if (node.parentTable !== first!.parentTable)
          throw new Adapter.Refusal(
            `${NAME}: the aggregate nodes of one level must share a parentTable; ` +
              `"${node.key}" names "${node.parentTable}" beside "${first!.parentTable}".`,
          );
        break;
      case "hasMany":
      case "hasOne":
      case "belongsTo":
      case "polymorphicBelongsTo":
        for (const branch of Query.IncludeNode.branches(node)) assertTree(branch.children);
        break;
      default:
        unknownNode(node);
    }
};

const lower = (query: Query.Select, next: Adapter.Next, run: Adapter.Execute) =>
  Effect.gen(function* () {
    assertTree(query.includes);
    const rows = (yield* next({ kind: "select", query: { ...query, includes: [] } })) as Row[];
    return yield* attachLevel(run, rows, query.model, query.includes);
  });

/** The pass-through decision is synchronous, so an untouched statement
 * hands the dual value straight back (the hop stays on the calling
 * fiber); only a select carrying a tree lowers. A statement with
 * `projection` has `includes: []` by the IR's contract and passes through
 * by the same test. */
const execute = (
  request: Adapter.Request,
  next: Adapter.Next,
  context: Adapter.Context,
): Adapter.Outcome<unknown> =>
  request.kind === "select" && request.query.includes.length > 0
    ? lower(request.query, next, context.run)
    : next(request);

/** Mount on an adapter that cannot nest an include tree itself:
 * `plugins: [lowerIncludes()]`. The kysely adapter carries it in its
 * default set. Mount order against `lower-scalar-aggregates` is part of
 * the contract: this plugin goes outside it (`[lowerIncludes(),
 * lowerScalarAggregates()]`), so an aggregate node has become a projection
 * statement by the time that plugin sees it; the other way round, its
 * include-node refusal fires first. */
export const lowerIncludes = (): Adapter.Plugin => ({
  name: NAME,
  capabilities: { polymorphicTargetIncludes: true, orderedIncludes: true },
  execute: Adapter.middleware((request, next, context) => execute(request, next, context)),
});
