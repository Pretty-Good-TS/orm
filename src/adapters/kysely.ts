import { expressionBuilder, sql } from "kysely";
import type {
  DeleteQueryBuilder,
  DeleteResult,
  Expression,
  ExpressionBuilder,
  Generated,
  InsertQueryBuilder,
  InsertResult,
  Kysely,
  RawBuilder,
  Selectable,
  SelectQueryBuilder,
  Sql,
  SqlBool,
  UpdateQueryBuilder,
  UpdateResult,
} from "kysely";
import {
  stateOf,
  type DeclaredColumns,
  type InstOf,
  type TableOf,
} from "../model/Relation.js";
import Derivation from "../model/Derivation.js";
import type Column from "../model/Column.js";
import ArrayText from "../query/ArrayText.js";
import CustomCondition from "../query/CustomCondition.js";
import Json from "../query/Json.js";
import type { ColumnsMatch, WireOf } from "../model/Naming.js";
import Reflect_ from "../model/Reflect.js";
import { SqlError } from "effect/sql";
import Adapter from "../query/Adapter.js";
import Collation from "../query/Collation.js";
import type Matcher from "../query/Matcher.js";
import { classifySqlError } from "./kysely-errors.js";
import { ELEMENTS, postgresArrays } from "./kysely-arrays.js";
import { postgresTime } from "./kysely-time.js";
import { polymorphicId } from "./kysely-polymorphic.js";
import { lowerIncludes } from "../plugins/lower-includes.js";
import Query from "../query/Query.js";
import Wire from "../query/Wire.js";

export { postgresArrays, postgresTime };

/** One value crossing into the driver, in WIRE form already: the builders
 * encode through the column at the door (Column.encode), so a temporal
 * value is canonical ISO text and a json value is canonical JSON text,
 * both of which Postgres parses for the compared column's type. Nothing
 * is recognized by shape here. A value that is not JSON (hand-built IR
 * carrying an instance where the IR is plain JSON) is a contract
 * violation and is refused by name rather than JSON.stringified into
 * something the database would mismatch silently or reject with a less
 * useful error. An array is an array column's value (a json one is text
 * already) and binds as Postgres array text, whose type the database infers
 * from the other side: a driver knows how to bind a JS array only for the
 * array types it knows, which leaves out every enum. An array holding
 * arrays or objects is no `Column.Array` value (a column declared with a
 * plain schema can hold one) and stays the driver's to bind. */
const bindValue = (dialect: Dialect, value: unknown): unknown => {
  Wire.assert(value, "KyselyAdapter");
  if (!Array.isArray(value)) return value;
  if (dialect !== "postgres")
    throw new Adapter.Refusal(
      `KyselyAdapter (${dialect}): an array value cannot be bound: ${dialect} has no array ` +
        `columns. Declare the column as Column.Json with an array schema.`,
    );
  return value.some((element) => typeof element === "object" && element !== null)
    ? value
    : ArrayText.format(value);
};

/** IR ops with a direct kysely binary operator — the shared spine of the
 * value and outer-ref arms of `compile`. `in` and `isNull` stay
 * special-cased there (empty-list guard, IS NULL); the satisfies keeps the
 * map exhaustive, so a new Query.Op fails here instead of at a runtime
 * default. */
/** The row-number column a `Select.first` statement numbers its rows
 * under; never returned. */
const FIRST_COLUMN = "$first";

/** The derived table of group keys a lateral `Select.first` is driven by,
 * and its one column. */
const GROUP_SOURCE = "$groups";
const GROUP_KEY = "$key";
/** The most groups a lateral `Select.first` is driven by; more use the
 * window form. */
const LATERAL_MAX_GROUPS = 1000;

/** The groups a `Select.first` statement asks for, when it names them: a
 * top-level `per IN (values)` condition over plain non-null values. The
 * distinct values, and the statement's other conditions. */
const groupValues = (
  conditions: readonly Query.Condition[],
  per: string,
): { readonly values: readonly unknown[]; readonly rest: readonly Query.Condition[] } | undefined => {
  const index = conditions.findIndex(
    (c) =>
      "operand" in c &&
      "column" in c.operand &&
      c.operand.column === per &&
      c.op === "in" &&
      "value" in c &&
      Array.isArray(c.value) &&
      c.value.length > 0 &&
      c.value.every((value) => value !== null && typeof value !== "object"),
  );
  if (index === -1) return undefined;
  const values = [...new Set((conditions[index] as { readonly value: readonly unknown[] }).value)];
  return { values, rest: conditions.filter((_c, i) => i !== index) };
};

/** What an adapter knows of its database's collation: the comparison in
 * use, and the one read of the database's own (absent until asked). */
type CollationState = { text: Collation; read: Promise<void> | undefined; error?: unknown };

const OPERATORS = {
  eq: "=",
  neq: "!=",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
  like: "like",
} as const satisfies Record<Exclude<Query.Op, "in" | "isNull">, string>;

// Composed filters (`filter`) run inside queries the app writes, where other
// tables may be joined in — qualify every column with the model's table so
// shared column names (`id`, `created_at`) never turn ambiguous. Native
// predicates pass through untouched: their columns live inside a function
// (DB space, the unchecked seam) — the callback qualifies its own columns
// when it composes into joins.
const qualify = (table: string, condition: Query.Condition): Query.Condition =>
  "or" in condition
    ? { or: condition.or.map((c) => qualify(table, c)) }
    : "and" in condition
    ? { and: condition.and.map((c) => qualify(table, c)) }
    : "not" in condition
    ? { not: qualify(table, condition.not) }
    : "exists" in condition
    ? condition // inner columns live in the SUBQUERY's scope
    : "native" in condition
    ? condition
    : "custom" in condition
    ? qualifyCustom(table, condition)
    : "scope" in condition
    ? condition // wire-only by-name arm; no own column (compile refuses it)
    : Query.Condition.operands(condition).length > 0
    ? // A scalar leaf's own conditions live in the subquery's scope and the
      // outer-ref arm compiles qualified; mapColumn touches column leaves only.
      Query.Condition.withOperands(
        condition,
        Query.Condition.operands(condition).map((operand) =>
          Query.Operand.mapColumn(operand, (name) => `${table}.${name}`),
        ),
      )
    : condition;

// A custom condition's args are opaque to qualification except the ones
// its definition declares as column names (`columns`): those are
// qualified with the table or alias like a bare column leaf.
const qualifyCustom = (
  table: string,
  condition: Extract<Query.Condition, { readonly custom: string }>
): Query.Condition => {
  const columns = CustomCondition.of(condition)?.columns;
  if (columns === undefined || columns.length === 0) return condition;
  const args = { ...(condition.args as { readonly [key: string]: unknown }) };
  for (const key of columns)
    if (typeof args[key] === "string") args[key] = `${table}.${args[key]}`;
  return { ...condition, args };
};

// SELECT DISTINCT orders by what it selects. An entry over a selected
// expression names the expression's alias, because compiled a second time
// its parameters take placeholders of their own, and Postgres then reads it
// as another expression. A plain column has no parameters and stays.
const orderBySelected = (
  projection: NonNullable<Query.Select["projection"]>,
  order: readonly Query.OrderEntry[],
): readonly Query.OrderEntry[] =>
  order.map((entry) => {
    if ("column" in entry.operand) return entry;
    const index = projection.entries.findIndex(({ value }) => Query.Operand.same(value, entry.operand));
    return index === -1 ? entry : { ...entry, operand: { column: `$p:${index}` } };
  });

/** An order's direction or NULL placement as SQL text. It is checked here,
 * where it leaves the types' reach: a statement can hold any word after a
 * cast or a trip through JSON. */
const orderWord = (word: string): RawBuilder<unknown> => {
  if (word !== "asc" && word !== "desc" && word !== "first" && word !== "last")
    throw new Adapter.Refusal(
      `KyselyAdapter: ${JSON.stringify(word)} is no order direction ("asc", "desc") ` +
        `or NULL placement ("first", "last").`,
    );
  return sql.raw(word);
};

// An aliased composition (`filterAs`) binds the model's table under another
// name, so outer references INSIDE exists subqueries that point at the
// model's table must follow it to the alias. Only those: references to
// intermediate tables (a through hop's join table) keep their own names,
// and uncorrelated subqueries contain no reference to the model's table by
// construction (the builder emits `exists` whenever one exists).
const aliasOuterRefs = (
  from: string,
  to: string,
  condition: Query.Condition
): Query.Condition =>
  "or" in condition
    ? { or: condition.or.map((c) => aliasOuterRefs(from, to, c)) }
    : "and" in condition
    ? { and: condition.and.map((c) => aliasOuterRefs(from, to, c)) }
    : "not" in condition
    ? { not: aliasOuterRefs(from, to, condition.not) }
    : "exists" in condition
    ? {
        exists: {
          ...condition.exists,
          conditions: condition.exists.conditions.map((c) =>
            aliasOuterRefs(from, to, c)
          ),
        },
      }
    : Query.Condition.operands(condition).length > 0
    ? // Outer refs INSIDE a scalar leaf's chain follow the alias, and the
      // arm's own outerTable does too, as do an array element's comparisons
      // with the row's columns.
      Query.Condition.mapScalars(
        "outerColumn" in condition && condition.outerTable === from
          ? { ...condition, outerTable: to }
          : "outer" in condition && condition.outer.table === from
          ? { ...condition, outer: { ...condition.outer, table: to } }
          : "element" in condition
          ? {
              element: {
                ...condition.element,
                conditions: condition.element.conditions.map(
                  (c) => aliasOuterRefs(from, to, c) as Query.ElementCondition
                ),
              },
            }
          : condition,
        (scalar) => ({
          ...scalar,
          conditions: scalar.conditions.map((c) => aliasOuterRefs(from, to, c)),
        }),
      )
    : "outer" in condition && condition.outer.table === from
    ? { ...condition, outer: { ...condition.outer, table: to } }
    : condition;

