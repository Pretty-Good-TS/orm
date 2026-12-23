import type { RawBuilder } from "kysely";
import Adapter from "../query/Adapter.js";
import Derived from "../query/Derived.js";
import type { Dialect, NativeExpression } from "./kysely.js";

// `orm.polymorphic.id` in SQL (polymorphic-narrowing.md "The derivation's
// SQL, per dialect"): the target's id read out of a reference stored in one
// column, NULL for anything but the exact value the ORM writes for that
// target. Every form is a CASE whose tests come before the cast, so a
// stored value never makes a cast fail. Three rules hold on every dialect:
//
// - The id comes out in the type of the target's id column, so the
//   comparison uses that column's index: an integer for a number or bigint
//   id (Postgres' integer operators work across widths, where a `numeric`
//   would lose the index), a `uuid` for a column that says so.
// - An integer id has one spelling: no leading zero, plus sign, space or
//   negative zero.
// - A number id lies within ±(2^53 - 1), as in JavaScript.

const SAFE = String(Number.MAX_SAFE_INTEGER);
const BIGINT_MIN = "-9223372036854775808";
const BIGINT_MAX = "9223372036854775807";
const NUMBER_TEXT = "(0|-?[1-9][0-9]{0,15})";
const BIGINT_TEXT = "(0|-?[1-9][0-9]{0,18})";
const UUID_TEXT = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

type SqlTag = Parameters<NativeExpression<any, any>>[1];
/** The parse over the compiled reference column. */
type Parse = (sql: SqlTag, ref: RawBuilder<any>, args: Derived.PolymorphicIdArgs) => RawBuilder<any>;

/** The text before the id, and where the id starts (1-based, in
 * characters, as every dialect's `substr` counts). */
const prefixOf = (args: Extract<Derived.PolymorphicIdArgs, { layout: "delimited" }>) => {
  const prefix = `${args.type}${args.delimiter}`;
  return { prefix, start: [...prefix].length + 1 };
};

const postgres: Parse = (sql, ref, args) => {
  /** The id column's type, from the id as text. */
  const fromText = (when: RawBuilder<any>, text: RawBuilder<any>): RawBuilder<any> =>
    args.idKind === "number"
      ? sql`case when ${when} and ${text} ~ ${sql.lit(`^${NUMBER_TEXT}$`)} then case when ${text}::bigint between -${sql.raw(SAFE)} and ${sql.raw(SAFE)} then ${text}::bigint end end`
      : args.idKind === "bigint"
        ? sql`case when ${when} and ${text} ~ ${sql.lit(`^${BIGINT_TEXT}$`)} then case when ${text}::numeric between ${sql.raw(BIGINT_MIN)} and ${sql.raw(BIGINT_MAX)} then ${text}::bigint end end`
        : args.dbType === "uuid"
          ? sql`case when ${when} and ${text} ~ ${sql.lit(`^${UUID_TEXT}$`)} then ${text}::uuid end`
          : sql`case when ${when} then ${text} end`;
  if (args.layout === "delimited") {
    const { prefix, start } = prefixOf(args);
    return fromText(sql`starts_with(${ref}, ${prefix})`, sql`substr(${ref}, ${sql.lit(start)})`);
  }
  const onlyKeys = sql`${ref} - '{id,type}'::text[] = '{}'::jsonb`;
  const holds = (type: string) => sql`${ref} ->> 'type' = ${args.type} and jsonb_typeof(${ref} -> 'id') = ${sql.lit(type)}`;
  if (args.idKind !== "number") {
    // `- text[]` fails on a json scalar, which the first test rules out.
    const only = sql`case when ${holds("string")} then ${onlyKeys} else false end`;
    return fromText(only, sql`(${ref} ->> 'id')`);
  }
  const id = sql`(${ref} -> 'id')::numeric`;
  return sql`case when ${holds("number")} then case when ${onlyKeys} and ${id} = trunc(${id}) and abs(${id}) <= ${sql.raw(SAFE)} then ${id}::bigint end end`;
};

