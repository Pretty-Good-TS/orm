import { Schema } from "effect";

// Column definitions. A column IS an effect Schema — the model property type
// is the schema's decoded Type, and database column names are the
// snake_cased property names (see Reflect.columnName). Expressive metadata
// (primary key, generated, defaults, physical db type) rides the schema's
// own annotations under "orm/"-prefixed keys, so a column never stops being
// a plain Schema: every constructor below is (or returns) a stock effect
// schema, and the combinators are identity at the type level.
//
// Metadata is CARRIED and introspectable (Column.meta, Model.columns);
// what the runtime consumes today is deliberately narrow — see Meta.
namespace Column {
  export type Any = Schema.Top;

  export type Props<Columns> = {
    [K in keyof Columns]: Schema.Schema.Type<Columns[K]>;
  };

  // ----------------------------- constructors ----------------------------
  // Explicit `typeof` annotations so declaration emit names the alias.

  export const Number: typeof Schema.Number = Schema.Number;
  export const String: typeof Schema.String = Schema.String;
  export const Boolean: typeof Schema.Boolean = Schema.Boolean;
  export const Date: typeof Schema.Date = Schema.Date;
  /** A literal-union column — the ones criteria equality narrows on. */
  export const Literal = <
    const L extends readonly (string | number | boolean)[],
  >(
    ...literals: L
  ): Schema.Literals<L> => Schema.Literals(literals);
  export const Nullable = <S extends Schema.Top>(schema: S): Schema.NullOr<S> =>
    Schema.NullOr(schema);

  // ------------------------------ metadata -------------------------------
  // Combinators pipe onto any column and attach one annotation each — they
  // merge key-by-key, so chaining stacks:
  // `id: Column.Number.pipe(Column.primaryKey, Column.generated)`.
  // Apply them OUTERMOST (after `Nullable(...)`, after checks): annotations
  // are read from the top schema node, so metadata piped onto an inner
  // schema that then gets wrapped is invisible to `Column.meta`.

  /** What a column declares beyond its value schema. All of it is
   * introspectable; consumption is explicit and narrow:
   * - `primaryKey` — asserted at definition time to sit on the `id`
   *   property, which is the identity the runtime fixes today (the query
   *   IR's include/anchor contract assumes it). Marking anything else is a
   *   loud error rather than a silently ignored declaration; honoring
   *   arbitrary primary keys is future work gated here.
   * - `generated`, `default`, `dbType` — carried for tooling (DDL, insert
   *   payload typing when writes land); nothing consumes them yet. */
  export interface Meta {
    readonly primaryKey?: true;
    readonly generated?: true;
    readonly default?: unknown;
    readonly dbType?: string;
  }

  /** Marks the identity column: `id: Column.Number.pipe(Column.primaryKey)`. */
  export const primaryKey = <S extends Schema.Top>(column: S): S["Rebuild"] =>
    column.annotate({ "orm/primaryKey": true });

  /** Marks a database-generated column (serial ids, computed columns). */
  export const generated = <S extends Schema.Top>(column: S): S["Rebuild"] =>
    column.annotate({ "orm/generated": true });

  /** Declares the column's database-side default. The value is carried as
   * data (untyped — nothing consumes it yet); use the decoded
   * representation. */
  export const defaultTo =
    (value: unknown) =>
    <S extends Schema.Top>(column: S): S["Rebuild"] =>
      column.annotate({ "orm/default": value });

  /** Names the physical column type where the schema alone is ambiguous
   * (`"uuid"` vs `"text"`, `"numeric(12,2)"`). Free-form: it is the
   * adapter's/DDL tooling's vocabulary, not the ORM's. */
  export const dbType =
    (type: string) =>
    <S extends Schema.Top>(column: S): S["Rebuild"] =>
      column.annotate({ "orm/dbType": type });

  /** Reads a column's metadata back. Scans the schema node AND its checks:
   * effect attaches `.annotate(...)` to the last check when checks exist,
   * so metadata piped before or after a `.check(...)` both surface. */
  export const meta = (column: Any): Meta => {
    const ast = column.ast as {
      readonly annotations?: { readonly [key: string]: unknown };
      readonly checks?: readonly {
        readonly annotations?: { readonly [key: string]: unknown };
      }[];
    };
    const merged: { [key: string]: unknown } = { ...ast.annotations };
    for (const check of ast.checks ?? [])
      Object.assign(merged, check.annotations);
    const out: {
      primaryKey?: true;
      generated?: true;
      default?: unknown;
      dbType?: string;
    } = {};
    if (merged["orm/primaryKey"] === true) out.primaryKey = true;
    if (merged["orm/generated"] === true) out.generated = true;
    if ("orm/default" in merged) out.default = merged["orm/default"];
    if (typeof merged["orm/dbType"] === "string")
      out.dbType = merged["orm/dbType"];
    return out;
  };
}

export default Column;