/** Table names an adapter's `DB` schema declares. */
type Tables<DB> = keyof DB & string;

/**
 * The native query surface for one table — what `Model.query` (and
 * `adapter.query(...)`) hands out. Kysely has no statement-neutral builder
 * (the statement kind picks the entry point), so the anchor forks by verb;
 * each access mints a fresh single-use builder, exactly `db.selectFrom(t)` /
 * `insertInto` / `updateTable` / `deleteFrom`.
 *
 * `ScopedTableQuery` is the RELATION-anchored form (`User.admins().query`):
 * the same builders with the relation's WHERE pre-applied — minus `insert`,
 * which a row filter cannot scope.
 */
// Each builder asks for its table, not the object that holds them: a model's
// `query` is typed while model classes are still being resolved, when the
// table names of a schema derived from the models cannot be known yet.
export type ScopedTableQuery<DB, T extends string> = {
  readonly select: T extends Tables<DB> ? SelectQueryBuilder<DB, T, {}> : Adapter.MissingTable<T>;
  readonly update: T extends Tables<DB> ? UpdateQueryBuilder<DB, T, T, UpdateResult> : Adapter.MissingTable<T>;
  readonly delete: T extends Tables<DB> ? DeleteQueryBuilder<DB, T, DeleteResult> : Adapter.MissingTable<T>;
};
export type TableQuery<DB, T extends string> = ScopedTableQuery<DB, T> & {
  readonly insert: T extends Tables<DB> ? InsertQueryBuilder<DB, T, InsertResult> : Adapter.MissingTable<T>;
};

/** The expression builder a `Condition.native` predicate receives: kysely's
 * own over the one table. An interface over it, not the type itself, so
 * that the table is looked up in the schema when the predicate uses the
 * builder and not when the predicate is declared: a scope declares one
 * while its model's class is still being resolved, and a schema derived
 * from the models has no table names until every class is. */
export interface NativeBuilder<DB, T> extends ExpressionBuilder<DB, T & keyof DB> {}

/** This adapter's native types for one table (`Adapter.QueryTypes`).
 * `filterAs` is a generic FUNCTION type, which is how the alias type
 * parameter survives projection. `row` is the table's read projection,
 * published for the core-side column seam check. */
export interface QueryTypes<DB> extends Adapter.QueryTypes {
  readonly tables: Tables<DB>;
  readonly model: TableQuery<DB, this["table"]>;
  readonly relation: ScopedTableQuery<DB, this["table"]>;
  readonly row: this["table"] extends Tables<DB> ? Selectable<DB[this["table"]]> : Adapter.MissingTable<this["table"]>;
  readonly filter: this["table"] extends Tables<DB>
    ? TableFilter<DB, this["table"]>
    : Adapter.MissingTable<this["table"]>;
  readonly filterAs: this["table"] extends Tables<DB>
    ? <A extends string>(alias: A) => AliasedFilter<DB, this["table"], A>
    : Adapter.MissingTable<this["table"]>;
  readonly native: (eb: NativeBuilder<DB, this["table"]>, sql: Sql) => Expression<SqlBool>;
}

/** The predicate a composed filter compiles to: plugs into `.where(...)` /
 * `join.on(...)` / `.having(...)` of any query with the table in scope
 * (joins add tables; an `ExpressionBuilder` over more tables is assignable
 * to a parameter typed with fewer). */
export type TableFilter<DB, T extends keyof DB> = (
  eb: ExpressionBuilder<DB, T>
) => Expression<SqlBool>;

/** The alias-qualified form: the query binds the table under `A`
 * (`selectFrom("users as u")`, self-joins, CTEs), so the expression's scope
 * key is the alias, bound to the table's read row. Known boundary: a
 * same-table alias whose projection is NARROWER than the model row (a CTE
 * selecting a subset) is accepted by TS (method bivariance on the builder
 * callback); a filter condition touching an unselected column then fails at
 * SQL time, loudly. A second boundary of the same kind: a NATIVE predicate
 * in the relation cannot be re-qualified (its columns live inside a
 * function) — under an alias, its unqualified columns still resolve, but
 * table-qualified ones fail at SQL time, loudly. */
export type AliasedFilter<DB, T extends keyof DB, A extends string> = (
  eb: ExpressionBuilder<DB & Record<A, Selectable<DB[T & keyof DB]>>, A>
) => Expression<SqlBool>;

/** The forwarded-predicate callback `Condition.native(table, ...)` takes with
 * this adapter registered: kysely's expression builder over the one table,
 * plus the `sql` template tag — the adapter's raw-SQL surface
 * (`` sql<SqlBool>`search_vector @@ plainto_tsquery(${needle})` ``,
 * interpolations become bound parameters). Raw SQL is deliberately NOT a
 * core IR kind; it enters through the adapter that can host it, so it
 * exists exactly where a SQL database does. The callback runs in DB space
 * (stored column names: `Column.name`, else snake_case) on the UNCHECKED
 * side of the model ↔ schema seam,
 * like `.query` anchors. Inside composed filters the enclosing query may
 * bind more tables: unqualified columns resolve against the innermost
 * scope — qualify explicitly when composing into joins. */
export type NativePredicate<DB, T extends keyof DB> = (
  eb: ExpressionBuilder<DB, T>,
  sql: Sql
) => Expression<SqlBool>;

/** A value expression in this adapter's form, the derivation twin of
 * `NativePredicate`: a function of the expression builder and the `sql`
 * tag, so a binding can compose its child the same way. */
export type NativeExpression<DB, T extends keyof DB> = (
  eb: ExpressionBuilder<DB, T>,
  sql: Sql
) => Expression<any>;

// The model ↔ schema seam (Naming.ColumnsMatch), verified at the composition
// site: every model column must exist in the DB table (under its stored
// name: `Column.name`, else snake_case) with a
// compatible type. Comparison is against kysely's `Selectable` projection,
// so codegen wrappers (`Generated<number>`, `ColumnType<Date, ...>`) compare
// by their read type.

/** `filter`'s argument gate: the relation's table must exist in this
 * adapter's `DB`, and the model's columns must line up with the table's
 * (vacuously true for an untyped adapter). A non-relation value has no table
 * (`never`) and is named as such. */
type FilterArg<DB, R> = [TableOf<R>] extends [never]
  ? { "filter takes a relation (e.g. User.admins()), got": R }
  : string extends TableOf<R>
  ? unknown
  : TableOf<R> extends Tables<DB>
  ? ColumnsMatch<DeclaredColumns<InstOf<R>>, Selectable<DB[TableOf<R> & keyof DB]>>
  : {
      "the relation's table is not in this adapter's DB schema": TableOf<R>;
    };

// The first real adapter: translates the IR onto a `Kysely<DB>` instance.
// Includes are batched loads — one query per include level, `where fk in
// (...)` — mirroring ActiveRecord's preload; rows come back nested under the
// IncludeNode's key. No `matcher` extension is shipped: Postgres matches the
// matcher's built-in defaults.
//
// `DB` is the app's kysely schema. Register the instantiated type once
// (`declare module "@pretty-good/orm" { interface Registry { adapter:
// KyselyAdapter<Database> } }`) and `Orm.adapter().db` / `.filter(...)` are
// fully typed everywhere without threading generics.
/** The database dialects the kysely adapter drives. Declared at
 * construction, not sniffed from the kysely instance (declared over
 * inferred): the dialect decides the adapter's dialect-dependent
 * capabilities. Postgres orders durations (its `interval` type); MySQL and
 * SQLite store them as text and cannot. */
export type Dialect = Adapter.Dialect;

/** The capabilities a dialect implies, plus the one the developer can
 * declare. The SQL features every dialect supports are flat `true`;
 * `orderableDurations` follows the dialect; `jsonEquality` is true where
 * the database compares json by value (Postgres, MySQL) and otherwise only
 * under the `canonicalJson` declaration (json.md "Equality by dialect");
 * `compositeComparisons` is native on all three (SQLite's row values take
 * IN only against a subquery, so the IN arm is spelled with VALUES there).
 * A registration that names no dialect (the `Dialect` union) is unknown,
 * so both dialect-dependent flags read false there. */
export type DialectCapabilities<
  D extends Dialect,
  Declared extends KyselyAdapter.Declarations = {},