const sqlite: Parse = (sql, ref, args) => {
  const fromText = (when: RawBuilder<any>, text: RawBuilder<any>): RawBuilder<any> => {
    if (args.idKind === "string")
      return args.dbType === "uuid"
        ? sql`case when ${when} and ${text} glob ${sql.lit(
            [8, 4, 4, 4, 12].map((length) => "[0-9a-f]".repeat(length)).join("-"),
          )} then ${text} end`
        : sql`case when ${when} then ${text} end`;
    // A cast reads the longest number at the start and stops at the 64-bit
    // bounds, so only an id's one spelling comes back as the same text.
    const id = sql`cast(${text} as integer)`;
    const same = sql`${when} and cast(${id} as text) = ${text}`;
    return args.idKind === "bigint"
      ? sql`case when ${same} then ${id} end`
      : sql`case when ${same} and ${id} between -${sql.raw(SAFE)} and ${sql.raw(SAFE)} then ${id} end`;
  };
  if (args.layout === "delimited") {
    const { prefix, start } = prefixOf(args);
    return fromText(
      sql`substr(${ref}, 1, ${sql.lit(start - 1)}) = ${prefix}`,
      sql`substr(${ref}, ${sql.lit(start)})`,
    );
  }
  const id = sql`json_extract(${ref}, '$.id')`;
  const holds = (types: string) =>
    sql`json_type(${ref}) = 'object' and json_type(${ref}, '$.type') = 'text' and json_extract(${ref}, '$.type') = ${args.type} and json_type(${ref}, '$.id') in ${sql.raw(types)} and json_remove(${ref}, '$.id', '$.type') = '{}'`;
  // The json functions fail on text that is not JSON.
  const parse =
    args.idKind === "number"
      ? sql`case when ${holds("('integer', 'real')")} and abs(${id}) <= ${sql.raw(SAFE)} and cast(${id} as integer) = ${id} then cast(${id} as integer) end`
      : fromText(holds("('text')"), id);
  return sql`case when json_valid(${ref}) then ${parse} end`;
};

const mysql: Parse = (sql, ref, args) => {
  /** Compared byte for byte, whatever the column's collation. */
  const exact = (text: RawBuilder<any>) => sql`convert(${text} using utf8mb4) collate utf8mb4_0900_bin`;
  // `\z` is the end of the text; `$` would also match before a final line
  // break. The pattern is bound, so no string-literal escaping applies.
  const matches = (text: RawBuilder<any>, pattern: string) =>
    sql`regexp_like(${text}, ${`^${pattern}\\z`}, 'c')`;
  const fromText = (when: RawBuilder<any>, text: RawBuilder<any>): RawBuilder<any> =>
    args.idKind === "string"
      ? args.dbType === "uuid"
        ? sql`case when ${when} and ${matches(text, UUID_TEXT)} then ${text} end`
        : sql`case when ${when} then ${text} end`
      : args.idKind === "bigint"
        ? sql`case when ${when} and ${matches(text, BIGINT_TEXT)} then case when cast(${text} as decimal(20, 0)) between ${sql.raw(BIGINT_MIN)} and ${sql.raw(BIGINT_MAX)} then cast(${text} as signed) end end`
        : sql`case when ${when} and ${matches(text, NUMBER_TEXT)} then case when cast(${text} as signed) between -${sql.raw(SAFE)} and ${sql.raw(SAFE)} then cast(${text} as signed) end end`;
  if (args.layout === "delimited") {
    const { prefix, start } = prefixOf(args);
    return fromText(
      sql`${exact(sql`left(${ref}, ${sql.lit(start - 1)})`)} = ${prefix}`,
      sql`substring(${ref}, ${sql.lit(start)})`,
    );
  }
  const id = sql`json_extract(${ref}, '$.id')`;
  const holds = (types: string) =>
    sql`json_type(${ref}) = 'OBJECT' and json_length(${ref}) = 2 and json_type(json_extract(${ref}, '$.type')) = 'STRING' and ${exact(
      sql`json_unquote(json_extract(${ref}, '$.type'))`,
    )} = ${args.type} and json_type(${id}) in ${sql.raw(types)}`;
  if (args.idKind !== "number") return fromText(holds("('STRING')"), sql`json_unquote(${id})`);
  const value = sql`cast(${id} as double)`;
  return sql`case when ${holds("('INTEGER', 'UNSIGNED INTEGER', 'DOUBLE', 'DECIMAL')")} then case when abs(${value}) <= ${sql.raw(SAFE)} and floor(${value}) = ${value} then cast(${value} as signed) end end`;
};

const parses: { readonly [dialect in Dialect]: Parse } = { postgres, sqlite, mysql };

/** The binding of `orm.polymorphic.id` for a dialect. */
export const polymorphicId = (dialect: Dialect): Adapter.Derivations.Binding<NativeExpression<any, any>> =>
  Adapter.Derivations.binder<NativeExpression<any, any>>().define(
    { [Derived.ref]: Derived.polymorphicId },
    (args) => {
      // a node that crossed a JSON boundary was never checked
      const refusal = Derived.polymorphicIdRefusal(args);
      if (refusal !== undefined) throw new Adapter.Refusal(`KyselyAdapter: orm.polymorphic.id: ${refusal}`);
      return (of) => (eb, sql) => parses[dialect](sql, sql`${of(eb, sql)}`, args);
    },
  );
