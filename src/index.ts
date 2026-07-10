export { default as Model } from "./Model.js";
// The definition vocabularies — used directly, not forwarded through Model:
// `Column.Number.pipe(Column.primaryKey)`, `Association.hasMany(Target)`,
// `Preload.spec(User, ...)` / `Preload.aggregate(Target, ...)`,
// `Condition.custom(name)<Args>({ matches })` / `Condition.native(table, ...)`.
export { default as Column } from "./model/Column.js";
export { default as Association } from "./model/Association.js";
export { default as Preload } from "./model/Preload.js";
export { default as Condition } from "./model/Condition.js";
export { default as Orm } from "./Orm.js";
export type { Registry } from "./Orm.js";
export { default as Matcher } from "./query/Matcher.js";
export { default as Polymorphic } from "./query/Polymorphic.js";
// A value export (not just a type): adapter authors need `Adapter.queryTypes`.
export { default as Adapter } from "./query/Adapter.js";
export type { default as Query } from "./query/Query.js";
// Importing the library installs the Temporal GLOBAL (via temporal-polyfill
// until the minimum Node version reaches 26 — see query/Temporal.ts); apps
// just use `Temporal`, exactly as they will once it is native. Matcher
// comparison is toStringTag-based, so values from any implementation work.
import "./query/Temporal.js";