> = {
  readonly correlatedSubqueries: true;
  readonly nativeConditions: true;
  readonly scalarSubqueries: true;
  readonly orderableDurations: [D] extends ["postgres"] ? true : false;
  readonly compositeComparisons: true;
  /** Ordered scalar subqueries and window functions, on all three. */
  readonly firstRowSubqueries: true;
  readonly firstRowPerGroup: true;
  /** Postgres and SQLite name the conflict target (`ON CONFLICT (cols)`);
   * MySQL resolves against any unique key (writes.md §2, §10). */
  readonly conflictTargets: [D] extends ["postgres" | "sqlite"] ? true : false;
  /** `array_agg`, for `pluck` per record and per group. */
  readonly arrayAggregates: [D] extends ["postgres"] ? true : false;
  /** `FOR UPDATE` and its kin on Postgres and MySQL. SQLite gets the read
   * without a clause: it has no row locks and lets one transaction write
   * at a time (row-locking.md, "SQLite"). */
  readonly rowLocks: true;
  readonly jsonEquality: [D] extends ["postgres" | "mysql"]
    ? true
    : [Declared] extends [{ readonly canonicalJson: true }]
      ? true
      : false;
};

const dialectCapabilities = <D extends Dialect, Declared extends KyselyAdapter.Declarations>(
  dialect: D,
  declared: Declared,
): DialectCapabilities<D, Declared> =>
  ({
    correlatedSubqueries: true,
    nativeConditions: true,
    scalarSubqueries: true,
    orderableDurations: dialect === "postgres",
    compositeComparisons: true,
    firstRowSubqueries: true,
    firstRowPerGroup: true,
    conflictTargets: dialect !== "mysql",
    arrayAggregates: dialect === "postgres",
    rowLocks: true,
    jsonEquality: dialect !== "sqlite" || declared.canonicalJson === true,
  }) as DialectCapabilities<D, Declared>;

/** Core's derivations, bound for this adapter and mounted as its default
 * plugin set: the same path a third-party package takes, so the extension
 * point is exercised by its own author (derived-values.md). `among` is the
 * position of a value in a literal list, 0-based, NULL on a miss:
 * Postgres has `array_position` (1-based, hence the `- 1`), with the array
 * cast to the list's element type (bound parameters are untyped and would
 * otherwise resolve to text[]); the other dialects take the portable CASE,
 * which is NULL on a miss by itself. */
const coreDerivations = (
  dialect: Dialect
): Adapter.Plugin<NativePredicate<any, any>, NativeExpression<any, any>> => ({
  name: "orm.derivations",
  derivations: [
    Adapter.Derivations.binder<NativeExpression<any, any>>().define(
      Derivation.among,
      ({ list }) =>
        (of) =>
        (eb, sqlTag) =>
          dialect === "postgres"
            ? sqlTag`(array_position(array[${sqlTag.join(list)}]::${sqlTag.raw(
                typeof list[0] === "boolean"
                  ? "boolean[]"
                  : typeof list[0] === "number"
                    ? "integer[]"
                    : "text[]"
              )}, ${of(eb, sqlTag)}) - 1)`
            : sqlTag`(case ${of(eb, sqlTag)} ${sqlTag.join(
                list.map((value, index) => sqlTag`when ${value} then ${index}`),
                sqlTag` `
              )} end)`
    ),
    // Every dialect: a reference in one column is a core column layout.
    polymorphicId(dialect),
  ],
});

/** The adapter's kind-to-type table for Postgres: what a derivation's
 * declared output kind casts to. Closed; a kind absent here has no SQL
 * read (json: a subtree, which `at` refuses this slice). */
const postgresTypes: { readonly [kind in Column.Kind]?: string } = {
  int16: "smallint",
  int32: "integer",
  int64: "bigint",
  float32: "real",
  float64: "double precision",
  numeric: "numeric",
  text: "text",
  boolean: "boolean",
  instant: "timestamptz",
  plainDateTime: "timestamp",
  plainDate: "date",
  plainTime: "time",
  duration: "interval",
};

/** The spelling of an aggregate's declared kind per dialect, for the cast
 * `aggregateExpression` emits: Postgres from its full type table; the
 * other dialects name only the two kinds an aggregate can declare beyond
 * its operand's own (int64 for count and integer sums, float64 for float
 * sums and every avg). The MySQL and SQLite names are untested here. */
const castTypes: { readonly [dialect in Dialect]: { readonly [kind in Column.Kind]?: string } } = {
  postgres: postgresTypes,
  mysql: { int64: "signed", float64: "double" },
  sqlite: { int64: "integer", float64: "real" },
};

/** Core's json derivations, bound for Postgres and mounted as a default
 * plugin beside `orm.derivations` (json.md grain 2). `at` is `#>>` with
 * the path bound as a text array, then the cast the kind names; the
 * other dialects carry no bindings yet, so they refuse by name at
 * statement entry (derived-values.md "Refusal"). */
const coreJson = (
  dialect: Dialect,
): Adapter.Plugin<NativePredicate<any, any>, NativeExpression<any, any>> => ({
  name: "orm.json",
  derivations:
    dialect !== "postgres"
      ? []
      : [
          Adapter.Derivations.binder<NativeExpression<any, any>>().define(
            Json.at,
            ({ path }, kind) =>
              (of) =>
              (eb, sqlTag) => {
                const type = postgresTypes[kind];
                if (type === undefined)
                  throw new Adapter.Refusal(
                    `KyselyAdapter: orm.json.at cannot read a ${kind} value; name a scalar field.`,
                  );
                return sqlTag`(${of(eb, sqlTag)} #>> array[${sqlTag.join(
                  path.map((step) => String(step)),
                )}]::text[])::${sqlTag.raw(type)}`;
              },
          ),
          // `contains` is jsonb `@>` over the canonical needle text; `has` is
          // jsonb `?` (the literal `?` in the template is SQL, kysely binds
          // `$n`).
          Adapter.Derivations.binder<NativeExpression<any, any>>().define(
            Json.contains,
            ({ value }) =>
              (of) =>
              (eb, sqlTag) =>
                sqlTag<SqlBool>`(${of(eb, sqlTag)} @> ${value}::jsonb)`,
          ),
          Adapter.Derivations.binder<NativeExpression<any, any>>().define(
            Json.has,
            ({ key }) =>
              (of) =>
              (eb, sqlTag) =>
                sqlTag<SqlBool>`(${of(eb, sqlTag)} ? ${key})`,
          ),
        ],
});

export class KyselyAdapter<
  DB = any,
  D extends Dialect = Dialect,
  Declared extends KyselyAdapter.Declarations = {},
