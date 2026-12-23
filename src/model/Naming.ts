import type Case from "../utils/Case.mts";
import type Column from "./Column.js";

// Model ↔ schema naming at the type level: the runtime speaks
// `Reflect_.columnName` (a `Column.name` override, else `Reflect_.snakeCase`);
// this module is its type-space twin plus what's built on it — column-reference literals (`Model.cols` / `Model.alias`) and the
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

/** The type-level twin of `Reflect_.columnName`: the stored column name a
 * column's value type carries (`Column.name`, the `orm/column:<name>`
 * brand), else the snake_case rule over the property name. */
export type StoredName<K extends string, V> = [Column.ColumnNameOf<V>] extends [never]
  ? SnakeCase<K>
  : Column.ColumnNameOf<V>;

/** Qualified column references in MODEL space: property accesses that
 * evaluate to `qualifier.stored_column` strings for hand-written native
 * queries. Homomorphic over the columns, so a reference co-renames with its
 * column definition — the rename-safe alternative to raw column strings. */
export type ColumnRefs<Q extends string, Cols> = {
  readonly [K in keyof Cols]: `${Q}.${StoredName<K & string, Cols[K]>}`;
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
// schema's table (under its stored name) with a compatible type. `Row` is the
// adapter's READ projection of the table (for kysely: `Selectable`, so
// codegen wrappers like `Generated<number>` compare by their read type).

export type MissingColumns<Cols, Row> = {
  [K in keyof Cols as StoredName<K & string, Cols[K]> extends keyof Row
    ? never
    : K]: StoredName<K & string, Cols[K]>;
};
/** Whether one model column's type is compatible with the DB's read type.
 * A kind-branded model column accepts a DB column of its kind's WIRE type,
 * nullability aligned, and nothing else: text, numeric, json, and the
 * temporal kinds are text on the wire (drivers pass them through as text,
 * see docs/designing/driver-dates.md and json.md, so an object-typed json
 * DB column is refused even though the model's shape would extend it);
 * the integer and float kinds are numbers; int64 is a number, a bigint,
 * or text by driver; boolean is boolean. A custom column (Column.decodeTo)
 * carries its base's kind and needs no arm of its own. An unkinded model
 * column follows the plain rule: it must extend the DB type. An array
 * column's DB type is an array its element fits, or text (what a driver
 * hands back for an array type it does not parse). Whether elements may be
 * null is not compared: Postgres cannot declare it, so a generated schema
 * never says. */
type ColumnCompatible<M, D> = [Column.KindOf<M>] extends [never]
  ? [M] extends [D]
    ? true
    : false
  : DriverFormFits<M, NonNullable<D>> extends true
    ? null extends M
      ? null extends D
        ? true
        : false
      : true
    : false;
type DriverFormFits<M, D> = [Column.KindOf<M>] extends [infer K extends Exclude<Column.Kind, "array">]
  ? [D] extends [WireOf<K>]
    ? true
    : false
  : [D] extends [string]
    ? true
    : [D] extends [readonly (infer E)[]]
      ? ColumnCompatible<NonNullable<Column.ElementOf<M>>, E>
      : false;

/** A kind's wire type as a kysely schema spells it: what the seam accepts,
 * and what `KyselyAdapter.Table` writes for the kind by default. An array's
 * is an array of its element kind's. */
export type WireOf<K extends Exclude<Column.Kind, "array">> = K extends "int16" | "int32" | "float32" | "float64"
  ? number
  : K extends "int64"
    ? number | bigint | string
    : K extends "boolean"
      ? boolean
      : string;

export type MismatchedColumns<Cols, Row> = {
  [K in keyof Cols as StoredName<K & string, Cols[K]> extends keyof Row
    ? ColumnCompatible<Cols[K], Row[StoredName<K & string, Cols[K]> & keyof Row]> extends true
      ? never
      : K
    : never]: {
    model: Cols[K];
    db: Row[StoredName<K & string, Cols[K]> & keyof Row];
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
