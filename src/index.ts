export { default as Model } from "./Model.js";
// The definition vocabularies — used directly, not forwarded through Model:
// `Column.Int32.pipe(Column.primaryKey)`, `Association.hasMany(Target)`,
// `Preload.spec(User, ...)` / `Preload.aggregate(Target, ...)`,
// `Condition.custom(name)<Args>({ matches })` / `Condition.native(table, ...)`,
// `Derivation.define(name)<Args>({ input, kind, evaluate })`.
export { default as Column } from "./model/Column.js";
export { default as Association } from "./model/Association.js";
export { default as Preload } from "./model/Preload.js";
export { default as Condition } from "./model/Condition.js";
export { default as Derivation } from "./model/Derivation.js";
// The json vocabulary: `Json.canonical`, the ORM's own canonical stringify,
// for applications that write json outside the ORM and declare
// `canonicalJson` on a byte-comparing dialect.
export { default as Json } from "./query/Json.js";
export { default as Orm } from "./Orm.js";
export type { Registry } from "./Orm.js";
export { default as Matcher } from "./query/Matcher.js";
export { default as Polymorphic } from "./query/Polymorphic.js";
// A value export (not just a type): adapter authors need `Adapter.queryTypes`.
export { default as Adapter } from "./query/Adapter.js";
// A value export (not just a type) since the IR grew its first runtime
// value: `Query.scope`, the annex key on the groups scope calls emit —
// hand-written adapters and tracing read `condition[Query.scope]` cast-free.
export { default as Query } from "./query/Query.js";
// Importing the library installs the Temporal GLOBAL (via temporal-polyfill
// until the minimum Node version reaches 26 — see query/Temporal.ts); apps
// just use `Temporal`, exactly as they will once it is native. Matcher
// comparison is toStringTag-based, so values from any implementation work.
import "./query/Temporal.js";