> extends Adapter.Base<NativePredicate<any, any>, NativeExpression<any, any>, SqlError.SqlError> {
  // The declared failure type (effect.md §4) is the base's third parameter:
  // effect/sql's SqlError, with Postgres and MySQL classifiers beside
  // Effect's shipped sqlite one (kysely-errors.ts).

  /** The custom-condition authoring surface (`KyselyAdapter.Condition.custom`)
   * — the inherited machinery typed to THIS adapter's predicate form: a
   * binding's compile is `(args) => (eb, sql) => Expression<SqlBool>`, i.e.
   * args in, a native predicate out (deliberately DB-wide: a custom
   * condition is not bound to one table). Mounting, collision refusal, and
   * resolution all live on `Adapter.Base`. */
  static readonly Condition = Adapter.Conditions.binder<
    NativePredicate<any, any>
  >();

  /** The derivation authoring surface (`KyselyAdapter.Derivation.define`),
   * typed to this adapter's expression form: `(args) => (of) => (eb, sql)
   * => Expression`. Mounting, collision refusal, and resolution live on
   * `Adapter.Base`. */
  static readonly Derivation = Adapter.Derivations.binder<
    NativeExpression<any, any>
  >();

  /** The declared dialect — the source of this adapter's dialect-dependent
   * capabilities (see `capabilities`). */
  readonly dialect: D;

  constructor(
    readonly db: Kysely<DB>,
    options: KyselyAdapter.Options<D, Declared>,
  ) {
    super(options, [
      coreDerivations(options.dialect),
      coreJson(options.dialect),
      ...(options.dialect === "postgres" ? [postgresArrays(), postgresTime()] : []),
      lowerIncludes(),
    ]);
    this.dialect = options.dialect;
    this.capabilities = dialectCapabilities(options.dialect, options);
    // This adapter's own collation state; `begin` hands it to the adapter
    // of a transaction it opens, which is the same database.
    this.collationState =
      options.collation !== undefined
        ? { text: Collation.of(options.collation), read: Promise.resolve() }
        : { text: Collation.usual(options.dialect), read: undefined };
    const self = this;
    this.matcher = {
      // read at each comparison, so it is the database's own once read
      text: {
        get compare() {
          return self.collationState.text.compare;
        },
        get equal() {
          return self.collationState.text.equal;
        },
        get fold() {
          return self.collationState.text.fold;
        },
      },
    };
  }

  private collationState: CollationState;

  /** The error of the one read of the database's collation, when it
   * failed: the read is not raised (the dialect's usual setup stays in
   * use), and this is where to see why. Undefined otherwise. */
  get collationReadError(): unknown {
    return this.collationState.error;
  }

  /** How this database compares text, for the in-memory evaluator
   * (text-ordering.md): the collation stated in the options, else the
   * database's own, read once (`collationRead`), and until then the
   * dialect's usual setup. */
  readonly matcher: Matcher.Extension;

  /** Reads the database's collation, once per adapter (and its
   * transactions): every statement method awaits it first, so by the time
   * a row of this adapter is compared in memory the comparison is the
   * database's. Postgres and MySQL are asked; SQLite's default is
   * `BINARY`, known without asking. A read that fails keeps the usual
   * setup and is not raised: a query is not failed over how text will be
   * ordered in memory. */
  private collationRead(): Promise<void> {
    const state = this.collationState;
    return (state.read ??= (async () => {
      if (this.dialect === "sqlite") return;
      // Over a transaction the caller opened, a failed statement would
      // abort THEIR transaction (Postgres): nothing is read there, and
      // the usual setup stays unless the collation was stated.
      if (this.db.isTransaction) return;
      try {
        if (this.dialect === "postgres") {
          const { rows } = await sql<{ info: Parameters<typeof Collation.postgresDatabase>[0] }>`select to_jsonb(d) as info from pg_database d where datname = current_database()`.execute(this.raw);
          if (rows[0] !== undefined) {
            // a driver may hand jsonb back as text
            const info = typeof rows[0].info === "string" ? JSON.parse(rows[0].info) : rows[0].info;
            state.text = Collation.postgresDatabase(info);
          }
        } else {
          const { rows } = await sql<{ collation: unknown }>`select @@collation_database as collation`.execute(this.raw);
          if (typeof rows[0]?.collation === "string") state.text = Collation.mysqlDatabase(rows[0].collation);
        }
      } catch (error) {
        // the usual setup stays; the cause is kept (`collationReadError`)
        state.error = error;
      }
    })());
  }

  /** The inherited options field, narrowed to this adapter's own options
   * type (required, with `dialect` and the declarations), so a transaction
   * rebuilds an adapter with the same declarations. */
  protected declare readonly options: KyselyAdapter.Options<D, Declared>;

  /** Subqueries compile inline — uncorrelated IN by the IR contract (no
   * lower-uncorrelated-subqueries plugin needed), correlated EXISTS and
   * scalar subqueries by capability — and forwarded native predicates are
   * this adapter's own callbacks (compile calls them with an expression
   * builder and the `sql` tag). `orderableDurations` follows the dialect
   * (Postgres orders intervals; the others store durations as text), and
   * `jsonEquality` follows the dialect plus the `canonicalJson` declaration. */
  readonly capabilities: DialectCapabilities<D, Declared>;

  /** Phantom: the native types `Adapter.QueryOf` / `RelationQuery` /
   * `RelationFilter(As)` project for one table — this is what types
   * `Model.query`, `relation.query`, and `relation.filter` once the adapter
   * is registered. */
  declare readonly [Adapter.queryTypes]: QueryTypes<DB>;

  /** What the default plugin set contributes, for the types: the array
   * operators and the time derivations on Postgres (`postgresArrays`,
   * `postgresTime`). */
  declare readonly [Adapter.contributes]: [D] extends ["postgres"]
    ? { readonly arrayColumns: true; readonly timeDerivations: true }
    : {};

  /** The IR speaks dynamic table/column strings; the typed `db` is for the
   * app's benefit, not the adapter's own plumbing. */
  private get raw(): Kysely<any> {
    return this.db as Kysely<any>;
  }

  /**
   * The native query surface for one table, by name or by model class —
   * `Model.query` sugar resolves here. The class form is how you stay INSIDE
   * a transaction: `tx.query(User).update.set(...)`, since `User.query`
   * resolves the ambient adapter, not the transaction's. (Conditions arrive
   * from `relation.query` — a scoped anchor comes back pre-filtered, columns
   * qualified, and without `insert`.)
   */
  query<T extends Tables<DB>>(table: T): TableQuery<DB, T>;
  query<M extends { readonly table: string }>(
    model: M
  ): TableQuery<DB, M["table"] & Tables<DB>>;
  query(
    target: string | { readonly table: string },
    conditions?: readonly Query.Condition[]
  ): any {
    const table = typeof target === "string" ? target : target.table;
    const db = this.raw;
    const scoped = (conditions ?? []).map((c) => qualify(table, c));
    const apply = (qb: any) => this.withConditions(qb, scoped);
    const anchor: any = {
      get select() {
        return apply(db.selectFrom(table));
      },
      get update() {
        return apply(db.updateTable(table));
      },
      get delete() {
        return apply(db.deleteFrom(table));
      },
    };
    // A row filter cannot scope an INSERT — the whole-table anchor has one,
    // a relation's doesn't (mirrors ScopedTableQuery vs TableQuery).
    if (conditions === undefined)
      Object.defineProperty(anchor, "insert", {
        enumerable: true,
        get: () => db.insertInto(table),
      });
    return anchor;
  }

  /**
   * Compose a relation into a hand-written kysely query: compiles the
   * relation's accumulated WHERE (scope calls and `where` clauses) into an
   * expression for `.where(...)`, columns qualified with the model's table so
   * joins stay unambiguous:
   *
   *     db.selectFrom("users")
   *       .innerJoin("payment_methods", "payment_methods.user_id", "users.id")
   *       .where(adapter.filter(User.admins()))
   *
   * A filter is rows-only: the relation's includes, order, limit, and offset
   * are not filter concepts and do not travel through.
   *
   * With `alias`, conditions are qualified by the name the query binds the
   * table under instead of the table itself (self-joins, aliased joins,
   * CTEs) — the form `relation.filterAs(alias)` resolves to:
   *
   *     db.selectFrom("users as reviewer")
   *       .where(adapter.filter(User.admins(), "reviewer"))
   */
  filter<R>(
    relation: R & FilterArg<DB, R>
  ): TableFilter<DB, TableOf<R> & Tables<DB>>;
  filter<R, A extends string>(
    relation: R & FilterArg<DB, R>,
    alias: A
  ): AliasedFilter<DB, TableOf<R> & Tables<DB>, A>;
  filter(relation: unknown, alias?: string): any {
    const state = stateOf(relation);
    if (!state)
      throw new Error(
        "KyselyAdapter.filter takes a relation (e.g. User.admins())."
      );
    const table = Reflect_.of(state.model).table;
    const conditions = state.conditions.map((c) => {
      const qualified = qualify(alias ?? table, c);
      return alias === undefined
        ? qualified
        : aliasOuterRefs(table, alias, qualified);
    });
    return (eb: ExpressionBuilder<any, any>) =>
      eb.and(conditions.map((c) => this.compile(eb, c)));
  }

  /** One wire value as this dialect's driver takes it (`bindValue`). */
  private readonly bind = (value: unknown): unknown => bindValue(this.dialect, value);

  private compile(
    eb: ExpressionBuilder<any, any>,
    condition: Query.Condition
  ): Expression<SqlBool> {
    if ("or" in condition)
      return eb.or(condition.or.map((c) => this.compile(eb, c)));
    if ("and" in condition)
      return eb.and(condition.and.map((c) => this.compile(eb, c)));
    if ("not" in condition) return eb.not(this.compile(eb, condition.not));
    if ("exists" in condition)
      return eb.exists(
        this.withConditions(
          this.raw.selectFrom(condition.exists.table).selectAll(),
          condition.exists.conditions
        )
      );
    if ("element" in condition) {
      if (this.dialect !== "postgres")
        throw new Adapter.Refusal(
          `KyselyAdapter (${this.dialect}): an array column's some, none and every are ` +
            `compiled on Postgres only.`,
        );
      const { of, conditions } = condition.element;
      const passes = conditions.map((c) => this.compile(eb, qualify(ELEMENTS, c)));
      const where = passes.length === 0 ? sql`` : sql` where ${eb.and(passes)}`;
      return sql<SqlBool>`exists (select 1 from unnest(${this.compileOperand(eb, of)}) as ${sql.id(
        ELEMENTS,
      )}(${sql.id("value")})${where})`;
    }
    if ("native" in condition)
      // A forwarded predicate authored against THIS adapter's surface
      // (Condition.native, typed via the Registry): call it where a hand-written
      // callback would run, with the raw-SQL tag alongside.
      return (condition.native as NativePredicate<any, any>)(eb, sql);
    if ("custom" in condition)
      // Resolution (identity-first, refusals) lives on Adapter.Base; the
      // resolved value IS a native predicate — executed exactly like the
      // arm above.
      return this.customPredicate(condition)(eb, sql);
    if ("scope" in condition)
      // A by-name scope arm is WIRE-ONLY IR (forwarded-scopes.md): produced
      // at a forwarding edge, resolved by the receiving edge's lower-scopes
      // plugin. Reaching an executor means a misconfigured backend — the
      // execute-or-throw the Adapter contract demands.
      throw new Adapter.Refusal(
        `KyselyAdapter: a by-name scope arm ("${condition.scope.name}" on ` +
          `${condition.model}) reached the executor unresolved. Arms are ` +
          `wire-only — mount the lower-scopes plugin ` +
          `(@pretty-good/orm/plugins/lower-scopes) on the executing adapter.`
      );
    if ("outer" in condition) {
      // The enclosing scope's side is qualified explicitly, as for an outer
      // column: an unqualified name resolves to the innermost FROM.
      const { table, operand } = condition.outer;
      const outer = this.compileOperand(
        eb,
        Query.Operand.mapColumn(operand, (column) => `${table}.${column}`),
      );
      if ("operand" in condition)
        return eb(
          this.compileOperand(eb, condition.operand),
          OPERATORS[condition.op],
          outer,
        ) as Expression<SqlBool>;
      return (
        condition.op === "isNull"
          ? eb(outer, "is", null)
          : eb(outer, OPERATORS[condition.op], this.bind(condition.value))
      ) as Expression<SqlBool>;
    }
    if ("predicate" in condition)
      // The operand is the condition: nothing around it, so an index on the
      // column serves the operator inside.
      return this.compileOperand(eb, condition.predicate);
    if ("composite" in condition) {
      // kysely's tuple builders are variadic at runtime; their overloads
      // stop at five, so they are called through a loose signature.
      const builder = eb as unknown as {
        refTuple: (...parts: unknown[]) => Expression<unknown>;
        tuple: (...parts: unknown[]) => Expression<unknown>;
      };
      const left = builder.refTuple(
        ...condition.composite.map((component) => this.compileOperand(eb, component)),
      );
      if (condition.op === "in") {
        if (condition.value.length === 0) return eb.lit(false);
        // SQLite's row values take IN against a subquery only; a VALUES
        // list is one. Postgres and MySQL take the tuple list natively.
        if (this.dialect === "sqlite")
          return sql<SqlBool>`${left} in (values ${sql.join(
            condition.value.map((row) => sql`(${sql.join(row.map((value) => sql`${this.bind(value)}`))})`),
          )})`;
        const rows = condition.value.map((row) => builder.tuple(...row.map(this.bind)));
        return eb(left as never, "in", rows as never) as Expression<SqlBool>;
      }
      return eb(
        left as never,
        OPERATORS[condition.op],
        builder.tuple(...condition.value.map(this.bind)) as never,
      ) as Expression<SqlBool>;
    }
    if ("operand" in condition) {
      const left = this.compileOperand(eb, condition.operand);
      if ("subquery" in condition) {
        const { table, select, conditions } = condition.subquery;
        // `select IS NOT NULL` is the Query.Subquery contract (NOT IN over a
        // NULL-carrying list selects nothing; the plans must not diverge).
        const inner = this.withConditions(
          this.raw.selectFrom(table).select(select),
          conditions
        ).where(select, "is not", null);
        return eb(left, "in", inner);
      }
      // Operand-vs-outer-column: the outer side must be qualified explicitly
      // (unqualified names resolve to the innermost FROM). NULL data compares
      // to UNKNOWN natively; nothing to add.
      const rhs =
        "outerColumn" in condition
          ? eb.ref(`${condition.outerTable}.${condition.outerColumn}`)
          : undefined;
      // `isNull` is the IR's only IS NULL form (builders normalize `.eq(null)`
      // to it at build time); an eq/neq that somehow arrives with a null
      // value gets SQL's own semantics (`= NULL` is UNKNOWN), no courtesy
      // rewrite. `in []` compiles to FALSE; the rest is one operator lookup.
      if (condition.op === "isNull")
        return eb(left, "is", null) as Expression<SqlBool>;
      if (condition.op === "in") {
        if (rhs !== undefined)
          throw new Adapter.Refusal(
            `KyselyAdapter: operator "in" is not supported with a column ` +
              `reference.`
          );
        const values = ("value" in condition ? condition.value : []) as readonly unknown[];
        return values.length === 0
          ? eb.lit(false)
          : (eb(left, "in", values.map(this.bind)) as Expression<SqlBool>);
      }
      const operator = OPERATORS[condition.op as keyof typeof OPERATORS];
      if (!operator)
        throw new Adapter.Refusal(
          rhs !== undefined
            ? `KyselyAdapter: operator "${String(condition.op)}" is not ` +
                `supported with a column reference.`
            : `KyselyAdapter: unsupported operator "${String(condition.op)}".`
        );
      return eb(
        left,
        operator,
        rhs ?? this.bind("value" in condition ? condition.value : null)
      ) as Expression<SqlBool>;
    }
    throw new Adapter.Refusal(
      `KyselyAdapter: no compilation for a condition shaped ` +
        `${JSON.stringify(Object.keys(condition))}.`
    );
  }

  private withConditions<QB extends { where: any }>(
    qb: QB,
    conditions: readonly Query.Condition[]
  ): QB {
    if (conditions.length === 0) return qb;
    return qb.where((eb: ExpressionBuilder<any, any>) =>
      eb.and(conditions.map((c) => this.compile(eb, c)))
    );
  }

  /** One scalar subquery (Query.Scalar) as a value expression — an
   * aggregate or single column selected from the scalar's table under its
   * conditions (outer refs compile through the ordinary condition arms; the
   * enclosing statement's FROM provides their scope). Usable wherever
   * kysely takes an expression: comparisons and ORDER BY. */
  /** An aggregate expression cast to its declared kind where the dialect's
   * natural result differs from it: count, sum, and avg always; min and
   * max never (their kind is the operand's own). The type name comes from
   * the dialect's closed table, so the result decodes through the declared
   * kind on every driver (derived-values.md "Aggregate kinds"). */
  private aggregateExpression(
    eb: ExpressionBuilder<any, any>,
    agg: Query.GroupAggregate
  ): Expression<any> {
    if (agg.agg === "pluck") return this.pluckExpression(eb, agg);
    const bare: Expression<any> =
      agg.operand === undefined
        ? eb.fn.countAll()
        : (eb.fn as any)[agg.agg](this.compileOperand(eb, agg.operand));
    if (agg.agg === "min" || agg.agg === "max" || agg.kind === undefined) return bare;
    const type = castTypes[this.dialect][agg.kind];
    if (type === undefined) return bare;
    return this.dialect === "postgres"
      ? sql`${bare}::${sql.raw(type)}`
      : sql`cast(${bare} as ${sql.raw(type)})`;
  }

  /** The values of a set of rows as one array, in the aggregate's order;
   * `array_agg` over no rows is NULL, and the value is the empty array.
   *
   * Postgres sorts a DISTINCT aggregate by the aggregated expression only,
   * and matches the two by their text, bound parameters included. So an
   * order that is more than the plain column (a declared order's position,
   * or a derived value) sorts the distinct values one level out, where they
   * are the elements of an array. */
  private pluckExpression(
    eb: ExpressionBuilder<any, any>,
    { operand, order, distinct }: Query.PluckAggregate
  ): Expression<any> {
    if (this.dialect !== "postgres")
      throw new Adapter.Refusal(
        `KyselyAdapter (${this.dialect}): pluck per record and per group is compiled on ` +
          `Postgres only.`,
      );
    const value = this.compileOperand(eb, operand);
    const by = (entries: readonly Query.OrderEntry[]) => sql.join(this.orderFragments(entries));
    if (distinct !== true)
      return sql`coalesce(array_agg(${value} order by ${by(order)}), '{}')`;
    if (
      Query.Operand.columnName(operand) !== undefined &&
      order.every((entry) => Query.Operand.same(entry.operand, operand))
    )
      return sql`coalesce(array_agg(distinct ${value} order by ${by(order)}), '{}')`;
    const element: Query.LocalOperand = { column: `${ELEMENTS}.value` };
    const sorted = order.map((entry) => {
      const over = Query.Operand.over(entry.operand, operand, element);
      if (over === undefined)
        throw new Adapter.Refusal(
          `KyselyAdapter: distinct values can be ordered by themselves only.`,
        );
      return { ...entry, operand: over };
    });
    return sql`(select coalesce(array_agg(${this.compileOperand(eb, element)} order by ${by(
      sorted,
    )}), '{}') from unnest(array_agg(distinct ${value})) as ${sql.id(ELEMENTS)}(${sql.id("value")}))`;
  }

  private compileScalar(scalar: Query.Scalar): Expression<any> {
    const from = this.raw.selectFrom(scalar.table);
    const select = scalar.select;
    const selected =
      "agg" in select
        ? from.select((eb: ExpressionBuilder<any, any>) =>
            (this.aggregateExpression(eb, select) as any).as("value")
          )
        : from.select((eb: ExpressionBuilder<any, any>) =>
            (this.compileOperand(eb, select.operand) as any).as("value")
          );
    const filtered = this.withConditions(selected, scalar.conditions);
    // `first` reads the first row under the order (has-one-relation-target.md).
    // Its columns are qualified with the scalar's table: the subquery
    // selects under the alias "value", and an unqualified ORDER BY name
    // resolves to an output alias before a table column, so a target
    // ordered by a column named `value` would sort by the selected
    // expression.
    return scalar.first === undefined
      ? filtered
      : this.applyOrder(
          filtered,
          scalar.first.order.map((entry) => ({
            ...entry,
            operand: Query.Operand.mapColumn(entry.operand, (column) => `${scalar.table}.${column}`),
          })),
        ).limit(1);
  }

  /** One ORDER BY entry list as SQL fragments, for a window's own ORDER BY
   * (`applyOrder` is the statement-level form, with the same NULL
   * placement rules). */
  private orderFragments(order: readonly Query.OrderEntry[]): RawBuilder<unknown>[] {
    return order.flatMap((entry) => {
      const compiled = this.compileOperand(expressionBuilder(), entry.operand);
      const direction = orderWord(entry.direction);
      if (entry.nulls === undefined) return [sql`${compiled} ${direction}`];
      return this.dialect === "mysql"
        ? [
            sql`(${compiled} is null) ${sql.raw(entry.nulls === "first" ? "desc" : "asc")}`,
            sql`${compiled} ${direction}`,
          ]
        : [sql`${compiled} ${direction} nulls ${orderWord(entry.nulls)}`];
    });
  }

  /** ORDER BY over operands. An entry without `nulls` takes the dialect's
   * own placement. One with it spells NULLS FIRST/LAST out on Postgres and
   * SQLite (the sql tag, since kysely's builder has no surface for it on
   * the peer floor; `orderWord` admits the fixed words only). MySQL has no such syntax, so the flag becomes an `IS NULL`
   * sort key ahead of the entry: descending puts the NULL rows first. */
  private applyOrder<QB extends SelectQueryBuilder<any, any, any>>(
    qb: QB,
    order: readonly Query.OrderEntry[]
  ): QB {
    for (const entry of order) {
      const expression = (eb: ExpressionBuilder<any, any>) =>
        this.compileOperand(eb, entry.operand);
      if (entry.nulls === undefined) {
        qb = qb.orderBy(expression, entry.direction) as QB;
        continue;
      }
      const compiled = expression(expressionBuilder());
      qb = (
        this.dialect === "mysql"
          ? qb
              .orderBy(sql`(${compiled} is null)`, entry.nulls === "first" ? "desc" : "asc")
              .orderBy(compiled, entry.direction)
          : qb.orderBy(
              sql`${compiled} ${orderWord(entry.direction)} nulls ${orderWord(entry.nulls)}`
            )
      ) as QB;
    }
    return qb;
  }

  /** An operand as a kysely expression: a column is a reference, a scalar
   * is the subquery expression, a derived node is its mounted binding
   * applied to the compiled child. The fold builds the expression in the
   * adapter's native form and applies it once. */
  private compileOperand(
    eb: ExpressionBuilder<any, any>,
    operand: Query.StatementOperand
  ): Expression<any> {
    const expression = Query.Operand.fold<NativeExpression<any, any>>(operand, {
      column: (name) => (builder) => builder.ref(name),
      scalar: (scalar) => () => this.compileScalar(scalar),
      aggregate: (agg) => (builder) => this.aggregateExpression(builder, agg),
      derived: (inner, node) => this.derivedExpression(node, inner),
    });
    return expression(eb, sql);
  }

  /** The row-loading select of one level with its annotation entries
   * appended: every entry compiles like a projection entry, under the
   * positional alias (`$a:<index>`, never a caller key). */
  private selectRows(
    from: SelectQueryBuilder<any, any, any>,
    annotations: Query.Annotations | undefined,
    /** Named when the source is a `first` (`firstRows`), which may join
     * a driver table beside the rows: the table's columns only. */
    table?: string
  ): SelectQueryBuilder<any, any, any> {
    const all = table === undefined ? from.selectAll() : from.selectAll(table);
    if (annotations === undefined || annotations.entries.length === 0) return all;
    return all.select((eb) =>
      annotations.entries.map((entry, index) =>
        (this.compileOperand(eb, entry) as any).as(`$a:${index}`)
      )
    );
  }

  // The five statement methods take core's per-call options and ignore the
  // signal: kysely has no per-query cancellation (the fiber detaches and the
  // query completes in the void, effect.md §8).
  async select(query: Query.Select, _options?: Adapter.Options): Promise<readonly Adapter.Row[]> {
    await this.collationRead();
    if (query.includes.length > 0)
      throw new Adapter.Refusal(
        `KyselyAdapter: this select carries an include tree, and the plan ` +
          `that lowers it into flat statements did not run. Mount ` +
          `@pretty-good/orm/plugins/lower-includes: it is in this adapter's default ` +
          `plugin set, so either the function form of the \`plugins\` option ` +
          `returned a stack without it, or the statement reached this method ` +
          `without going through the plugin stack.`,
      );
    const projection = query.projection;
    // Projection compiles natively: one aliased expression per entry, under
    // the POSITIONAL alias (`$p:<index>`, never the caller's key, which is
    // a TS property; SQL identifiers truncate at 63 bytes). Scalar entries
    // are the same subquery expression the condition/order positions
    // compile. `distinct` is SQL DISTINCT. Include trees never reach this
    // method: the lower-includes plugin in the default set turns them into
    // the flat child statements this method runs.
    // With `first` the statement reads from the first rows (`firstRows`),
    // under the table's own name, so everything below compiles unchanged.
    const first = query.first;
    const from = (): SelectQueryBuilder<any, any, any> =>
      first === undefined
        ? this.withConditions(this.raw.selectFrom(query.table) as SelectQueryBuilder<any, any, any>, query.conditions)
        : this.firstRows(query, first);
    let qb: SelectQueryBuilder<any, any, any> =
      projection === undefined
        ? this.selectRows(from(), query.annotations, first === undefined ? undefined : query.table)
        : from().select((eb) =>
            projection.entries.map((entry, index) =>
              (this.compileOperand(eb, entry.value) as any).as(`$p:${index}`),
            ),
          );
    if (projection?.distinct) qb = qb.distinct();
    qb = this.applyOrder(qb, projection?.distinct ? orderBySelected(projection, query.order) : query.order);
    if (query.limit !== undefined) qb = qb.limit(query.limit);
    if (query.offset !== undefined) qb = qb.offset(query.offset);
    if (query.lock !== undefined) qb = this.locked(qb, query.lock);
    const rows = (await qb.execute()) as { [column: string]: unknown }[];
    // `select *` over the derived table carries its numbering column
    if (first !== undefined && projection === undefined) for (const row of rows) delete row[FIRST_COLUMN];
    return rows;
  }

  /** `Select.first` (has-one-relation-target.md) as the FROM of a
   * statement: the first row under `first.order` for each value of
   * `first.per` among the rows passing the statement's conditions, under
   * the table's own name, with `first.filter` applied to those rows. Two
   * compilations, the same rows:
   *
   * - **A lateral join**, on Postgres and MySQL, when the statement names
   *   the groups it wants as a top-level `per IN (values)` condition (what
   *   the include plan sends: the parents' keys). One derived row per
   *   value (up to `LATERAL_MAX_GROUPS`) drives a correlated
   *   `ORDER BY … LIMIT 1` subquery, so with an
   *   index on (per, order columns) the database reads one row per group.
   *   The driver's first arm selects `per` from the table with a false
   *   WHERE: it returns nothing and gives the bound values the column's
   *   type.
   * - **A window function** otherwise (SQLite has no lateral join; a
   *   statement with no such condition has no list of groups to drive
   *   one): the rows numbered within each group by the order, keeping
   *   row 1. It reads every candidate row. */
  private firstRows(
    query: Query.Select,
    first: NonNullable<Query.Select["first"]>,
  ): SelectQueryBuilder<any, any, any> {
    const named = this.dialect === "sqlite" ? undefined : groupValues(query.conditions, first.per);
    // The driver is one UNION ALL arm per group, and a statement of a few
    // thousand arms is refused by Postgres' parser (probed on PGlite:
    // 3,000 run, 5,000 do not). Past the bound the window form runs,
    // which takes any number of keys in its IN list.
    const groups = named !== undefined && named.values.length <= LATERAL_MAX_GROUPS ? named : undefined;
    if (groups !== undefined) {
      const driver = sql`(select ${sql.ref(first.per)} as ${sql.ref(GROUP_KEY)} from ${sql.table(query.table)} where 1 = 0${sql.join(
        groups.values.map((value) => sql` union all select ${this.bind(value)}`),
        sql``,
      )})`;
      const one = this.applyOrderFragments(
        this.withConditions(this.raw.selectFrom(query.table).selectAll(), groups.rest).where(
          sql<SqlBool>`${sql.ref(first.per)} = ${sql.ref(`${GROUP_SOURCE}.${GROUP_KEY}`)}`,
        ),
        first.order,
      ).limit(1);
      return this.withConditions(
        // `innerJoinLateral … on 1 = 1`, not `crossJoinLateral`: the
        // latter is newer than the kysely peer floor
        (this.raw.selectFrom(driver.as(GROUP_SOURCE)) as SelectQueryBuilder<any, any, any>).innerJoinLateral(
          one.as(query.table),
          (join) => join.on(sql<SqlBool>`1 = 1`),
        ) as SelectQueryBuilder<any, any, any>,
        first.filter ?? [],
      );
    }
    const numbered = this.withConditions(
      this.raw
        .selectFrom(query.table)
        .selectAll()
        .select(
          sql<number>`row_number() over (partition by ${sql.ref(first.per)} order by ${sql.join(
            this.orderFragments(first.order),
          )})`.as(FIRST_COLUMN),
        ),
      query.conditions,
    ).as(query.table);
    return this.withConditions(
      (this.raw.selectFrom(numbered as any) as SelectQueryBuilder<any, any, any>).where(FIRST_COLUMN, "=", 1),
      first.filter ?? [],
    );
  }

  private applyOrderFragments<QB extends SelectQueryBuilder<any, any, any>>(
    qb: QB,
    order: readonly Query.OrderEntry[],
  ): QB {
    for (const fragment of this.orderFragments(order)) qb = qb.orderBy(fragment as any) as QB;
    return qb;
  }

  /** The aggregation statement: WHERE from the relation, GROUP BY the key
   * columns (none for a whole-relation aggregate — SQL then returns exactly
   * one row, empty input included), one select expression per aggregate
   * alias, HAVING re-emitting the aggregate expression (portable across
   * engines that don't allow alias references there). Raw driver values
   * (pg returns count/sum as strings) decode client-side through the entry
   * codecs — this method returns rows verbatim. */
  async group(query: Query.Group, _options?: Adapter.Options): Promise<readonly Adapter.Row[]> {
    await this.collationRead();
    const aggExpr = (eb: ExpressionBuilder<any, any>, agg: Query.GroupAggregate) =>
      this.aggregateExpression(eb, agg);
    // Keys come back under their positional alias (`$g:<index>`), the
    // projection precedent: a derived key has no column name to carry.
    let qb = this.raw.selectFrom(query.table).select((eb) => [
      ...query.keys.map((key, index) =>
        (this.compileOperand(eb, key) as any).as(`$g:${index}`),
      ),
      ...Object.entries(query.aggregates).map(([alias, agg]) =>
        (aggExpr(eb, agg) as any).as(alias),
      ),
    ]);
    qb = this.withConditions(qb, query.conditions);
    // GROUP BY the output positions (`GROUP BY 1, 2`, standard on every
    // dialect here): repeating a derived key's expression would bind its
    // parameters a second time, and Postgres matches grouping expressions
    // structurally, placeholders included.
    if (query.keys.length > 0)
      qb = qb.groupBy(query.keys.map((_key, index) => sql.lit(index + 1)));
    // An entry has a condition's two forms over one operand; only the leaf
    // differs, which `compileOperand` reads.
    for (const having of query.having)
      qb = qb.having((eb) => this.compile(eb, having as unknown as Query.Condition));
    return qb.execute();
  }

  async count(query: Query.Select, _options?: Adapter.Options): Promise<number> {
    await this.collationRead();
    // `first`: the counted set is the first rows (`firstRows`).
    const first = query.first;
    const filtered = (): SelectQueryBuilder<any, any, any> =>
      first === undefined
        ? this.withConditions(this.raw.selectFrom(query.table) as SelectQueryBuilder<any, any, any>, query.conditions)
        : this.firstRows(query, first);
    // limit/offset in the IR bound the counted set (count the page, not the
    // table) — that needs a subquery.
    if (query.limit !== undefined || query.offset !== undefined) {
      let inner = first === undefined ? filtered().selectAll() : filtered().selectAll(query.table);
      inner = this.applyOrder(inner, query.order);
      if (query.limit !== undefined) inner = inner.limit(query.limit);
      if (query.offset !== undefined) inner = inner.offset(query.offset);
      const row = await this.raw
        .selectFrom(inner.as("bounded"))
        .select((eb) => eb.fn.countAll().as("count"))
        .executeTakeFirst();
      return Number((row as { count: unknown } | undefined)?.count ?? 0);
    }
    const row = await filtered()
      .select((eb) => eb.fn.countAll().as("count"))
      .executeTakeFirst();
    return Number((row as { count: unknown } | undefined)?.count ?? 0);
  }

  /** The insert statement (writes.md §10). Postgres and SQLite run one
   * statement with `RETURNING *` and `ON CONFLICT (target) DO NOTHING |
   * DO UPDATE SET col = excluded.col`. MySQL has neither: the conflict
   * clause lowers to `ON DUPLICATE KEY UPDATE` (the no-op `id = id` form
   * for do nothing, never `INSERT IGNORE`, which swallows unrelated
   * errors), and `returning` is emulated as one insert per row followed
   * by a select by the row's id (the row's own `id` when it carries one,
   * else the driver's `insertId`; on a conflict update the clause also
   * sets `id = LAST_INSERT_ID(id)` so the existing row's id comes back).
   * An empty row list writes nothing and answers zero or no rows. */
  async insert(
    query: Query.Insert,
    _options?: Adapter.Options,
  ): Promise<readonly Adapter.Row[] | number> {
    await this.collationRead();
    if (query.rows.length === 0) return query.returning ? [] : 0;
    const rows = query.rows.map((row) => this.bindRow(row));
    if (this.dialect === "mysql") return this.insertMysql(query, rows);
    let qb = this.raw.insertInto(query.table).values(rows);
    const onConflict = query.onConflict;
    if (onConflict !== undefined) {
      const target = onConflict.target;
      if (target === undefined && onConflict.action !== "nothing")
        throw new Adapter.Refusal(
          `KyselyAdapter (${this.dialect}): an insert's conflict update needs a target ` +
            `(ON CONFLICT (columns) DO UPDATE); the statement names none.`,
        );
      const action = onConflict.action;
      qb = qb.onConflict((oc) => {
        const targeted = target === undefined ? oc : oc.columns(target);
        return action === "nothing"
          ? targeted.doNothing()
          : targeted.doUpdateSet((eb) =>
              Object.fromEntries(
                action.update.map((column) => [column, eb.ref(`excluded.${column}`)]),
              ),
            );
      });
    }
    if (query.returning) return qb.returningAll().execute();
    const result = await qb.executeTakeFirst();
    return Number(result.numInsertedOrUpdatedRows ?? 0n);
  }

  /** A write's column values, each bound for the driver. */
  private bindRow(row: { readonly [column: string]: unknown }): { [column: string]: unknown } {
    return Object.fromEntries(Object.entries(row).map(([column, value]) => [column, this.bind(value)]));
  }

  private async insertMysql(
    query: Query.Insert,
    rows: readonly { readonly [column: string]: unknown }[],
  ): Promise<readonly Adapter.Row[] | number> {
    const onConflict = query.onConflict;
    const clause = (qb: InsertQueryBuilder<any, any, any>, returning: boolean) => {
      if (onConflict === undefined) return qb;
      const updates: { [column: string]: unknown } =
        onConflict.action === "nothing"
          ? { id: sql.ref("id") }
          : Object.fromEntries(
              onConflict.action.update.map((column) => [column, sql`values(${sql.ref(column)})`]),
            );
      // The returning emulation reads the written row's id back through
      // the driver's insertId, which a duplicate-key update leaves at the
      // new row's would-be id; LAST_INSERT_ID(id) points it at the row
      // that was actually written (MySQL's documented idiom). Not for
      // do nothing: a skipped row writes nothing and comes back as no row.
      if (returning && onConflict.action !== "nothing")
        updates["id"] = sql`last_insert_id(${sql.ref("id")})`;
      return qb.onDuplicateKeyUpdate(updates);
    };
    if (!query.returning) {
      const result = await clause(this.raw.insertInto(query.table).values([...rows]), false).executeTakeFirst();
      return Number(result.numInsertedOrUpdatedRows ?? 0n);
    }
    const out: Adapter.Row[] = [];
    for (const row of rows) {
      const result = await clause(this.raw.insertInto(query.table).values(row), true).executeTakeFirst();
      // A skipped row (do nothing on a duplicate) affects nothing and, like
      // RETURNING, yields no row.
      if (onConflict !== undefined && Number(result.numInsertedOrUpdatedRows ?? 0n) === 0) continue;
      // Under a conflict clause the written row may be the existing one,
      // whose id LAST_INSERT_ID reports; a row's own id is only trusted
      // when no clause could have redirected the write.
      const reported = result.insertId === undefined || result.insertId === 0n ? undefined : Number(result.insertId);
      const id = onConflict !== undefined ? (reported ?? row["id"]) : (row["id"] ?? reported);
      if (id === undefined)
        throw new Adapter.Refusal(
          `KyselyAdapter (mysql): cannot emulate RETURNING for an insert into ` +
            `"${query.table}": the row carries no id and the driver reported no insertId.`,
        );
      const selected = await this.raw.selectFrom(query.table).selectAll().where("id", "=", id).execute();
      if (selected[0] !== undefined) out.push(selected[0] as Adapter.Row);
    }
    return out;
  }

  async update(
    query: Query.Update,
    _options?: Adapter.Options,
  ): Promise<readonly Adapter.Row[] | number> {
    await this.collationRead();
    // Change values arrive in wire form (encoded at the door, like
    // condition values): json changes are canonical text already.
    let qb = this.raw.updateTable(query.table).set(this.bindRow(query.changes));
    qb = this.withConditions(qb, query.conditions);
    if (query.returning && this.dialect !== "mysql") return qb.returningAll().execute();
    if (query.returning) {
      // MySQL has no RETURNING: select the row back by the id arm the
      // single-row forms carry, never by the full conditions (a lock
      // version arm no longer matches after the update).
      const idArm = query.conditions.find(
        (
          c,
        ): c is { readonly operand: { readonly column: string }; readonly op: "eq"; readonly value: unknown } =>
          "operand" in c &&
          "column" in c.operand &&
          c.operand.column === "id" &&
          c.op === "eq" &&
          "value" in c,
      );
      if (idArm === undefined)
        throw new Adapter.Refusal(
          `KyselyAdapter (mysql): cannot emulate RETURNING for an update of ` +
            `"${query.table}": the statement carries no \`id = ...\` condition to select the row back by.`,
        );
      const updated = await qb.executeTakeFirst();
      // Nothing matched (the row is gone, or its lock version moved): no
      // row comes back, as RETURNING would give none.
      if (Number(updated?.numUpdatedRows ?? 0n) === 0) return [];
      return this.raw.selectFrom(query.table).selectAll().where("id", "=", this.bind(idArm.value)).execute();
    }
    const result = await qb.executeTakeFirst();
    return Number(result?.numUpdatedRows ?? 0n);
  }

  async delete(query: Query.Delete, _options?: Adapter.Options): Promise<number> {
    await this.collationRead();
    let qb = this.raw.deleteFrom(query.table);
    qb = this.withConditions(qb, query.conditions);
    const result = await qb.executeTakeFirst();
    return Number(result?.numDeletedRows ?? 0n);
  }

  classifyError(error: unknown): SqlError.SqlError {
    return classifySqlError(this.dialect, error);
  }

  /** The transaction primitive (effect.md §7), over kysely's controlled
   * transaction; `transaction(fn)` is derived from it by `Adapter.Base`. */
  /** Gives a transaction's adapter this adapter's collation state: one
   * database, one read. */
  private sharing(transaction: KyselyAdapter<any, D, Declared>): KyselyAdapter<any, D, Declared> {
    transaction.collationState = this.collationState;
    return transaction;
  }

  get inTransaction(): boolean {
    return this.db.isTransaction;
  }

  /** The locking clause (row-locking.md). MySQL has no key modes: each
   * takes the stronger mode that covers it. SQLite has no clause at all. */
  private locked(
    qb: SelectQueryBuilder<any, any, any>,
    { mode, onLocked }: Query.RowLock,
  ): SelectQueryBuilder<any, any, any> {
    if (this.dialect === "sqlite") return qb;
    const postgres = this.dialect === "postgres";
    const held =
      mode === "update" || (mode === "noKeyUpdate" && !postgres)
        ? qb.forUpdate()
        : mode === "noKeyUpdate"
          ? qb.forNoKeyUpdate()
          : mode === "share" || !postgres
            ? qb.forShare()
            : qb.forKeyShare();
    return onLocked === undefined ? held : onLocked === "skip" ? held.skipLocked() : held.noWait();
  }

  override async begin(): Promise<Adapter.Transaction> {
    // A transaction-scoped adapter joins (the Rails default): same adapter,
    // nothing to commit or roll back of its own.
    if (this.db.isTransaction)
      return { adapter: this, commit: async () => {}, rollback: async () => {}, joined: true };
    // before the transaction opens: the read is a statement of its own
    await this.collationRead();
    const trx = await (this.db as Kysely<any>).startTransaction().execute();
    // Mounted options ride into the transaction's adapter — a custom
    // condition must compile inside `tx` exactly as outside it.
    return {
      adapter: this.sharing(new KyselyAdapter(trx, this.options)),
      commit: () => trx.commit().execute(),
      rollback: () => trx.rollback().execute(),
    };
  }
}

