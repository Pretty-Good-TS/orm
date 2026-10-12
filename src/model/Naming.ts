import type * as Brand from "effect/Brand";
import type Case from "../utils/Case.mts";
import type TemporalValues from "../query/Temporal.js";

// Model ↔ schema naming at the type level: the runtime speaks
// `Reflect_.snakeCase`; this module is its type-space twin plus what's built
// on it — column-reference literals (`Model.cols` / `Model.alias`) and the
// column seam check adapters apply at composition sites. Type-only on
// purpose: nothing here emits code.

/** The type-level twin of `Reflect_.snakeCase` — Case's camel→words→snake
 * pipeline. The shared cases are pinned in smoke.test.ts (runtime) and
 * kysely-compose.test-d.ts (types) so the twins cannot drift silently. (The
 * infer indirection dodges TS2321: checking `FromCamel<S>` against ToSnake's
 * tuple constraint recurses when S is still generic.) */
export type SnakeCase<S extends string> = Case.FromCamel<S> extends infer Words extends string[]
  ? Case.ToSnake<Words>
  : never;

/** Qualified column references in MODEL space: property accesses that
 * evaluate to `qualifier.snake_column` strings for hand-written native
 * queries. Homomorphic over the columns, so a reference co-renames with its
 * column definition — the rename-safe alternative to raw column strings. */
export type ColumnRefs<Q extends string, Cols> = {
  readonly [K in keyof Cols]: `${Q}.${SnakeCase<K & string>}`;
};

/** One aliased occurrence of a model's table (`User.alias("u")`): the
 * FROM/JOIN literal plus column refs qualified by the alias — for self-joins
 * and anywhere a query binds the table under another name. The alias itself
 * is query-local (it names nothing in the model), so it is a plain string,
 * not a renameable reference. */
export type Alias<Table extends string, A extends string, Cols> = {
  readonly from: `${Table} as ${A}`;
  readonly name: A;
  readonly cols: ColumnRefs<A, Cols>;
};

// The model ↔ schema column seam, verified where model-space conditions
// cross into an adapter's schema: every model column must exist in the
// schema's table (snake_cased) with a compatible type. `Row` is the
// adapter's READ projection of the table (for kysely: `Selectable`, so
// codegen wrappers like `Generated<number>` compare by their read type).

export type MissingColumns<Cols, Row> = {
  [K in keyof Cols as SnakeCase<K & string> extends keyof Row
    ? never
    : K]: SnakeCase<K & string>;
};
/** Whether one model column's type is compatible with the DB's read type.
 * Plain rule: the model type must extend the DB type. Temporal and json
 * columns get the one extra arm: they DECODE from database TEXT, so such a
 * model column accepts a text-typed DB column (drivers are configured to
 * pass temporal and json columns through as text — see
 * docs/designing/driver-dates.md and json.md; a `Date`-typed DB column no
 * longer decodes, so it is not accepted here) — nullability still has to
 * line up. A json column is known by its reserved `orm/json` brand, never
 * by its TypeScript shape, and it is tested FIRST: its decoder reads text
 * only, so an object-typed DB column (kysely's `JSONColumnType`) must be
 * refused even though the model's shape would extend it. */
type ColumnCompatible<M, D> = [NonNullable<M>] extends [Brand.Brand<"orm/json">]
  ? TextBacked<M, D>
  : [M] extends [D]
    ? true
    : [NonNullable<M>] extends [TemporalValues.Any]
      ? TextBacked<M, D>
      : false;

/** A model column that decodes from database TEXT (temporal, json) accepts
 * a string-typed DB column, nullability aligned. */
type TextBacked<M, D> = [NonNullable<D>] extends [string]
  ? null extends M
    ? null extends D
      ? true
      : false
    : true
  : false;

export type MismatchedColumns<Cols, Row> = {
  [K in keyof Cols as SnakeCase<K & string> extends keyof Row
    ? ColumnCompatible<Cols[K], Row[SnakeCase<K & string> & keyof Row]> extends true
      ? never
      : K
    : never]: {
    model: Cols[K];
    db: Row[SnakeCase<K & string> & keyof Row];
  };
};
/** `unknown` when the columns line up; an explanatory error object when they
 * don't (vacuously fine against an untyped `Row = any`). */
export type ColumnsMatch<Cols, Row> = [keyof MissingColumns<Cols, Row>] extends [
  never,
]
  ? [keyof MismatchedColumns<Cols, Row>] extends [never]
    ? unknown
    : {
        "these model columns' types disagree with the DB schema's": MismatchedColumns<
          Cols,
          Row
        >;
      }
  : {
      "these model columns are missing from the DB schema's table": MissingColumns<
        Cols,
        Row
      >;
    };