export namespace KyselyAdapter {
  /** What the developer may declare about the database beyond its dialect.
   * `canonicalJson`: every json value stored is canonical text
   * (`Json.canonical`), which the ORM guarantees for its own writes and
   * the developer vouches for everything else; it lights `jsonEquality` on
   * a byte-comparing dialect. Declared, never sniffed, like `dialect`. */
  export type Declarations = { readonly canonicalJson?: true };

  /** How the database compares text, when the developer states it
   * (text-ordering.md): the database's name for a collation (`"C"`,
   * `"en_US.UTF-8"`, `"de-x-icu"`, `"utf8mb4_0900_ai_ci"`) or the
   * comparison. Stated, the adapter does not read the database's. One
   * column's own collation is `Column.collation`. */
  export type Collated = { readonly collation?: string | Collation };

  /** Construction options: the base plugin/condition options plus the
   * required `dialect` declaration that fixes the adapter's capabilities,
   * and the optional declarations that extend them. */
  export type Options<
    D extends Dialect,
    Declared extends Declarations = {},
  > = Adapter.Base.Options<NativePredicate<any, any>, NativeExpression<any, any>> & {
    readonly dialect: D;
  } & Collated &
    Declared;

  /** A wire form per column kind, overriding `Table`'s default for a
   * driver that reads one form: `{ int64: string }` for node-postgres,
   * which hands `bigint` columns back as text. */
  export type Wire = { readonly [K in Column.Kind]?: unknown };

  /** A model class as `Table` reads it: its table and its column
   * references (`Model.cols`). */
  export type ModelClass = (abstract new (...args: any) => any) & {
    readonly table: string;
    readonly cols: object;
  };

  /**
   * A model's table as a Kysely schema declares it (Kysely's table
   * interface; the row a select reads is `Selectable<Table<M>>`, the
   * insert payload `Insertable<Table<M>>`). One key per column, under its
   * stored name (the name `Model.cols` qualifies, so it follows the ORM's
   * naming rule wherever that rule is stated), typed by the column's kind
   * as the ORM's wire contract has it (`Naming.WireOf`: text for text,
   * numeric, json and the temporal kinds, numbers for the integer and
   * float kinds, `boolean`, and `number | bigint | string` for int64, whose
   * form is the driver's; an array of the element's type for an array), or
   * by `W` where it names the kind (`{ array: string }` for a driver that
   * hands arrays back as text). A nullable
   * column adds `null`; a column without a kind (a literal union of
   * numbers) is its own value type. A column the database fills
   * (`Column.generated`, `Column.defaultTo`) is Kysely's `Generated<T>`,
   * so a native insert may leave it out; an app-side generator
   * (`Column.generate`) runs only through the ORM, so a native insert must
   * supply that column. The model ↔ schema seam reads `Selectable`, so it
   * accepts every table this produces.
   *
   *     type Gadgets = KyselyAdapter.Table<typeof Gadget, { int64: string }>;
   *     type GadgetRow = Selectable<Gadgets>;
   */
  export type Table<M extends ModelClass, W extends Wire = {}> = {
    -readonly [K in keyof M["cols"] as StoredName<M, K>]: TableColumn<InstanceType<M>[K & keyof InstanceType<M>], W>;
  };
  type StoredName<M extends ModelClass, K extends keyof M["cols"]> = M["cols"][K] extends `${M["table"]}.${infer Name}`
    ? Name
    : never;
  type TableColumn<V, W extends Wire> = Column.IsGenerated<V> extends true
    ? Generated<WireValue<V, W>>
    : Column.IsDefaulted<V> extends true
      ? Generated<WireValue<V, W>>
      : WireValue<V, W>;
  type WireValue<V, W extends Wire> = [Column.KindOf<V>] extends [never]
    ? Column.Untagged<V>
    :
        | (Column.KindOf<V> extends infer K extends Column.Kind
            ? K extends keyof W
              ? W[K]
              : K extends Exclude<Column.Kind, "array">
                ? WireOf<K>
                : WireValue<Column.ElementOf<V>, W>[]
            : never)
        | (null extends V ? null : never);

  /**
   * The Kysely schema of a list of models: each model's `Table`, keyed by
   * its table name. Models sharing a table (single-table inheritance, a
   * narrower model over the same rows) merge their columns into one
   * table.
   *
   * Register it through an INTERFACE. A `type` alias is circular (TS2456,
   * TS2506) once a model has a scope written as an expression: the scope
   * reads the registered adapter while its class is being resolved, when
   * TypeScript would resolve the alias, and with it every model. An
   * interface's members are resolved only when read.
   *
   *     const models = [Organization, TaxSettings] as const;
   *     interface Database extends KyselyAdapter.Database<typeof models, { int64: string }> {}
   *     declare module "@pretty-good/orm" {
   *       interface Registry {
   *         adapter: KyselyAdapter<Database, "postgres">;
   *       }
   *     }
   */
  export type Database<Models extends readonly ModelClass[], W extends Wire = {}> = {
    -readonly [T in Models[number]["table"]]: Merged<TablesOn<Extract<Models[number], { readonly table: T }>, W>>;
  };
  // One table per model on the name, intersected: mapping the union of the
  // models straight to `Table` would keep only the columns all of them have.
  type TablesOn<M, W extends Wire> = (M extends ModelClass ? (table: Table<M, W>) => void : never) extends (
    table: infer Tables,
  ) => void
    ? Tables
    : never;
  type Merged<Tables> = { [K in keyof Tables]: Tables[K] };
}
