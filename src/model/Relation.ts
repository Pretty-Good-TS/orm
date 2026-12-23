import { Effect, Option, Schema, Stream } from "effect";
import type * as Brand from "effect/Brand";
import { RecordTuple } from "record-tuple";
import Buckets from "./Buckets.js";
import type Adapter from "../query/Adapter.js";
import Column from "./Column.js";
import CustomCondition from "../query/CustomCondition.js";
import ArrayOperators from "../query/ArrayOperators.js";
import Derivation from "./Derivation.js";
import Derived from "../query/Derived.js";
import JsonPath from "./JsonPath.js";
import type JsonShape from "./JsonShape.js";
import EffectPromise from "../query/EffectPromise.js";
import StreamIterable from "../query/StreamIterable.js";
import Execute from "../query/Execute.js";
import Failure from "../query/Failure.js";
import Query from "../query/Query.js";
import Orm from "../Orm.js";
import Association from "./Association.js";
import type Collation from "../query/Collation.js";
import { relState } from "./RelationState.js";
import {
  $state,
  aggKey,
  annotationsKey,
  entriesKey,
  everyTarget,
  includeNodesOf,
  materialize,
  recordsKey,
  specsKey,
  type AnnotationEntry,
  type AnnotationSpec,
  type ResolvedAnnotation,
  type SingleIncludeValue,
  type Includes,
  type MaterializeMemo,
  type MergeIncludes,
  type RecordState,
  type RecordType,
  type ResolvedAggregate,
  type ResolvedBranch,
  type ResolvedInclude,
  type ResolvedTree,
  includeMany,
} from "./Record.js";
import type { ColumnsMatch } from "./Naming.js";
import type Payload from "./Payload.js";
import Reflect_ from "./Reflect.js";
import Write from "./Write.js";
import Scope from "./Scope.js";

// The Relation is the only query builder; statics on the model class are thin
// entry points that create one. It accumulates a plain-data Query IR — nothing
// executes inside the library; terminal methods pass the IR to the resolved
// adapter and decode the returned rows.

// Phantom carrying the type parameters, so machinery (scope narrows
// extraction) can recover them without matching the full structural type.
export const relTypes = Symbol("orm.relation.types");

// ============================ where types ================================

declare const condBrand: unique symbol;
/** A self-contained predicate value from the expression builder (runtime: an
 * IR Condition). Combinators (`Model.or`/`and`/`not`) are wrappers, never
 * chainable methods, so grouping is always explicit. */
export type WhereExpr = { readonly [condBrand]: true };

declare const opaqueCondKey: unique symbol;
/** The condition-level OPACITY brand: the matcher cannot evaluate this
 * value, so any scope whose body uses it loses DERIVED preload serving
 * (degrade to a lazy query — never approximate). `Condition.native` always
 * carries it; a `Condition.custom` without `matches` carries it statically.
 * The key is REQUIRED (phantom only — nothing at runtime) so a transparent
 * expression never satisfies an opaque overload; `where`'s opaque overloads
 * translate it into `Scope.OpaqueN` on the relation. Combinator values and
 * nested scope-expression filters can erase it — the same degrade-to-loose
 * as the native table phantom — and the runtime probe (`Matcher.supports`)
 * stays the source of truth. */
export type OpaqueWhereExpr = { readonly [opaqueCondKey]: true };

/** Combinator result (`Model.or`/`and`/`not` over condition VALUES): plain
 * WhereExpr, opaque-branded when any literal argument is — so opacity
 * survives explicit grouping. A spread of a widened array infers no tuple
 * and degrades to transparent (loose), like the native table phantom. */
export type CombinedWhere<Cs extends readonly unknown[]> = WhereExpr &
  (AnyOpaqueExpr<Cs> extends true ? OpaqueWhereExpr : {});
type AnyOpaqueExpr<Cs> = Cs extends readonly [infer H, ...infer R]
  ? H extends OpaqueWhereExpr
    ? true
    : AnyOpaqueExpr<R>
  : false;

/** What a builder's return contributes to the relation's N: the opacity
 * mark exactly when the build provably returns an opaque expression. For an
 * `any` return the conditional takes BOTH arms — the union's key set drops
 * the mark, so `any` reads as transparent (the runtime probe remains the
 * source of truth). */
export type BuildOpaqueN<R> = R extends OpaqueWhereExpr ? Scope.OpaqueN : {};

declare const nativeTableKey: unique symbol;
/** What `Condition.native` returns: a WhereExpr carrying the table it was
 * written against as a covariant phantom, so `where` can check it against
 * the relation's table (a literal mismatch fails; a generic `string`-table
 * context accepts any — the same degrade-to-loose as composed filters). The
 * phantom is REQUIRED so a plain WhereExpr never satisfies the native
 * `where` overload — the runtime dispatches on the value's brand. Always
 * opaque: nothing can evaluate a forwarded predicate in memory. */
export type NativeWhereExpr<T extends string> = WhereExpr &
  OpaqueWhereExpr & {
    readonly [nativeTableKey]: T;
  };

/** Runtime brand distinguishing a `Condition.native` value from a criteria
 * object at the `where` argument (symbol-keyed, so no column name can
 * collide; adapters and JSON both ignore it). */
export const nativeBrand = Symbol("orm.native.where");

declare const customExprKey: unique symbol;
/** What a `Condition.Custom` constructor returns: a WhereExpr branded so
 * custom-condition VALUES are accepted positionally at `where`. Plain
 * WhereExpr deliberately has no such overload — a bare combinator value
 * (`Model.or(...)`) belongs inside the builder-function form, where the
 * runtime can tell it from a criteria object. */
export type CustomWhereExpr = WhereExpr & {
  readonly [customExprKey]: true;
};

/**
 * A forwarded native predicate — the query-passthrough escape hatch: a
 * condition written directly against the REGISTERED adapter's own query
 * builder, riding inside an otherwise portable query.
 *
 *     heavy: (q) =>
 *       q.where(Condition.native("payment_methods", (eb, sql) =>
 *         sql<SqlBool>`charges_count > failed_count * ${2}`))
 *
 * The mirror image of `relation.filter`: `.filter` exports model predicates
 * INTO hand-written native queries; `native` imports native predicates INTO
 * model queries. The callback's type comes from the adapter's `queryTypes`
 * entry for the table (the kysely adapter hands it an expression builder
 * plus its `sql` template tag — raw SQL enters through the ADAPTER's
 * surface, never as a core IR kind, so it exists exactly where an adapter
 * provides it). The table is named explicitly — a scope body cannot
 * reference its own model class (the define chain precedes it), and the
 * string is checked against the relation's table at `where`, then again at
 * runtime.
 *
 * Deliberately on the UNCHECKED side of the model ↔ schema seam (DB space,
 * snake_case), like `.query` anchors. OPAQUE everywhere else: the matcher
 * reports it unsupported (derived preload serving degrades to a lazy
 * query; exact-match serving is identity-based and unaffected), and any
 * adapter without the `nativeConditions` capability refuses the query up
 * front.
 */
export const native = <T extends string>(
  table: T,
  // the table argument alone says the table; inferring from the predicate
  // too would walk every branch of its type, one of which lists all tables
  predicate: NoInfer<Adapter.NativeOf<Orm.DefaultAdapter, T>>,
): NativeWhereExpr<T> =>
  ({
    native: predicate,
    table,
    [nativeBrand]: true,
  }) as unknown as NativeWhereExpr<T>;

/** What every entry point checks of freshly added conditions, at any
 * depth: that each is a condition (`refuseMember`), and that a native
 * predicate is written for the table it filters. Native predicates execute
 * in the scope of ONE table, so one declared for a table other than the one
 * it would filter is refused (subquery/exists conditions switch scope to their own
 * table — a native inside a `some(...)` filter names the TARGET's table).
 * The type-level check at `where` catches direct use; this catches what the
 * types cannot see — natives nested through combinators or builders, where
 * the table phantom has been erased to WhereExpr. */
const assertConditions = (
  table: string,
  conditions: readonly Query.Condition[],
): void => {
  for (const c of conditions) {
    refuseMember(c);
    if ("or" in c) assertConditions(table, c.or);
    else if ("and" in c) assertConditions(table, c.and);
    else if ("not" in c) assertConditions(table, [c.not]);
    else if ("subquery" in c)
      assertConditions(c.subquery.table, c.subquery.conditions);
    else if ("exists" in c)
      assertConditions(c.exists.table, c.exists.conditions);
    else if ("native" in c && c.table !== table)
      throw new Error(
        `Condition.native("${c.table}", ...) used in a query over "${table}": a ` +
          `forwarded native predicate executes in the scope of the table it ` +
          `filters — declare it for that table.`,
      );
  }
};

// The key filters test the key's NAME against the chain-carried key sets
// (Record_.IsColumnKey, IsAssociationKey; traits.md "`.associations`"):
// an `as` clause evaluating `Inst[K]` over a parent reached from a child's
// heritage forces the parent's has-many field type and cycles (probes D2
// to D5). The rule reaches every key filter: a test of an association
// member's kind or target sits in the VALUE position, which is resolved
// per property on demand, never in the `as` clause or in an index-mapped
// union over every key. The polymorphic-ref exclusion on a column reads
// the column's own value, which is harmless.
import type { IsAssociationKey, IsColumnKey, Refuse, RefuseValue } from "./Record.js";
export type { IsColumnKey, IsAssociationKey };

// Value positions accept the untagged type (Column.Untagged): identity tags
// guard values that carry a different model's tag, and literals and plain
// numbers make no claim. Requiring the tagged type would refuse every
// literal (`where({ id: 1 })`), and no consumer can mint one.
export type ColumnValues<Inst> = {
  [K in keyof Inst as Refuse<
    Inst,
    IsColumnKey<Inst, K> extends true ? (IsPolymorphicRef<Inst[K]> extends true ? never : K) : never
  >]: RefuseValue<Inst, Column.Untagged<Inst[K]>>;
};

/** The model's column types as DECLARED, tags and brands intact: what the
 * schema seam (Naming.ColumnsMatch) compares against the DB table, since a
 * json column is known there by its reserved `orm/json` brand, which
 * `ColumnValues` strips along with identity tags. */
export type DeclaredColumns<Inst> = {
  [K in keyof Inst as Refuse<Inst, IsColumnKey<Inst, K> extends true ? K : never>]: RefuseValue<Inst, Inst[K]>;
};

/** Criteria shorthand: AND of equalities (arrays mean `in`, except on an
 * array column, where an array is the value; null means `is null`). Keys are object-literal keys against a homomorphic projection,
 * so they rename with the column definitions. */
export type Criteria<Inst> = {
  [K in keyof Inst as Refuse<
    Inst,
    IsColumnKey<Inst, K> extends true ? (IsPolymorphicRef<Inst[K]> extends true ? never : K) : never
  >]?: RefuseValue<
    Inst,
    | (IsArray<Inst[K]> extends true
        ? // one value: the list form is the ref's `in`
          CanUseArrays extends true
          ? Column.Untagged<Inst[K]>
          : ArraysRefused
        : Column.Untagged<Inst[K]> | readonly Column.Untagged<Inst[K]>[])
    | null
  >;
};

/** The criteria-door identity-tag check, intersected onto the inferred
 * criteria (`C & Criteria<Inst> & ValidTags<Inst, C>`): a value that
 * carries a tag (Column.foreignKey, define's `${Model}.id`) must share one with
 * the column it filters, so `where({ userId: someOtherModel.id })` is
 * refused at the key. Untagged values always pass. `Criteria` already
 * widened the value type, so the guard needs the source type, which only
 * the inferred `C` still holds. */
export type ValidTags<Inst, C> = {
  [K in keyof C]: K extends keyof Inst
    ? TagsAgree<Inst[K], C[K] extends readonly (infer E)[] ? E : C[K]>
    : unknown;
};

// ---- the include door's link walk (annotations.md "Conflicts") ----------

type IsAny<T> = Adapter.IsAny<T>;

/** This level's slot keys that name an existing member of the record, as
 * message strings carrying the path. Shallow: one level only. */
type RootCollisions<Inst, Tree, Path extends string> = Tree extends {
  readonly [annotationsKey]: infer A;
}
  ? {
      // An entry typed `unknown` is the `any` degrade (a pick written over
      // `any` refs): it carries no type, so it is not refused here either;
      // the runtime twin still checks it.
      [K in keyof A]: unknown extends AnnotationValueOf<A[K]>
        ? never
        : K extends keyof RecordType<Inst> | "is"
          ? `annotation "${Path}${K & string}" collides with an existing member of the record`
          : never;
    }[keyof A]
  : never;

type AnnotationValueOf<E> = E extends AnnotationEntry<infer T> ? T : never;

/** The refusal at one level: a TypeError the literal cannot satisfy when
 * this level collides, else `unknown`. `any` short-circuits. */
type RefuseLevel<Inst, Tree, Path extends string> =
  IsAny<Tree> extends true
    ? unknown
    : [RootCollisions<Inst, Tree, Path>] extends [never]
      ? unknown
      : Orm.TypeError<RootCollisions<Inst, Tree, Path>>;

/** The walk into association branches. A mapped OBJECT, so each branch is
 * evaluated only when compared (never eagerly per overload candidate), and
 * only REQUIRED keys are walked: a literal's keys are required, the wide
 * constraint's are all optional, so inference-time walks over the
 * constraint stop here instead of cycling the association graph. Two jobs
 * per level, one walk: refuse collisions, and LINK array branch values
 * element-wise onto the target's single-demand type (the branch value
 * type is a union of one demand and a tuple of demands, and a rename does
 * not reach the second element through the union's rest arm; the mapped
 * form keeps it, probed 2026-10-14). */
type LinkNested<Inst, Tree, Path extends string> = {
  readonly [K in keyof Tree & keyof Inst as {} extends Pick<Tree, K>
    ? never
    : K]: [Association.Target<Inst[K]>] extends [never]
    ? unknown
    : LinkIn<
        Association.Target<Inst[K]>,
        Inst[K] extends { readonly kind: "hasMany" | "hasManyThrough" }
          ? true
          : false,
        Tree[K],
        `${Path}${K & string}.`
      >;
};
type LinkIn<
  TI,
  Plural extends boolean,
  V,
  Path extends string,
> = V extends readonly unknown[]
  ? {
      readonly [J in keyof V]: V[J] &
        SingleIncludeValue<TI, Plural> &
        LinkAt<TI, V[J], Path>;
    }
  : LinkAt<TI, V, Path>;
/** A scoped value (`Model.scoped(expr, children)`, a bare expression) is
 * refused at its own level but NOT descended from here: its children are
 * contextually typed by Model.scoped's own target inference, and a walk
 * that inspected them from the door would resolve that call before its
 * target is inferred (probed 2026-10-14 against the rename rig). The walk
 * for those children rides Model.scoped's own `children` parameter
 * instead, the call that owns their contextual type. The key clause above
 * must not inspect the value type either, for the same reason: a
 * conditional on an unresolved value defers the whole key set. */
type LinkAt<Inst, Tree, Path extends string> = Tree extends
  | { readonly [Scope.scopedKey]: any }
  | { readonly [Scope.exprBrand]: any }
  ? RefuseLevel<Inst, Tree, Path>
  : RefuseLevel<Inst, Tree, Path> & LinkNested<Inst, Tree, Path>;

/** The third intersected constraint on every include door (`includes`,
 * `record.include`, the static, `Preload.spec`) and on `Model.scoped`'s
 * children: refuses an annotation key that names an existing record
 * member, root and nested, with the path in the message, and links array
 * branch elements for rename. Degrades to `unknown` under `any`. */
export type LinkIncludes<Inst, Tree> = LinkAt<Inst, Tree, "">;

/** The include tree one annotation pick contributes: the slot alone, each
 * key typed through projection's entry types (annotations.md). Shared by
 * `Preload.annotate` and the `annotate` verb, so the verb IS the spec. */
export type AnnotationTree<R> = {
  readonly [annotationsKey]: {
    readonly [K in keyof R]: AnnotationEntry<ProjectedValue<{}, R[K]>>;
  };
};

/** The verb's collision refusal, on the pick's RETURN type (the same
 * channel as the door's, one level up): a key naming an existing record
 * member maps to a TypeError the entry cannot satisfy, so the error lands
 * on the colliding entry's ref. An `any` entry degrades. */
export type RefusePick<Inst, R> = {
  readonly [K in keyof R]: IsAny<R[K]> extends true
    ? unknown
    : K extends keyof RecordType<Inst> | "is"
      ? Orm.TypeError<`annotation "${K & string}" collides with an existing member of the record`>
      : unknown;
};

/** Left fold of the runtime reduce (the Preload.spec MergeAll shape), so
 * the declared type IS the merge the value performs. */
export type FoldIncludes<Trees extends readonly unknown[]> =
  Trees extends readonly [infer H]
    ? H
    : Trees extends readonly [infer H, infer H2, ...infer Rest]
      ? FoldIncludes<[MergeIncludes<H, H2>, ...Rest]>
      : {};

/** The include door's array parameter: a tuple mapped element-wise onto a
 * plain tree, never a union of tree and array (the union loses rename
 * linking for array elements; annotations.md "The include door"). */
export type IncludeTrees<Inst, Trees extends readonly unknown[]> = {
  readonly [K in keyof Trees]: Trees[K] &
    Includes<Inst> &
    LinkIncludes<Inst, Trees[K]>;
};

/** The subset rule: a value passes a tagged column when every identity
 * the value MAY be is one the column carries. A value's tags come in two
 * shapes (Column.ts): the keys of a union-keyed brand, the list form of
 * `Column.foreignKey` (`Column.ListedTags`, the value is ONE of them), and
 * a brand per key, a stacked tag such as a shared primary key `id:
 * Int32.pipe(foreignKey(() => Import))` (`Column.StackedTags`, the value
 * is EVERY one of them). One stacked tag among the column's tags passes
 * the value; otherwise every listed tag must be among them. `user.id`
 * (tag `User.id`) fits a column tagged `User.id | Team.id`; that column's
 * value, which may be a `Team.id`, does not fit `User.find` or a `User.id`
 * column; a union of values claims each member's tag. An untagged value
 * makes no claim and always passes; a single tag against a single tag
 * reads as before. */
type TagsAgree<V, W> = [Column.TagOf<V>] extends [never]
  ? unknown
  : [Column.TagOf<W>] extends [never]
    ? unknown
    : [Extract<Column.StackedTags<W>, Column.TagOf<V>>] extends [never]
      ? [Column.ListedTags<W>] extends [never]
        ? TagsDisagree<V, W>
        : [Exclude<Column.ListedTags<W>, Column.TagOf<V>>] extends [never]
          ? unknown
          : TagsDisagree<V, W>
      : unknown;
type TagsDisagree<V, W> = {
  "this value carries a different identity tag (Column.foreignKey)": {
    column: Column.TagOf<V>;
    value: Column.TagOf<W>;
  };
};

/** The `find` door's identity-tag check: the argument's tags against the
 * `id` column's, by the subset rule. Intersected onto the inferred
 * argument type like `ValidTags`, so a wrong tag is refused at the call. */
export type ValidId<Inst, V> = "id" extends keyof Inst ? TagsAgree<Inst["id" & keyof Inst], V> : unknown;

// Automatic narrowing only from criteria equality/`in`, and only where the
// column type is a union of literals — that cutoff is the soundness line: DB
// string equality (collations) doesn't match TS equality; literal unions do.
// Identity tags strip first: a tagged number is not a literal union.
type IsLiteralUnion<T> = [Column.Untagged<T>] extends [
  string | number | boolean,
]
  ? string extends Column.Untagged<T>
    ? false
    : number extends Column.Untagged<T>
      ? false
      : true
  : false;

export type CriteriaNarrow<Inst, C> = {
  [K in keyof C as K extends keyof Inst
    ? NarrowsByCriteria<Inst[K]> extends true
      ? [C[K]] extends [null]
        ? never
        : K
      : never
    : never]: C[K] extends readonly (infer E)[]
    ? K extends keyof Inst
      ? IsArray<Inst[K]> extends true
        ? C[K]
        : E
      : E
    : C[K];
};
/** A literal union, or an array of one: the array's equality is its
 * elements'. */
type NarrowsByCriteria<V> =
  IsArray<V> extends true ? IsLiteralUnion<NonNullable<Column.ElementOf<V>>> : IsLiteralUnion<V>;

// Invariance anchor for ref-vs-ref comparisons: ColumnRef is otherwise all
// methods (bivariant), so without a phantom, ColumnRef<string> would be
// assignable to ColumnRef<"card" | "bank"> through contravariance and a
// wrong-typed outer reference would typecheck. A function-typed PROPERTY
// (not a method) is checked strictly in both directions.
declare const refValue: unique symbol;

// The column's PROPERTY NAME as a covariant phantom: grouping narrows
// records by their own key value, and the property name must come from the
// ref itself — an object pick's alias never supplies it (aliases have no
// other role: group keys never become result members).
declare const refName: unique symbol;

// The type-level half of the dialect capability (docs/designing/driver-dates.md):
// whether the REGISTERED adapter's dialect gives durations a total order
// (Postgres `interval`). Interval comparison needs a convention (a month as
// 30 days) that only the database provides, so a Duration column joins the
// comparison surface exactly when the registered adapter declares
// `orderableDurations`. Read once, program-wide, off `Orm.DefaultAdapter`
// like the query entry points already are.
export type CanOrderDurations = Orm.DefaultAdapter extends {
  readonly capabilities: { readonly orderableDurations: true };
}
  ? true
  : false;

// Order gate: a non-orderable duration ref carries this REQUIRED marker,
// which the `order` pick floor (SomeOrderableRef) rejects while grouping
// (SomeColumnRef, by value) does not. Present for a Duration column when
// the dialect cannot order it, and for every json column.
declare const unorderableSym: unique symbol;

// The type-level half of the json equality capability (json.md "Equality by
// dialect"): whether the REGISTERED adapter compares whole json values by
// value. Read program-wide off `Orm.DefaultAdapter` like CanOrderDurations.
export type CanCompareJson = Orm.DefaultAdapter extends {
  readonly capabilities: { readonly jsonEquality: true };
}
  ? true
  : false;

// A json column's value type carries the reserved `orm/json` brand
// (Column.Json); the ref surface reads it, never the TypeScript shape, so
// `Column.Json(Schema.String)` is not a text column.
// Asked the other way round: `KindOf` of a plain value is `never`, which
// extends everything; `"json"` extends it only when it IS the json kind.
type IsJson<V> = "json" extends Column.KindOf<V> ? true : false;

// An array column's value type carries the `orm/array` brand (Column.Array),
// asked like IsJson.
export type IsArray<V> = "array" extends Column.KindOf<V> ? true : false;

// The type-level half of a capability a plugin brings (`arrayColumns`,
// `timeDerivations`): whether the REGISTERED adapter has it, by its own
// declaration or by what its default plugins contribute
// (`Adapter.contributes`). An adapter whose types say neither way reads as
// capable: an unregistered program, or a capability typed `boolean`. The
// run time refuses each operator by name there.
export type CanUse<Name extends keyof Adapter["capabilities"]> = Orm.DefaultAdapter extends {
  readonly [Adapter.contributes]: { readonly [N in Name]: true };
}
  ? true
  : Orm.DefaultAdapter["capabilities"] extends { readonly [N in Name]?: infer Flag }
    ? // absent from a literal type infers `unknown`; false is false
      unknown extends Flag
      ? false
      : [Flag] extends [false]
        ? false
        : true
    : false;
export type CanUseArrays = CanUse<"arrayColumns">;

// The type-level half of `arrayAggregates` (`pluck` per record and per
// group), which only an adapter's own declaration can turn on. Read as
// `CanUseArrays` reads its flag.
export type CanAggregateArrays = Orm.DefaultAdapter["capabilities"] extends {
  readonly arrayAggregates?: infer Flag;
}
  ? unknown extends Flag
    ? false
    : [Flag] extends [false]
      ? false
      : true
  : false;

/** What `pluck` per record and per group returns where the registered
 * adapter cannot compute it. */
export type PluckRefused =
  Orm.TypeError<"The registered adapter does not compute an array of values per record or per group: register the kysely adapter on Postgres, or load the records and collect the values from them">;

/** What an array operator RETURNS, and an array slot of a write payload
 * takes, where the registered adapter has no array columns. */
export type ArraysRefused =
  Orm.TypeError<"The registered adapter does not support array columns: register the kysely adapter on Postgres, or declare Column.Json with an array schema">;

// The element's kind on an array ref, beside `refKind`: Postgres compares
// an array only with an array of the same element type (int2[] = int4[] is
// an error), so a comparison between refs asks for the same one.
declare const refElementKind: unique symbol;

// Present on every json ref: keeps json out of numeric and min/max picks,
// which the value type alone would admit (`string & Brand` extends string).
declare const jsonRefSym: unique symbol;
// Present on a json ref only while the registered dialect cannot compare
// json by value: group and distinct floors reject it, and the equality
// methods return the refusal below instead of a where expression.
declare const jsonGateSym: unique symbol;

// Present on a ref over a polymorphic reference column (the
// `orm/polymorphicRef` brand, Column.PolymorphicRef): the column is read
// through its association member, so the ref offers the null tests and
// nothing else, carries no column symbol (every pick floor refuses it
// with its own message), and the classifiers refuse it as a comparison
// value. A runtime symbol too: whereRefs marks the ref with it.
const polymorphicRefSym: unique symbol = Symbol(
  "orm.ref.polymorphicRef",
) as never;
type IsPolymorphicRef<V> = [NonNullable<V>] extends [
  Brand.Brand<"orm/polymorphicRef">,
]
  ? true
  : false;

// Present on a DERIVED ref (`at`): a column ref whose operand is a
// derivation over a column rather than the column itself. Accepted by
// `where` (its own methods) and `order`; every other pick floor excludes
// it this slice (derived-values.md adoption steps 3 to 5), and `RefOf`
// excludes it so a derived ref is never a comparison value.
export declare const derivedSym: unique symbol;

// The kind a ref yields, as a covariant phantom read off its value brand:
// what an application's input check sees (`InputRef`), since every
// operator and the value anchor take the UNTAGGED type.
declare const refKind: unique symbol;

/** A derived ref: the operator block of a `ColumnRef` over the output
 * column's type, nullable (an absent path is NULL) unless `Null` is
 * `never` (an array's length is NULL only when the array is), carrying the
 * derived marker REQUIRED where `ColumnRef` forbids it, so it is not a
 * `ColumnRef` (never a `RefOf` value, never a column pick) while offering
 * the same operators. No property name. `Root` is where the input was
 * rooted: a scalar-rooted derived ref carries the scalar marker too, so
 * it stays out of own-column positions the way a scalar ref does.
 * `Opaque` rides from a definition without `evaluate` into every
 * comparison's where expression. */
export type DerivedRef<
  V,
  Root extends "column" | "scalar" = "column",
  Opaque extends boolean = false,
  Kind = Column.KindOf<V>,
  Null = null,
> = {
  readonly [refValue]?: (
    value: Column.Untagged<V | Null>,
  ) => Column.Untagged<V | Null>;
  // Widened to `any` where a derived ref is matched by base type (the
  // numeric and ordered pick floors), as ColumnRef's is in RefOf.
  readonly [refKind]?: Kind;
  readonly [derivedSym]: true;
} & (Root extends "scalar"
  ? {
      readonly [scalarSym]: Query.Scalar;
      readonly [scalarValue]?: (
        value: Column.Untagged<V | Null>,
      ) => Column.Untagged<V | Null>;
    }
  : { readonly [scalarSym]?: never }) &
  RefOperators<V | Null, Opaque, Kind, Root>;

/** What an application accepts: any ref (column, derived, scalar) whose
 * kind, read off its value brand, is one of the input columns' kinds.
 * A ref with no brand to read (a count or sum scalar) passes here and is
 * checked at construction. */
export type InputRef<In> = {
  readonly [refKind]?: Column.KindOf<In>;
  eq(value: never): unknown;
};

/** Where an application's result is rooted: with its input (an `any`
 * input reads as column-rooted rather than as both). */
export type RootOf<R> = 0 extends 1 & R
  ? "column"
  : R extends { readonly [scalarSym]: Query.Scalar }
    ? "scalar"
    : "column";

export type SomeDerivedRef = { readonly [derivedSym]: true };
export type SomeOrderableDerivedRef = SomeDerivedRef & {
  readonly [unorderableSym]?: never;
};

// The refusal a gated equality method RETURNS instead of a where
// expression (Orm.TypeError, the ecosystem shape): the mistake reads where
// the expression is consumed, and hover shows the sentence. Unregistered
// programs land here too, by design: the capability is read off the
// registered adapter, and an app that has not registered its adapter type
// has not said what its database can do.
type JsonEqualityRefused =
  Orm.TypeError<"The registered adapter does not support json equality. Register your adapter type in the Registry, or declare canonicalJson: true on a dialect that stores json as text">;

/** A column reference of the same base value type, for correlated
 * comparisons (`pm.kind.eq(u.preferredKind)`) — nullability may differ on
 * either side; comparisons touching NULL data are SQL UNKNOWN. */
export type RefOf<V> =
  | ColumnRef<V, unknown, any>
  | ColumnRef<NonNullable<V>, unknown, any>
  | ColumnRef<NonNullable<V> | null, unknown, any>;

// Comparison VALUE arguments take the untagged type, like criteria values.
/** A where expression, opaque when the ref it came from is (a derived
 * ref over a definition without `evaluate`). */
type Where<Opaque extends boolean> = Opaque extends true
  ? WhereExpr & OpaqueWhereExpr
  : WhereExpr;

type Comparable<V, Opaque extends boolean = false> = {
  gt(value: Column.Untagged<V> | RefOf<V>): Where<Opaque>;
  gte(value: Column.Untagged<V> | RefOf<V>): Where<Opaque>;
  lt(value: Column.Untagged<V> | RefOf<V>): Where<Opaque>;
  lte(value: Column.Untagged<V> | RefOf<V>): Where<Opaque>;
};

// The kind family decides comparison (gt/lt, min/max) and order, read off
// the `orm/<kind>` brand the value carries (custom-columns.md "The
// type-level channel"): text, numeric, and temporal kinds compare; a
// duration compares when the dialect orders durations; json compares only
// under a declared sort key (Column.sortKey); boolean orders but offers no
// comparison, as before. A value with no kind brand is a hand-rolled
// column: a primitive keeps the primitive's order, anything else has none
// (the matcher would have nothing to compare by). A derived ref passes its
// own kind, since its value type is the leaf's plain type.
type ComparableKind = Exclude<Column.Kind, "json" | "array" | "boolean" | "duration">;
type HasSortKey<V> = [NonNullable<V>] extends [Brand.Brand<"orm/sortKey">]
  ? true
  : false;
export type IsComparable<V, Kind = Column.KindOf<V>> = [Kind] extends [never]
  ? NonNullable<V> extends number | string
    ? true
    : false
  : Kind extends ComparableKind
    ? true
    : Kind extends "duration"
      ? CanOrderDurations
      : Kind extends "json"
        ? HasSortKey<V>
        : false;
type IsOrderable<V, Kind = Column.KindOf<V>> = [Kind] extends [never]
  ? NonNullable<V> extends number | string | boolean
    ? true
    : false
  : Kind extends "boolean"
    ? true
    : IsComparable<V, Kind>;

// The equality trio every column ref offers, and its gated twin: the json
// arm takes the twin while the registered dialect cannot compare json by
// value, so `eq` returns the refusal where the where callback is consumed.
type Equality<V, Opaque extends boolean = false> = {
  eq(value: Column.Untagged<V> | RefOf<V>): Where<Opaque>;
  neq(value: Column.Untagged<V> | RefOf<V>): Where<Opaque>;
  in(values: readonly Column.Untagged<V>[]): Where<Opaque>;
};

type GatedEquality<V> = {
  eq(value: Column.Untagged<V> | RefOf<V>): JsonEqualityRefused;
  neq(value: Column.Untagged<V> | RefOf<V>): JsonEqualityRefused;
  in(values: readonly Column.Untagged<V>[]): JsonEqualityRefused;
  readonly [jsonGateSym]: true;
};

// The json sugar's types (json.md "json is json"): everything reads the
// column's schema through JsonShape, the walk the runtime mirrors on the
// AST, so a path is typed by the leaf's decoded type and kinded by its
// encoded JSON primitive, and nothing on the sugar takes a column.

/** The ref a path yields: the leaf's decoded type (the value member: an
 * optional or nullable field's absence is the ref's own null), kinded by
 * its encoded JSON primitive; a subtree is refused by type. */
type PathRef<
  N,
  Opaque extends boolean,
  Root extends "column" | "scalar" = "column",
> = N extends Schema.Top
  ? JsonShape.Leaf<N> extends "subtree"
    ? Orm.TypeError<"This path yields a json value; extracting a subtree is not supported yet, name a scalar field">
    : JsonShape.Leaf<N> extends "text" | "float64" | "boolean"
      ? DerivedRef<
          Exclude<N["Type"], null | undefined>,
          Root,
          Opaque,
          JsonShape.Leaf<N>
        >
      : Orm.TypeError<"The schema says nothing scalar at this path">
  : Orm.TypeError<"The schema says nothing scalar at this path">;

/** `Root` is `"column"` on an own json column and `"scalar"` on one reached
 * through a singular association path, where the derivation is pushed
 * inside the path's scalar select. */
type TypedAt<
  S extends Schema.Top,
  Opaque extends boolean,
  Root extends "column" | "scalar" = "column",
> = {
  /** A path into the json value, picked on a keys-only proxy typed from
   * the schema: `d.data.at((f) => f.meta.points)`. The leaf's operators
   * live on the ref this returns, never on the proxy. */
  at<N>(
    pick: (fields: JsonPath.Root<S>) => JsonPath.Token<N> | undefined,
  ): PathRef<N, Opaque, Root>;
};

/** A freeform column: any path, read as text. */
type FreeformAt<
  S extends Schema.Top,
  Opaque extends boolean,
  Root extends "column" | "scalar" = "column",
> = {
  at(
    pick: (fields: JsonPath.Root<S>) => JsonPath.AnyToken | undefined,
  ): DerivedRef<string, Root, Opaque, "text">;
};

/** The `at` door by schema shape, for both roots. */
type JsonAt<
  S extends Schema.Top,
  Opaque extends boolean,
  Root extends "column" | "scalar",
> =
  JsonShape.IsFreeform<S> extends true
    ? FreeformAt<S, Opaque, Root>
    : TypedAt<S, Opaque, Root>;

type JsonPredicates<
  S extends Schema.Top,
  Opaque extends boolean = false,
  Root extends "column" | "scalar" = "column",
> = {
  /** jsonb `@>`: the column contains the needle (json.md grain 2's quirk
   * table; the matcher mirrors Postgres). */
  contains(needle: JsonShape.Needle<S>): Where<Opaque>;
  /** jsonb `?`: a top-level key of an object, an element of a string
   * array, or the string scalar itself. */
  has(key: string): Where<Opaque>;
} & JsonAt<S, Opaque, Root>;

/** An array ref's operand in a comparison: the same decoded type and the
 * same element kind. */
type ArrayRefOf<V> = RefOf<V> & {
  readonly [refElementKind]?: Column.KindOf<Column.ElementOf<V>>;
};
/** One element as a needle: never null, which Postgres matches against
 * nothing ("holds a null element" is another question). */
type Needle<V> = NonNullable<Column.Untagged<Column.ElementOf<V>>>;

/** An array ref's containment tests as derived booleans, to select or group
 * by; NULL only for a NULL array. The public door is `Column.Array.has` and
 * its siblings. */
// Over the needle and the nullability rather than the column's value type,
// whose write-side brands would otherwise tell two comparable refs apart.
type ArrayTests<N, Null, Opaque extends boolean, Root extends "column" | "scalar"> = {
  has(element: N): ArrayTest<Null, Opaque, Root>;
  contains(elements: readonly N[]): ArrayTest<Null, Opaque, Root>;
  containedBy(elements: readonly N[]): ArrayTest<Null, Opaque, Root>;
  overlaps(elements: readonly N[]): ArrayTest<Null, Opaque, Root>;
};
type ArrayTest<Null, Opaque extends boolean, Root extends "column" | "scalar"> = DerivedRef<
  Column.Branded<boolean, "boolean">,
  Root,
  Opaque,
  "boolean",
  Null
>;

/** One element of an array inside `some`, `none` and `every`: the operators
 * of a column of the element's type. A derived ref by type, because it is
 * no column of a table: it cannot be a comparison's value. */
export type ElementRef<E> = DerivedRef<
  NonNullable<E>,
  "column",
  false,
  Column.KindOf<E>,
  Extract<E, null>
>;
type ElementFilter<V, R extends WhereExpr> = (element: ElementRef<Column.ElementOf<V>>) => R;

/** An array computed from one: every array operator again, over the
 * element's own type (as `ArrayTests`, never over the column's). */
type DerivedArrayRef<E, Root extends "column" | "scalar", Opaque extends boolean, Null> = DerivedRef<
  Column.Branded<Column.ArrayValue<E>, "array">,
  Root,
  Opaque,
  "array",
  Null
>;
type AppendedRef<V, Root extends "column" | "scalar", Opaque extends boolean> = DerivedArrayRef<
  Column.ElementOf<V>,
  Root,
  Opaque,
  Root extends "scalar" ? Extract<V, null> : never
>;
type ElementExtreme<E, Root extends "column" | "scalar", Opaque extends boolean> =
  IsComparable<NonNullable<E>> extends true
    ? DerivedRef<NonNullable<E>, Root, Opaque>
    : Orm.TypeError<"The elements of this array have no order, so there is no least or greatest one">;
type IntegerKind = "int16" | "int32" | "int64";
/** `Integers` is the kind integer elements give; floats always give
 * `float64`. */
type ElementTotal<
  E,
  Integers extends "int64" | "float64",
  Root extends "column" | "scalar",
  Opaque extends boolean,
> = [Column.KindOf<E>] extends [IntegerKind | "float32" | "float64"]
  ? DerivedRef<
      Column.Branded<number, Column.KindOf<E> extends IntegerKind ? Integers : "float64">,
      Root,
      Opaque
    >
  : Orm.TypeError<"Only an array of integers or floats has a sum and a mean">;

/** The operators of an array ref (array-columns.md "The operator surface").
 * `Root` is `"scalar"` where the array is reached through a singular
 * association path. */
type ArrayOperators<
  V,
  Opaque extends boolean,
  Root extends "column" | "scalar",
> = {
  readonly [refElementKind]?: Column.KindOf<Column.ElementOf<V>>;
  readonly [unorderableSym]: true;
} & (CanUseArrays extends true
  ? {
      readonly [ArrayOperators.tests]: ArrayTests<Needle<V>, Extract<V, null>, Opaque, Root>;
      /** The whole array: element order and count matter, and a null
       * element equals a null element. */
      eq(value: Column.Untagged<V> | ArrayRefOf<V>): Where<Opaque>;
      neq(value: Column.Untagged<V> | ArrayRefOf<V>): Where<Opaque>;
      in(values: readonly Column.Untagged<V>[]): Where<Opaque>;
      /** The array holds this element. */
      has(element: Needle<V>): Where<Opaque>;
      /** The array holds every one of these elements. */
      contains(elements: readonly Needle<V>[]): Where<Opaque>;
      /** The array holds nothing but these elements. */
      containedBy(elements: readonly Needle<V>[]): Where<Opaque>;
      /** The array holds at least one of these elements. */
      overlaps(elements: readonly Needle<V>[]): Where<Opaque>;
      /** The number of elements, null ones included; NULL only for a NULL
       * array. */
      length(): DerivedRef<
        Column.Branded<number, "int32">,
        Root,
        Opaque,
        "int32",
        Extract<V, null>
      >;
      /** The element at a zero-based index, from the end for a negative
       * one; NULL out of range. */
      at(
        index: number,
      ): DerivedRef<NonNullable<Column.ElementOf<V>>, Root, Opaque>;
      /** The array with the element added at its end. A NULL array counts as
       * an empty one; through an association, a missing row is NULL. */
      append(element: Column.Untagged<Column.ElementOf<V>>): AppendedRef<V, Root, Opaque>;
      /** The array with the elements added at its end, as `append`. */
      concat(elements: readonly Column.Untagged<Column.ElementOf<V>>[]): AppendedRef<V, Root, Opaque>;
      /** The array without the elements equal to this one (for `null`,
       * without its null elements); NULL for a NULL array. */
      remove(
        element: Column.Untagged<Column.ElementOf<V>>,
      ): DerivedArrayRef<Column.ElementOf<V>, Root, Opaque, Extract<V, null>>;
      /** The least element, null ones skipped; NULL when there is none. */
      min(): ElementExtreme<Column.ElementOf<V>, Root, Opaque>;
      /** The greatest element, null ones skipped; NULL when there is none. */
      max(): ElementExtreme<Column.ElementOf<V>, Root, Opaque>;
      /** The sum of the elements, null ones skipped; NULL when there is none. */
      sum(): ElementTotal<Column.ElementOf<V>, "int64", Root, Opaque>;
      /** The mean of the elements, null ones skipped; NULL when there is none. */
      avg(): ElementTotal<Column.ElementOf<V>, "float64", Root, Opaque>;
      /** At least one element passes the filter, or, with none given, the
       * array has an element. Never UNKNOWN: an empty and a NULL array have
       * no element. The filter compares the element with a value or with a
       * column of the row: `r.tags.some((tag) => tag.eq(r.primaryTag))`. */
      some<R extends WhereExpr>(filter: ElementFilter<V, R>): Where<Opaque> & BuildWhere<R>;
      some(): Where<Opaque>;
      /** No element passes the filter, or there is no element: the negation
       * of `some`, so an empty and a NULL array pass. */
      none<R extends WhereExpr>(filter: ElementFilter<V, R>): Where<Opaque> & BuildWhere<R>;
      none(): Where<Opaque>;
      /** No element fails the filter: an empty and a NULL array pass, and
       * an element the filter is UNKNOWN for does not fail it. */
      every<R extends WhereExpr>(filter: ElementFilter<V, R>): Where<Opaque> & BuildWhere<R>;
    }
  : {
      readonly [ArrayOperators.tests]: {
        has(element: unknown): ArraysRefused;
        contains(elements: unknown): ArraysRefused;
        containedBy(elements: unknown): ArraysRefused;
        overlaps(elements: unknown): ArraysRefused;
      };
      eq(value: unknown): ArraysRefused;
      neq(value: unknown): ArraysRefused;
      in(values: unknown): ArraysRefused;
      has(element: unknown): ArraysRefused;
      contains(elements: unknown): ArraysRefused;
      containedBy(elements: unknown): ArraysRefused;
      overlaps(elements: unknown): ArraysRefused;
      length(): ArraysRefused;
      at(index: number): ArraysRefused;
      append(element: unknown): ArraysRefused;
      concat(elements: unknown): ArraysRefused;
      remove(element: unknown): ArraysRefused;
      min(): ArraysRefused;
      max(): ArraysRefused;
      sum(): ArraysRefused;
      avg(): ArraysRefused;
      some(filter?: unknown): ArraysRefused;
      none(filter?: unknown): ArraysRefused;
      every(filter: unknown): ArraysRefused;
    });

/** A typed column reference: operators are methods, so each column type
 * determines its available operator set. Comparison operators also accept
 * another column ref of the same value type — a reference to the ENCLOSING
 * builder's columns builds a correlated condition (exactly one level out;
 * see ExistsRef). `K` carries the column's property name (see refName);
 * positions that don't need it leave the default. The optional-`never`
 * `scalarSym` key is what keeps a ScalarRef (which carries it REQUIRED)
 * out of every own-column position — structural width alone would let a
 * scalar ref satisfy this shape. */
export type ColumnRef<V, K = unknown, Kind = Column.KindOf<V>> = {
  // The anchor holds the untagged type: identity tags never participate
  // in ref-vs-ref matching (`chargesCount.gt(pm.id)` compares two number
  // columns), only base value types do. The kind phantom is widened to
  // `any` where a ref is matched by base type (`RefOf`), so an int32 ref
  // still compares against an int64 one; only an application reads it.
  readonly [refValue]?: (value: Column.Untagged<V>) => Column.Untagged<V>;
  readonly [refName]?: K;
  readonly [refKind]?: Kind;
  readonly [scalarSym]?: never;
  readonly [derivedSym]?: never;
} & RefOperators<V, false>;

/** The operator block by value type, shared by `ColumnRef` and
 * `DerivedRef`: equality (gated for json), comparison by kind family,
 * `like` on text, the json predicates on a json value, the null tests on
 * a nullable value, and the order gate marker. */
type RefOperators<
  V,
  Opaque extends boolean = false,
  Kind = Column.KindOf<V>,
  Root extends "column" | "scalar" = "column",
> =
  IsPolymorphicRef<V> extends true
    ? {
        readonly [polymorphicRefSym]: true;
        readonly [unorderableSym]: true;
      } & (null extends V
        ? { isNull(): Where<Opaque>; isNotNull(): Where<Opaque> }
        : {})
    : (IsJson<V> extends true
        ? // A json column: equality by value when the dialect has it, never
          // `like`, and a comparison only under a declared sort key.
          (CanCompareJson extends true
            ? Equality<V, Opaque>
            : GatedEquality<V>) &
            JsonPredicates<Column.JsonSchemaOf<V>, Opaque, Root> & {
              readonly [jsonRefSym]: true;
            } & (HasSortKey<V> extends true
              ? Comparable<NonNullable<V>, Opaque>
              : { readonly [unorderableSym]: true })
        : IsArray<V> extends true
          ? ArrayOperators<V, Opaque, Root>
        : Equality<V, Opaque> &
            (IsComparable<V, Kind> extends true
              ? Comparable<NonNullable<V>, Opaque>
              : {}) &
            // `like` follows the decoded type being a string: a custom column
            // whose decoded value is text (an Email) is text on both sides; one
            // whose decoded value is not (an RRule) never sees it.
            (NonNullable<V> extends string
              ? { like(pattern: string | RefOf<string>): Where<Opaque> }
              : {}) &
            // Order gate: a value with no order carries the marker `order` rejects.
            (IsOrderable<V, Kind> extends true
              ? {}
              : { readonly [unorderableSym]: true })) &
        (null extends V
          ? { isNull(): Where<Opaque>; isNotNull(): Where<Opaque> }
          : {});

/** What a group/aggregate pick must return: any OWN-column ref
 * (contravariant floor of every ColumnRef — do not use ColumnRef<any>,
 * whose conditionals collapse). Scalar refs are excluded by the
 * optional-`never` key: group keys and aggregate picks are own columns.
 * `eq` returns `unknown` here, not WhereExpr: a gated json ref's `eq`
 * returns the refusal and must still count as a column ref for `select`;
 * only the method's presence is load-bearing. */
export type SomeColumnRef = {
  eq(value: never): unknown;
  readonly [scalarSym]?: never;
  readonly [derivedSym]?: never;
};

/** The group floor: own-column refs the dialect can bucket by value. A
 * json ref under a byte-comparing dialect carries the gate marker and is
 * refused here, as it is for distinct. */
export type SomeGroupableRef = {
  eq(value: never): unknown;
  readonly [scalarSym]?: never;
  readonly [jsonGateSym]?: never;
};

/** The `order` pick floor: a column ref that is ORDERABLE — SomeColumnRef
 * plus the rejection of the non-orderable-duration marker. Grouping uses
 * the plain SomeColumnRef (durations group by value regardless of dialect);
 * only ordering is gated. */
export type SomeOrderableRef = SomeColumnRef & {
  readonly [unorderableSym]?: never;
};

/** What an `order` pick may ALSO return: any association scalar (aggregate
 * or singular-path column) — the floor of every ScalarRef. */
export type SomeScalarRef = { readonly [scalarSym]: Query.Scalar };

/** The `order` pick floor for scalars: SomeScalarRef minus the
 * non-orderable-duration marker, so a path-reached duration scalar is
 * gated exactly as its own-column form. Filter positions and `pluck` keep
 * plain SomeScalarRef. */
export type SomeOrderableScalarRef = SomeScalarRef & {
  readonly [unorderableSym]?: never;
};

/** The pick floor a SERVED aggregate-preload overload declares (Record.ts's
 * AggApi): any own-column ref whose refName phantom is K — how a handle
 * verb's pick selects the concrete Loaded overload for exactly the column
 * that was preloaded, with every other pick falling through to the lazy
 * signature. */
export type ColumnPick<K> = {
  readonly [refName]?: K;
  readonly [scalarSym]?: never;
  readonly [derivedSym]?: never;
  eq(value: never): unknown;
};

/** What a `sum`/`avg` pick must return: a number column, a number-typed
 * derived ref, or any ref whose kind phantom is a number kind (a custom
 * column over a numeric base sums as its base). Never a json column of
 * number shape. Identity tags are ignored (the anchor is untagged): a tag
 * guards assignment, not arithmetic, so `sum((pm) => pm.id)` stays legal.
 * `int64` is admitted so the spec's own `Money` over `Column.Int64.number`
 * sums; a custom column over the bigint form sums as the adapter sums
 * bigints. `numeric` (decimal text) stays out, as it is today. */
export type NumericRef = (
  | RefOf<number>
  | DerivedRef<number, "column", any, any>
  | {
      readonly [refKind]?: "int16" | "int32" | "int64" | "float32" | "float64";
      readonly [scalarSym]?: never;
      eq(value: never): unknown;
    }
) & {
  readonly [jsonRefSym]?: never;
};

/** The min/max pick: a column ref or a column-rooted derived ref whose
 * values have an order, so never a json ref (json has no order, whatever
 * shape its schema has) and never a scalar. A structural floor with one
 * anchor, so V infers from either ref family (a union of the two aliases
 * gives inference two candidates and it falls back to the constraint). */
export type OrderedColumnRef<V, Kind = unknown> =
  IsComparable<V, Kind> extends true
    ? {
        readonly [refValue]?: (value: Column.Untagged<V>) => Column.Untagged<V>;
        // The kind anchor: V infers untagged through refValue (the brand is
        // gone by the time the gate reads it), so the kind comes from the
        // ref's own phantom, the way an application reads it.
        readonly [refKind]?: Kind;
        readonly [scalarSym]?: never;
        readonly [jsonRefSym]?: never;
        eq(value: never): unknown;
      }
    : never;

// Invariance phantom for ScalarRef's value type (the refValue trick).
declare const scalarValue: unique symbol;

/** A typed association-scalar reference — `m.things.count()`,
 * `m.things.sum((t) => t.value)`, `m.detail.createdAt` (scalar.md). Usable
 * in two read positions: comparisons build scalar CONDITIONS, and the ref
 * itself is a valid `order` pick. Comparison args take `NonNullable`
 * values (a NULL scalar — empty set, missing row — fails every comparison
 * as SQL UNKNOWN); null-testing is the explicit `isNull()`/`isNotNull()`
 * pair, offered exactly when the scalar can be null (`count` never is).
 * A ref argument compares the scalar against the builder's OWN columns
 * (`m.things.sum((t) => t.value).gt(m.threshold)`) — from the subquery's
 * viewpoint that column is an enclosing-scope ref.
 *
 * Ordering (gt/lt and `order`) is gated exactly like an own column's: a
 * scalar over a DURATION reached through a singular path carries them only
 * when the dialect can order durations, and otherwise takes the same
 * `unorderableSym` marker the `order` scalar floor rejects. Equality stays
 * on every dialect. */
export type ScalarRef<T> = {
  readonly [scalarSym]: Query.Scalar;
  // Untagged anchor, like ColumnRef's.
  readonly [scalarValue]?: (value: Column.Untagged<T>) => Column.Untagged<T>;
  readonly [refKind]?: Column.KindOf<T>;
} & (IsPolymorphicRef<T> extends true
  ? {
      readonly [polymorphicRefSym]: true;
      readonly [unorderableSym]: true;
    } & (null extends T ? { isNull(): WhereExpr; isNotNull(): WhereExpr } : {})
  : (IsJson<T> extends true
      ? // A json column reached through a singular path: gated like an own
        // column, with a comparison under a declared sort key (a value, never
        // a ref: the key reads paths off the value).
        (CanCompareJson extends true
          ? Equality<NonNullable<T>>
          : GatedEquality<NonNullable<T>>) & {
          readonly [jsonRefSym]: true;
        } & JsonPredicates<Column.JsonSchemaOf<T>, false, "scalar"> &
          (HasSortKey<T> extends true
            ? {
                gt(value: Column.Untagged<NonNullable<T>>): WhereExpr;
                gte(value: Column.Untagged<NonNullable<T>>): WhereExpr;
                lt(value: Column.Untagged<NonNullable<T>>): WhereExpr;
                lte(value: Column.Untagged<NonNullable<T>>): WhereExpr;
              }
            : { readonly [unorderableSym]: true })
      : IsArray<T> extends true
        ? ArrayOperators<T, false, "scalar">
      : Equality<NonNullable<T>> &
          (IsComparable<T> extends true
            ? {
                gt(
                  value:
                    | Column.Untagged<NonNullable<T>>
                    | RefOf<NonNullable<T>>,
                ): WhereExpr;
                gte(
                  value:
                    | Column.Untagged<NonNullable<T>>
                    | RefOf<NonNullable<T>>,
                ): WhereExpr;
                lt(
                  value:
                    | Column.Untagged<NonNullable<T>>
                    | RefOf<NonNullable<T>>,
                ): WhereExpr;
                lte(
                  value:
                    | Column.Untagged<NonNullable<T>>
                    | RefOf<NonNullable<T>>,
                ): WhereExpr;
              }
            : {}) &
          (IsOrderable<T> extends true
            ? {}
            : { readonly [unorderableSym]: true })) &
      (null extends T ? { isNull(): WhereExpr; isNotNull(): WhereExpr } : {}));

/** Association members in the expression builder: existence filters.
 * `some(...)` — at least one associated row exists, optionally matching a
 * target-side filter (a scope expression, `PaymentMethod.scopes.ok`, or a
 * nested builder, `(pm) => pm.status.eq("ok")`); `none(...)` — no such row
 * (for belongsTo, a NULL foreign key counts as none). Compiles to an
 * uncorrelated semi-join (`id IN (subquery)`, see Query.Subquery); through
 * associations nest one subquery per hop. Adapters that can't compile the
 * subquery inline mount the lower-uncorrelated-subqueries plugin (`@pretty-good/orm/plugins/lower-uncorrelated-subqueries`), which
 * splits it client-side. */
/** An opaque exists filter makes the whole existence condition opaque —
 * the subquery's conditions contain it, so the matcher cannot evaluate the
 * exists either. Both filter forms flow it as CONDITIONALS on generic
 * parameters (never overload choice): a scope expression whose brand
 * carries the flag, or a nested builder provably returning an opaque
 * expression — `any` distributes both arms and reads transparent, and an
 * opaque call nested inside a combinator EXPRESSION erases the flag
 * (degrade-to-loose; the runtime probe still degrades serving). */
type ExprWhere<E> = WhereExpr &
  (Scope.ExprOpaque<E> extends true ? OpaqueWhereExpr : {});
type BuildWhere<R> = WhereExpr &
  (R extends OpaqueWhereExpr ? OpaqueWhereExpr : {});

export type ExistsRef<TI> = {
  some<E extends Scope.ExprFor<TI>>(filter: E): ExprWhere<E>;
  some<R extends WhereExpr>(filter: (refs: WhereRefs<TI>) => R): BuildWhere<R>;
  some(): WhereExpr;
  none<E extends Scope.ExprFor<TI>>(filter: E): ExprWhere<E>;
  none<R extends WhereExpr>(filter: (refs: WhereRefs<TI>) => R): BuildWhere<R>;
  none(): WhereExpr;
  /** Prisma's `every` — NO associated row fails the filter. Sugar over
   * shipped IR: `none` with the inner filter negated. Vacuous truth: no
   * associated rows passes (a belongsTo with a NULL fk passes — the
   * IS NULL arm), and a row where the filter is UNKNOWN (NULL data)
   * cannot witness against it (3VL). The filter is REQUIRED — `every()`
   * with none would be vacuously true for every record. */
  every<E extends Scope.ExprFor<TI>>(filter: E): ExprWhere<E>;
  every<R extends WhereExpr>(filter: (refs: WhereRefs<TI>) => R): BuildWhere<R>;
};

/** The `pluck` pick per record and per group: a column ref or a
 * column-rooted derived ref whose value can be an array's element, so never
 * a json or an array ref. One structural floor, as `OrderedColumnRef` is;
 * `K` is the column's property name. */
export type PluckRef<V, Kind, K = unknown> = {
  readonly [refValue]?: (value: Column.Untagged<V>) => Column.Untagged<V>;
  readonly [refName]?: K;
  readonly [refKind]?: Kind;
  readonly [scalarSym]?: never;
  readonly [jsonRefSym]?: never;
  readonly [refElementKind]?: never;
  eq(value: never): unknown;
};
/** The same pick in a preload demand, which serves by column name. */
export type PluckColumnRef<V, Kind, K> = PluckRef<V, Kind, K> & {
  readonly [derivedSym]?: never;
};

/** The arguments of one `order()` call as a tuple. */
type OrderArguments<TI, Ref> = readonly [
  pick: (refs: WhereRefs<TI>) => Ref,
  direction?: "asc" | "desc",
  options?: { readonly nulls?: "first" | "last" },
];
type PluckOrder<TI, Ref> = OrderArguments<TI, Ref> | readonly OrderArguments<TI, Ref>[];
type RowOrderRef =
  | SomeOrderableRef
  | (SomeOrderableDerivedRef & { readonly [scalarSym]?: never });
/** The picked value again, which is all distinct values can be ordered by. */
type SamePick<K> = unknown extends K
  ? SomeOrderableDerivedRef | SomeOrderableScalarRef
  : [K] extends [never]
    ? SomeOrderableDerivedRef | SomeOrderableScalarRef
    : ColumnPick<K>;

/** `pluck`'s options, at every grain. `order` takes what `order()` takes, as
 * one tuple of its arguments or a list of them; `distinct` keeps each value
 * once, and then `order` can name the picked value only. */
export type PluckOptions<TI, K, Ref = RowOrderRef> =
  | {
      readonly order?: PluckOrder<TI, Ref> | undefined;
      readonly distinct?: false | undefined;
    }
  | {
      readonly order?: PluckOrder<TI, SamePick<K>> | undefined;
      readonly distinct: true;
    };
/** `pluck`'s options on a relation: its order may also read an association,
 * and a json value the dialect cannot compare has no distinct. */
export type RelationPluckOptions<Inst, E> = E extends { readonly [jsonGateSym]: true }
  ? Extract<PluckOptions<Inst, unknown, RelationOrderRef>, { readonly distinct?: false | undefined }>
  : PluckOptions<Inst, RefNameOf<E>, RelationOrderRef>;
type RelationOrderRef = SomeOrderableRef | SomeOrderableDerivedRef | SomeOrderableScalarRef;

/** The array a `pluck` gives, as an array column's value type. */
type PluckedArray<V, Kind> = Column.Branded<
  Column.ArrayValue<Column.Branded<NonNullable<V>, Kind & Column.ScalarKind> | Extract<V, null>>,
  "array"
>;

/** What follows the pick in an association's `pluck`: the options, or a
 * filter and then the options. One signature and not two overloads, which
 * would leave a filter callback's parameter untyped. */
type PluckRest<TI, K> =
  | readonly [options?: PluckOptions<TI, K>]
  | readonly [
      filter: Scope.ExprFor<TI> | WhereBuild<TI> | undefined,
      options?: PluckOptions<TI, K>,
    ];

type PluralPluck<TI> = CanAggregateArrays extends true
  ? {
      /** The target rows' values as one array, never NULL: nulls kept, no
       * rows an empty array, in `order` and then by the value. A filter
       * goes where `sum`'s does, before the options. */
      pluck<V, Kind, K>(
        pick: (refs: WhereRefs<TI>) => PluckRef<V, Kind, K>,
        ...rest: PluckRest<TI, NoInfer<K>>
      ): ScalarRef<PluckedArray<V, Kind>>;
    }
  : {
      pluck(
        pick: (refs: WhereRefs<TI>) => unknown,
        filterOrOptions?: unknown,
        options?: unknown,
      ): PluckRefused;
    };

/** The aggregate family on a PLURAL association member (scalar.md): each
 * verb builds a per-outer-row scalar subquery over the target. The
 * optional `filter` is `some`'s — a target scope expression or a nested
 * builder (correlated refs classify identically). Picks are the house
 * key-echo selector; `sum`/`avg` constrained numeric, `min`/`max` from the
 * column's own domain. SQL null semantics: over an empty set `count()` is
 * 0 and everything else null — hence the `| null`. A plural member's
 * target COLUMNS stay a type error: no "the value" — which thing's? */
export type PluralAggregates<TI> = {
  count(filter?: Scope.ExprFor<TI> | WhereBuild<TI>): ScalarRef<number>;
  sum(
    pick: (refs: WhereRefs<TI>) => NumericRef,
    filter?: Scope.ExprFor<TI> | WhereBuild<TI>,
  ): ScalarRef<number | null>;
  avg(
    pick: (refs: WhereRefs<TI>) => NumericRef,
    filter?: Scope.ExprFor<TI> | WhereBuild<TI>,
  ): ScalarRef<number | null>;
  min<V, Kind>(
    pick: (refs: WhereRefs<TI>) => OrderedColumnRef<V, Kind>,
    filter?: Scope.ExprFor<TI> | WhereBuild<TI>,
  ): ScalarRef<Column.Untagged<NonNullable<V>> | null>;
  max<V, Kind>(
    pick: (refs: WhereRefs<TI>) => OrderedColumnRef<V, Kind>,
    filter?: Scope.ExprFor<TI> | WhereBuild<TI>,
  ): ScalarRef<Column.Untagged<NonNullable<V>> | null>;
} & PluralPluck<TI>;

type PluralAssociation = {
  readonly kind: "hasMany" | "hasManyThrough";
};

/** Singular-path refs (scalar.md): a singular member exposes the target's
 * columns one proxy level down — each a scalar over the terminal table
 * with synthesized `exists` hops — and the target's associations,
 * recursively: further singular steps deepen the path, a plural step ends
 * it in aggregates. Always `| null`: a missing row on any hop makes the
 * scalar NULL whatever the column's own nullability. The tuple depth cap
 * keeps the type space finite (the same discipline as handle chains — the
 * runtime supports longer paths; past the cap the type stops offering
 * members). `some`/`none`/`every` deliberately do NOT ride path refs —
 * nested existence composes through `some`'s nested builder. */
export type PathRefs<TI, D extends readonly unknown[]> = D["length"] extends 4
  ? {}
  : {
      [K in keyof TI as Refuse<
        TI,
        IsColumnKey<TI, K> extends true ? (IsPolymorphicRef<TI[K]> extends true ? never : K) : never
      >]: RefuseValue<TI, ScalarRef<NonNullable<TI[K]> | null>>;
    } & {
      [K in keyof TI as IsAssociationKey<TI, K> extends true ? K : never]: [
        Association.Target<TI[K]>,
      ] extends [never]
        ? PolymorphicPathRef<TI[K], D>
        : TI[K] extends PluralAssociation
          ? PluralAggregates<Association.Target<TI[K]>>
          : PathRefs<Association.Target<TI[K]>, readonly [...D, unknown]>;
    };

/** One association member's ref surface, by kind: plural members filter
 * (`some`/`none`/`every`) and aggregate; singular members filter and open
 * a path. */
type AssociationWhereRef<V, Inst, K> = [Association.Target<V>] extends [never]
  ? PolymorphicWhereRef<V>
  : V extends PluralAssociation
    ? ExistsRef<Association.Target<V>> & PluralAggregates<Association.Target<V>>
    : ExistsRef<Association.Target<V>> & PathRefs<Association.Target<V>, readonly []>;
/** A polymorphic member's ref surface (polymorphic-narrowing.md): the
 * member spans several tables, so its one method picks a target, and what
 * comes back is the ref surface a plain belongsTo to that target has. */
type PolymorphicWhereRef<V> = {
  /** The member as a belongsTo to one of its targets, for the rows whose
   * reference names that target: `b.template.is(Service).some(...)`. Not a
   * condition by itself; `.some()` asks whether the row's template is a
   * Service that exists. */
  is<C extends Association.PolyTargetClass<V>>(
    target: C,
  ): ExistsRef<InstanceType<C>> & PathRefs<InstanceType<C>, readonly []>;
};
/** The same member met along a singular path (`e.bookable.template`): the
 * path goes on through the picked target. */
type PolymorphicPathRef<V, D extends readonly unknown[]> = {
  is<C extends Association.PolyTargetClass<V>>(
    target: C,
  ): PathRefs<InstanceType<C>, readonly [...D, unknown]>;
};

/** The expression-builder callback parameter: a homomorphic column-ref
 * projection (property accesses, never strings — they rename), plus
 * existence filters, aggregates, and path refs for the association
 * members (a polymorphic member spans several tables: `is(Target)` picks
 * the one to filter by). */
export type WhereRefs<Inst> = {
  [K in keyof Inst as Refuse<Inst, IsColumnKey<Inst, K> extends true ? K : never>]: RefuseValue<
    Inst,
    ColumnRef<Inst[K], K>
  >;
} & {
  [K in keyof Inst as IsAssociationKey<Inst, K> extends true ? K : never]: AssociationWhereRef<Inst[K], Inst, K>;
};

export type WhereBuild<Inst> = (refs: WhereRefs<Inst>) => WhereExpr;

// Include-tree merging (chained includes, record.include, Preload.spec) is
// ADDITIVE — see MergeIncludes in Record.ts and mergeIncludes below.

/** The scoped native anchor a relation's `.query` hands out: the adapter's
 * `relation` member of its `queryTypes`. Error types (unregistered,
 * unknown table) pass through from `QueryEntry`. The relation's pre-applied
 * conditions cross the model ↔ schema seam UNCHECKED here — they carry the
 * same trust as executing the relation itself (`.all()`); the seam check
 * (`ColumnsMatch`) guards the filter surfaces (`adapter.filter`,
 * `relation.filter`/`.filterAs`). */
export type RelationQuery<A, T extends string> = Adapter.QueryMember<A, T, "relation">;

/** `relation.filter` / `relation.filterAs`: the adapter's composed-predicate
 * types from its `queryTypes` (`filter` / `filterAs`). Error
 * types (unregistered, unknown table) pass through from `QueryEntry`. Unlike
 * `.query`, the model ↔ schema column seam IS checked here — a filter
 * carries model-space conditions into hand-written native queries, so the
 * adapter publishes the table's read row type on the entry (`row`) and the
 * model's columns are compared against it in snake space, mirroring the
 * check `adapter.filter` applies at its argument. */
export type RelationFilter<A, T extends string, Inst> = ColumnsChecked<A, T, Inst, "filter">;

export type RelationFilterAs<A, T extends string, Inst> = ColumnsChecked<A, T, Inst, "filterAs">;

type ColumnsChecked<A, T extends string, Inst, K extends "filter" | "filterAs"> = "row" extends keyof Adapter.QueryEntry<
  A,
  T
>
  ? Adapter.QueryMember<A, T, "row"> extends infer Row
    ? [Row] extends [Adapter.MissingTable<string>]
      ? Row
      : unknown extends ColumnsMatch<DeclaredColumns<Inst>, Row>
        ? Adapter.QueryMember<A, T, K>
        : ColumnsMatch<DeclaredColumns<Inst>, Row>
    : never
  : Adapter.QueryMember<A, T, K>;

// =========================== the Relation ================================

type Result<Inst, I, N> = RecordType<Inst, I, N>;

// ============================ aggregation ================================
// aggregation.md: three grains. Whole-relation verbs (sum/avg/min/max) are
// chain-terminating like count(); groupBy alone returns BUCKETS of records
// (a client-side reshape — zero new IR); `aggregate` is the world switch to
// group rows (the `group` statement). Every grouping returns a
// RecordTuple.Map, structurally keyed via RecordTuple.deep over the pick's
// shape (bare/tuple/object).

declare const aggValue: unique symbol;
declare const havingBrand: unique symbol;

/** A self-contained aggregate comparison from a `having` builder (runtime:
 * an IR GroupHaving). Like WhereExpr, never chainable — one comparison per
 * builder call. */
export type HavingExpr = { readonly [havingBrand]: true };

type HavingEquality<T> = {
  eq(value: Column.Untagged<NonNullable<T>>): HavingExpr;
  neq(value: Column.Untagged<NonNullable<T>>): HavingExpr;
  in(values: readonly Column.Untagged<NonNullable<T>>[]): HavingExpr;
};
type HavingComparison<T> = {
  gt(value: Column.Untagged<NonNullable<T>>): HavingExpr;
  gte(value: Column.Untagged<NonNullable<T>>): HavingExpr;
  lt(value: Column.Untagged<NonNullable<T>>): HavingExpr;
  lte(value: Column.Untagged<NonNullable<T>>): HavingExpr;
};
/** An entry value inside `aggregate((g) => ({ ... }))`. */
export type AggEntry<T> = { readonly [aggValue]: (value: T) => T };

/** A typed aggregate reference: an entry value, and, through its comparison
 * methods, a `having` operand. A null aggregate (empty group's sum) fails
 * every comparison, matching SQL's UNKNOWN. */
export type AggRef<T> = AggEntry<T> & HavingEquality<T> & HavingComparison<T>;

/** `g.pluck(...)`: an entry whose value is an array, never null, with an
 * array's operators in `having`. What `length` and `at` read off it is
 * compared there and is no entry. */
export type AggArrayRef<V, Kind> = AggEntry<readonly V[]> &
  HavingEquality<readonly V[]> & {
    has(element: NonNullable<V>): HavingExpr;
    contains(elements: readonly NonNullable<V>[]): HavingExpr;
    containedBy(elements: readonly NonNullable<V>[]): HavingExpr;
    overlaps(elements: readonly NonNullable<V>[]): HavingExpr;
    length(): HavingEquality<number> & HavingComparison<number>;
    at(
      index: number,
    ): HavingEquality<V> & (IsComparable<NonNullable<V>, Kind> extends true ? HavingComparison<V> : {});
  };
type GroupPluck<Inst> = CanAggregateArrays extends true
  ? {
      /** The group's values as one array: nulls kept, in `order` and then
       * by the value. */
      pluck<V, Kind, K>(
        pick: (refs: WhereRefs<Inst>) => PluckRef<V, Kind, K>,
        options?: PluckOptions<Inst, NoInfer<K>>,
      ): AggArrayRef<V, Kind>;
    }
  : { pluck(pick: (refs: WhereRefs<Inst>) => unknown, options?: unknown): PluckRefused };

/** The aggregate builder's callback parameter. `sum`/`avg` picks are
 * constrained numeric; `min`/`max` return values FROM the column's domain
 * (`| null` for the empty group); `count` alone is never null. */
export type AggRefs<Inst> = {
  count(): AggRef<number>;
  sum(pick: (refs: WhereRefs<Inst>) => NumericRef): AggRef<number | null>;
  avg(pick: (refs: WhereRefs<Inst>) => NumericRef): AggRef<number | null>;
  min<V, Kind>(
    pick: (refs: WhereRefs<Inst>) => OrderedColumnRef<V, Kind>,
  ): AggRef<Column.Untagged<NonNullable<V>> | null>;
  max<V, Kind>(
    pick: (refs: WhereRefs<Inst>) => OrderedColumnRef<V, Kind>,
  ): AggRef<Column.Untagged<NonNullable<V>> | null>;
} & GroupPluck<Inst>;

/** What a groupBy pick may return: one column ref (bare key), a tuple of
 * refs (positional composite key), or an object of refs (the named form —
 * same-typed tuple components can transpose silently at a `get` site; the
 * object pick is for when that matters). */
export type GroupPick =
  | SomeGroupableRef
  | readonly SomeGroupableRef[]
  | { readonly [alias: string]: SomeGroupableRef };

// Group keys drop identity tags (Column.Untagged): a bucket key is a lookup
// handle, `groups.get(1)` must accept the literal, and a record's own
// (tagged) value stays assignable to the untagged key type.
type RefValueOf<R> = R extends {
  readonly [refValue]?: (value: infer V) => any;
}
  ? Column.Untagged<V>
  : never;
export type RefNameOf<R> = R extends { readonly [refName]?: infer K } ? K : never;

type LastOf<U> =
  Column.UnionToIntersection<U extends unknown ? () => U : never> extends () => infer L
    ? L
    : never;

type NarrowByKey<Inst, K, V> = { [P in K & keyof Inst]: V };

// Buckets distribute a literal key's declared union, pairing each key with
// records narrowed by their own decoded value — the criteria-narrowing
// overlay, keyed by the partition instead of a `where`. The same soundness
// cutoff applies (IsLiteralUnion): non-literal keys collapse to one uniform
// pair, no narrowing.
type BareEntries<Inst, I, N, V, K> =
  IsLiteralUnion<V> extends true
    ? V extends unknown
      ? [V, Result<Inst, I, N & NarrowByKey<Inst, K, V>>[]]
      : never
    : [V, Result<Inst, I, N>[]];

type TupleEntries<
  Inst,
  I,
  N,
  R,
  KeyAcc extends readonly unknown[] = readonly [],
  NAcc = {},
> = R extends readonly [infer H, ...infer Rest]
  ? RefValueOf<H> extends infer V
    ? IsLiteralUnion<V> extends true
      ? V extends unknown
        ? TupleEntries<
            Inst,
            I,
            N,
            Rest,
            readonly [...KeyAcc, V],
            NAcc & NarrowByKey<Inst, RefNameOf<H>, V>
          >
        : never
      : TupleEntries<Inst, I, N, Rest, readonly [...KeyAcc, V], NAcc>
    : never
  : [KeyAcc, Result<Inst, I, N & NAcc>[]];

// Object picks distribute one alias at a time (LastOf peels the key union);
// each literal component contributes its alias to the KEY and its column
// name (from the ref) to the NARROW.
type ObjectEntries<Inst, I, N, O, KeyAcc = {}, NAcc = {}> = [keyof O] extends [
  never,
]
  ? [{ [P in keyof KeyAcc]: KeyAcc[P] }, Result<Inst, I, N & NAcc>[]]
  : LastOf<keyof O> extends infer A extends keyof O
    ? RefValueOf<O[A]> extends infer V
      ? IsLiteralUnion<V> extends true
        ? V extends unknown
          ? ObjectEntries<
              Inst,
              I,
              N,
              Omit<O, A>,
              KeyAcc & { [P in A]: V },
              NAcc & NarrowByKey<Inst, RefNameOf<O[A]>, V>
            >
          : never
        : ObjectEntries<Inst, I, N, Omit<O, A>, KeyAcc & { [P in A]: V }, NAcc>
      : never
    : never;

/** The entry-pair union of the bucket form — what makes
 * `groups.get("a")` come back NARROWED (the lookup typing is
 * RecordTuple.Map's own contract; the ORM only constructs the union). */
export type BucketEntries<Inst, I, N, R> = R extends readonly unknown[]
  ? TupleEntries<Inst, I, N, R>
  : R extends SomeGroupableRef
    ? BareEntries<Inst, I, N, RefValueOf<R>, RefNameOf<R>>
    : ObjectEntries<Inst, I, N, R>;

/** The key type of the AGGREGATE form: one pair, the plain union — group
 * rows are the same shape for every key, so nothing distributes. */
export type GroupKeyOf<R> = R extends readonly unknown[]
  ? { readonly [P in keyof R]: RefValueOf<R[P]> }
  : R extends SomeGroupableRef
    ? RefValueOf<R>
    : { [A in keyof R]: RefValueOf<R[A]> };

export type AggValues<A> = {
  [K in keyof A]: A[K] extends AggEntry<infer T> ? T : never;
};

/** `groupBy(pick)` names the intent; what's asked next decides execution.
 * `.all()` — buckets of full records (the relation's ordinary select runs;
 * the ORM partitions client-side — zero new IR, includes/annotations
 * compose). `.aggregate(...)` — the world switch: rows collapse to typed
 * group rows via the `group` statement; the record verbs are absent because
 * a group row is not a record. */
export interface GroupedRelation<Inst, I, N, R> {
  all(): Orm.EffectPromise<
    RecordTuple.Map<BucketEntries<Inst, I, N, R>>,
    Orm.ReadError
  >;
  aggregate<A extends { readonly [alias: string]: AggEntry<any> }>(
    build: (g: AggRefs<Inst>) => A,
  ): AggregatedRelation<Inst, GroupKeyOf<R>, AggValues<A>>;
}

/** The collapsed world: aggregates only. `having` belongs here (never to
 * the bucket form) and chains; entries AND together. */
export interface AggregatedRelation<Inst, K, V> {
  having(
    build: (g: AggRefs<Inst>) => HavingExpr,
  ): AggregatedRelation<Inst, K, V>;
  all(): Orm.EffectPromise<RecordTuple.Map<[K, V]>, Orm.ReadError>;
}

// ============================ projection =================================
// projection.md: `select` is the world switch OUT of records — plain typed
// rows. A partial record is not a weaker record; it is not a record: the
// projected builder's surface simply lacks the record verbs (find, includes,
// record-typed all/first, updateAll/deleteAll) and scope methods. `distinct`
// exists only in the value world — with no join verb, nothing multiplies
// record rows, so record relations never need it.

/** What a `select` pick must return: an object whose values are own-column
 * refs and/or association scalars (aggregates over plural members, singular
 * paths' columns — the house key-echo selector, `order`'s pick surface).
 * Caller keys are TS properties only: they NEVER become SQL identifiers
 * (the IR aliases positionally — `$p:<index>`), so they carry no collision
 * or rename obligation. */
export type ProjectionPick = {
  readonly [key: string]: SomeColumnRef | SomeScalarRef | SomeDerivedRef;
};

// Whether a projection carries a json entry the registered dialect cannot
// compare by value (the gate marker): `distinct` returns the refusal then.
type HasGatedJson<R> = {
  [K in keyof R]: R[K] extends { readonly [jsonGateSym]: true } ? true : never;
}[keyof R] extends never
  ? false
  : true;

// ScalarRef's value type, recovered from the invariance phantom (RefValueOf's
// twin for the scalar brand).
type ScalarValueOf<E> = E extends {
  readonly [scalarValue]?: (value: infer V) => any;
}
  ? V
  : never;

/** One projected entry's result type. Own-column entries narrow by the
 * chain's `N` at the RESULT seam exactly as records do (`Result` applies
 * `N` per column): look up the ref's `refName` in `N`, fall back to the
 * ref's own `V` — a FLAT indexed read of `N` (the recursion-limiter
 * lesson), never a nested comparison. Path and scalar entries don't narrow
 * (`N` tracks the root model; their domains are their own). `(m: any) =>`
 * pick bodies degrade benignly: `any` distributes both conditional arms
 * into a wide entry — never a spurious error (unlike opacity, degradation
 * here is soundness-preserving). */
export type ProjectedValue<N, E> = E extends {
  readonly [scalarSym]: Query.Scalar;
}
  ? ScalarValueOf<E>
  : // A derived entry has no property name to narrow by: its value type.
    [RefNameOf<E>] extends [never]
    ? RefValueOf<E>
    : RefNameOf<E> extends keyof N
      ? N[RefNameOf<E> & keyof N]
      : RefValueOf<E>;

/** Projected rows: one flat homomorphic mapped type over the pick's return.
 * Entry types are FINAL at the world switch — bare `where` never
 * contributes to `N` and the projected builder has no scope methods, so
 * there is no post-`select` narrowing staleness case. */
export type ProjectedRow<N, R> = {
  readonly [K in keyof R]: ProjectedValue<N, R[K]>;
};

/** What `find` takes: the primary key's plain type (`id` — the
 * hardcoded-PK gap applies unchanged), tags and brands stripped so a
 * literal flows in; a bigint id takes a bigint, a string id a string. */
export type IdOf<Inst> = "id" extends keyof Inst
  ? Column.Untagged<Inst["id" & keyof Inst]>
  : number | string;

/** `ids()` result element: the primary key's type (`id` — the hardcoded-PK
 * gap applies unchanged), narrowed by `N` like any projected entry. */
export type IdValue<Inst, N> = "id" extends keyof N
  ? N["id" & keyof N]
  : "id" extends keyof Inst
    ? Column.Unkinded<Inst["id" & keyof Inst]>
    : number | string;

/**
 * The projected builder — the world switch out of records, following the
 * `groupBy` precedent (GroupedRelation/AggregatedRelation): leaving
 * `Relation<...>` means TS stops threading the accumulators, so this is its
 * own interface, explicitly parameterized over exactly what it consumes —
 * `Inst` (where/order picks) and `N` (entry narrowing) — and nothing else:
 *
 * - no `I`: projected queries have no includes by construction;
 * - no serving phantom and no opacity accumulation: both channels exist to
 *   drive preload serving (`ChainServed`), and projected rows never serve.
 *   Dropping them keeps the type flat and cheap — the `select`-site
 *   narrowing conditional never enters handle-assignability comparisons.
 */
export interface ProjectedRelation<Inst, N, R> {
  /** Rows-only filtering — the record world's builder and criteria forms;
   * never narrows (entry types are final at the world switch). */
  where(
    build: (refs: WhereRefs<Inst>) => WhereExpr,
  ): ProjectedRelation<Inst, N, R>;
  where(criteria: Criteria<Inst>): ProjectedRelation<Inst, N, R>;
  /** The order surface is unchanged, scalar entries included; ordering by
   * an unselected column is fine — SQL allows it. */
  order(
    pick: (
      refs: WhereRefs<Inst>,
    ) => SomeOrderableRef | SomeOrderableDerivedRef | SomeOrderableScalarRef,
    direction?: "asc" | "desc",
    options?: { readonly nulls?: "first" | "last" },
  ): ProjectedRelation<Inst, N, R>;
  limit(count: number): ProjectedRelation<Inst, N, R>;
  offset(count: number): ProjectedRelation<Inst, N, R>;
  /** SQL DISTINCT over the projected tuples (NULLs equal; json by value
   * where the dialect compares it so) — meaningful only here, so this is
   * the only place it exists. Over a projection carrying a json entry the
   * dialect cannot compare, returns the refusal instead. */
  distinct(): HasGatedJson<R> extends true
    ? Orm.TypeError<"The registered adapter does not support distinct over a json column. Register your adapter type in the Registry, or declare canonicalJson: true on a dialect that stores json as text">
    : ProjectedRelation<Inst, N, R>;
  all(): Orm.EffectPromise<ProjectedRow<N, R>[], Orm.ReadError>;
}

/** What `lock()` takes. Without options it waits for the rows and holds
 * them exclusively (`FOR UPDATE`), as ActiveRecord's `lock` does. */
export type LockOptions = {
  /** `"update"` when absent; `"share"` lets others read the rows with
   * `"share"` too. The key modes are Postgres': `"noKeyUpdate"` still lets
   * others insert rows that reference these, `"keyShare"` lets them change
   * everything but the key. MySQL takes the stronger mode for each. */
  readonly mode?: Query.RowLock["mode"];
} & (
  | {
      /** Leave out rows another transaction holds (`SKIP LOCKED`). */
      readonly skipLocked?: boolean;
      readonly noWait?: false;
    }
  | {
      readonly skipLocked?: false;
      /** Fail at once when another transaction holds a row (`NOWAIT`). */
      readonly noWait?: boolean;
    }
);

const LOCK_MODES: ReadonlySet<unknown> = new Set<Query.RowLock["mode"]>(["update", "noKeyUpdate", "share", "keyShare"]);

/** The statement's lock for the options, checked at the call. */
export const rowLock = (options: LockOptions | undefined, what: string): Query.RowLock => {
  const { mode = "update", skipLocked, noWait } = (options ?? {}) as {
    readonly mode?: Query.RowLock["mode"];
    readonly skipLocked?: boolean;
    readonly noWait?: boolean;
  };
  if (!LOCK_MODES.has(mode))
    throw new Error(`${what}: ${JSON.stringify(mode)} is no lock mode; the modes are ${[...LOCK_MODES].map((m) => `"${String(m)}"`).join(", ")}.`);
  if (skipLocked === true && noWait === true)
    throw new Error(`${what} takes skipLocked or noWait, not both: a held row is left out, or it fails the read.`);
  return { mode, ...(skipLocked === true ? { onLocked: "skip" } : noWait === true ? { onLocked: "fail" } : {}) };
};

interface RelationBase<
  Inst,
  Scopes extends Scope.AnyScopes,
  I,
  N,
  T extends string,
  Cls = unknown,
  O extends boolean = false,
> {
  /** A forwarded native predicate (`Condition.native`), checked against this
   * relation's table. Never narrows — its meaning is the adapter's. Marks
   * the relation OPAQUE (`Scope.OpaqueN` rides `N`), so a scope with this
   * body loses derived preload serving at the type level too. */
  where(
    expr: NativeWhereExpr<T>,
  ): Relation<Inst, Scopes, I, N & Scope.OpaqueN, T, Cls, O>;
  /** An OPAQUE custom condition — declared without `matches`, so the
   * matcher cannot evaluate it: marks the relation like `native` does. */
  where(
    expr: CustomWhereExpr & OpaqueWhereExpr,
  ): Relation<Inst, Scopes, I, N & Scope.OpaqueN, T, Cls, O>;
  /** A custom condition (`Condition.custom`) as a value. Never narrows —
   * its meaning lives in its definition and the adapter's binding. */
  where(expr: CustomWhereExpr): Relation<Inst, Scopes, I, N, T, Cls, O>;
  /** The builder form, generic over its RETURN so opacity rides a
   * conditional rather than overload choice: a build returning an opaque
   * expression (a native or opaque custom, possibly through
   * `Model.or`/`and`/`not` or an exists filter) marks the relation; an
   * `any`-typed body (the documented scope-body pattern annotates refs
   * `any`) distributes the conditional to a union whose intersection drops
   * the mark — degrade to TRANSPARENT, never spuriously opaque. */
  where<R extends WhereExpr>(
    build: (refs: WhereRefs<Inst>) => R,
  ): Relation<Inst, Scopes, I, N & BuildOpaqueN<R>, T, Cls, O>;
  where<const C extends Criteria<Inst>>(
    criteria: C & Criteria<Inst> & ValidTags<Inst, C>,
  ): Relation<Inst, Scopes, I, N & CriteriaNarrow<Inst, C>, T, Cls, O>;
  /** Explicit, subtype-checked narrowing escape hatch (the expression builder
   * never narrows automatically). */
  narrow<N2 extends Partial<ColumnValues<Inst>>>(): Relation<
    Inst,
    Scopes,
    I,
    N & N2,
    T,
    Cls,
    O
  >;
  // `const` keeps ARRAY demand values as tuples — a widened element-union
  // array would normalize to nothing at the type level.
  includes<const I2 extends Includes<Inst>>(
    tree: I2 & Includes<Inst> & LinkIncludes<Inst, I2>,
  ): Relation<Inst, Scopes, MergeIncludes<I, I2>, N, T, Cls, O>;
  /** One array of trees, folded left to right exactly as chained calls
   * fold (annotations.md "The include door"); no variadic form. */
  includes<const Trees extends readonly [Includes<Inst>, ...Includes<Inst>[]]>(
    trees: IncludeTrees<Inst, Trees>,
  ): Relation<Inst, Scopes, MergeIncludes<I, FoldIncludes<Trees>>, N, T, Cls, O>;
  /** Computed members beside the records, ad hoc: sugar for
   * `includes(Preload.annotate(Self, pick, options))` (annotations.md). The
   * pick surface is projection's; `enumerable` is the member's visibility
   * to plain JavaScript (per call over `Orm.config.annotations`). */
  annotate<R extends ProjectionPick>(
    pick: (refs: WhereRefs<Inst>) => R & RefusePick<Inst, R>,
    options?: { readonly enumerable?: boolean },
  ): Relation<Inst, Scopes, MergeIncludes<I, AnnotationTree<R>>, N, T, Cls, O>;
  /** Order by an own column — or by an association scalar (an aggregate
   * over a plural member, a singular path's column): the pick surface is
   * `where`'s refs. Rows with no scalar value (empty set, missing row)
   * take the dialect's NULL placement unless `nulls` says otherwise. */
  order(
    pick: (
      refs: WhereRefs<Inst>,
    ) => SomeOrderableRef | SomeOrderableDerivedRef | SomeOrderableScalarRef,
    direction?: "asc" | "desc",
    options?: { readonly nulls?: "first" | "last" },
  ): Relation<Inst, Scopes, I, N, T, Cls, true>;
  limit(count: number): Relation<Inst, Scopes, I, N, T, Cls, O>;
  /** Holds the rows this relation's reads return until the transaction
   * ends (row-locking.md): `User.lock().find(id)` inside `Orm.transaction`,
   * SQL's `SELECT ... FOR UPDATE`. Only the rows of this model's table are
   * held, not those of an include or of a table a condition reads. Refused
   * outside a transaction, and by the verbs that return no rows (`count`,
   * the aggregates, `distinct`). A later `lock` replaces an earlier one. */
  lock(options?: LockOptions): Relation<Inst, Scopes, I, N, T, Cls, O>;
  offset(count: number): Relation<Inst, Scopes, I, N, T, Cls, O>;
  /** The adapter's native surface with this relation's WHERE pre-applied —
   * `User.admins().query.update.set(...)`. Statement kinds a row filter
   * cannot scope (insert) are absent; includes/order/limit stay behind (add
   * them on the native builder). Resolves the relation's adapter, so
   * `User.on(tx).admins().query` stays inside the transaction. */
  readonly query: RelationQuery<Orm.DefaultAdapter, T>;
  /** This relation's WHERE compiled into a predicate for a hand-written
   * native query — `db.selectFrom("users").where(User.admins().filter)`.
   * Columns come out qualified with the model's table so joins stay
   * unambiguous. Pure (nothing executes, so ambient adapter resolution has
   * no transaction hazard) and seam-checked (see `RelationFilter`). */
  readonly filter: RelationFilter<Orm.DefaultAdapter, T, Inst>;
  /** The aliased form of `.filter`, for queries that bind the table under
   * another name (self-joins, aliased joins, CTEs):
   * `db.selectFrom("users as u").where(User.admins().filterAs("u"))`
   * qualifies the conditions with `u` instead of the table. */
  readonly filterAs: RelationFilterAs<Orm.DefaultAdapter, T, Inst>;
  find<V extends IdOf<Inst>>(
    id: V & ValidId<Inst, V>,
  ): Orm.EffectPromise<Result<Inst, I, N> | undefined, Orm.ReadError>;
  find<V extends IdOf<Inst>>(
    ...ids: readonly (V & ValidId<Inst, V>)[]
  ): Orm.EffectPromise<Result<Inst, I, N>[], Orm.ReadError>;
  findBy<const C extends Criteria<Inst>>(
    criteria: C & Criteria<Inst> & ValidTags<Inst, C>,
  ): Orm.EffectPromise<
    Result<Inst, I, N & CriteriaNarrow<Inst, C>> | undefined,
    Orm.ReadError
  >;
  first(): Orm.EffectPromise<Result<Inst, I, N> | undefined, Orm.ReadError>;
  first(count: number): Orm.EffectPromise<Result<Inst, I, N>[], Orm.ReadError>;
  last(): Orm.EffectPromise<Result<Inst, I, N> | undefined, Orm.ReadError>;
  last(count: number): Orm.EffectPromise<Result<Inst, I, N>[], Orm.ReadError>;
  all(): Orm.EffectPromise<Result<Inst, I, N>[], Orm.ReadError>;
  /** Every matching record, `size` at a time, in `id` order: each batch is
   * what `all()` returns for one ordinary select with `id > last`, so the
   * relation's conditions, includes and annotations apply to every batch.
   * A stream of batches for Effect code and an async iterable for `for
   * await`, lazy in both views. Leaving the loop early runs no further
   * statement. Each batch is its own statement, so rows written between
   * batches may or may not be seen. Refused on a relation that carries an
   * order, a limit or an offset (the `id` order is the cursor), and on a
   * model with no `id` column. */
  batches(options: {
    readonly size: number;
  }): Orm.StreamIterable<Result<Inst, I, N>[], Orm.ReadError>;
  count(): Orm.EffectPromise<number, Orm.Failure>;
  /** Whole-relation aggregates — chain-terminating like `count()`, with
   * SQL's semantics in every executor: over an empty relation they are null
   * (`count()` alone stays a plain number), and NULL data never
   * contributes. `sum`/`avg` picks are constrained numeric; `min`/`max`
   * return values from the column's own domain. */
  sum(
    pick: (refs: WhereRefs<Inst>) => NumericRef,
  ): Orm.EffectPromise<number | null, Orm.ReadError>;
  avg(
    pick: (refs: WhereRefs<Inst>) => NumericRef,
  ): Orm.EffectPromise<number | null, Orm.ReadError>;
  min<V, Kind>(
    pick: (refs: WhereRefs<Inst>) => OrderedColumnRef<V, Kind>,
  ): Orm.EffectPromise<Column.Untagged<NonNullable<V>> | null, Orm.ReadError>;
  max<V, Kind>(
    pick: (refs: WhereRefs<Inst>) => OrderedColumnRef<V, Kind>,
  ): Orm.EffectPromise<Column.Untagged<NonNullable<V>> | null, Orm.ReadError>;
  /** Group these — a bare, tuple, or object pick of own columns keys the
   * result (structurally: RecordTuple.deep). What's asked next decides what
   * runs: `.all()` keeps records (buckets), `.aggregate(...)` collapses. */
  groupBy<const R extends GroupPick>(
    pick: (refs: WhereRefs<Inst>) => R,
  ): GroupedRelation<Inst, I, N, R>;
  /** Projection: plain typed rows — the world switch OUT of records
   * (projection.md). The pick is the house key-echo selector over `where`'s
   * refs: own columns; singular paths expose the target's columns (one
   * scalar, chains flattened); plural paths expose aggregates only. The
   * return type IS the switch — the projected builder simply lacks the
   * record verbs and scope methods, and `distinct` exists only there. */
  select<R extends ProjectionPick>(
    pick: (refs: WhereRefs<Inst>) => R,
  ): ProjectedRelation<Inst, N, R>;
  /** One value, unwrapped — chain-terminating like `count()`: a single ref
   * (column, singular path, or aggregate), narrowed by `N` like every
   * projected entry. The option's `order` follows the relation's own. */
  pluck<E extends SomeColumnRef | SomeScalarRef | SomeDerivedRef>(
    pick: (refs: WhereRefs<Inst>) => E,
    options?: RelationPluckOptions<Inst, NoInfer<E>>,
  ): Orm.EffectPromise<ProjectedValue<N, E>[], Orm.ReadError>;
  /** `pluck` of the primary key (`id` — the hardcoded-PK gap applies here
   * unchanged). */
  ids(): Orm.EffectPromise<IdValue<Inst, N>[], Orm.ReadError>;
  exists(): Orm.EffectPromise<boolean, Orm.Failure>;
  /** Bulk update: a count back, no hooks; `onUpdate` generators join the
   * changes, and a row-aware one refuses the call unless its column is
   * supplied (writes.md §2). `N` does not constrain the changes: the
   * filter constrains reads, not writes. */
  updateAll<const C extends Payload.Changes<Inst>>(
    changes: C &
      Payload.Changes<Inst> &
      ValidTags<Inst, C> &
      Payload.BulkGenerators<Inst, C> &
      Payload.OnlyColumns<Inst, C>,
  ): Orm.EffectPromise<
    number,
    Payload.BulkError<Inst>,
    Payload.UpsertRequirements<Inst>
  >;
  deleteAll(): Orm.EffectPromise<number, Orm.Failure>;
  /** Inserts one row with this relation's equalities as defaults
   * (writes.md §2): the narrowing `N` makes those columns optional and
   * types them, every `eq` arm at the top-level AND (and-groups included,
   * or-groups never) fills a column the payload leaves out, an explicit
   * value wins. Returns the record the database holds, narrowed by the
   * payload and by `N`. */
  create<const C extends Payload.Values<Inst, N>>(
    values: C &
      Payload.Values<Inst, N> &
      ValidTags<Inst, C> &
      Payload.Only<C, keyof Payload.Values<Inst, N>> &
      Payload.RequiredReferences<Inst, C> &
      Payload.NoDoubleReference<Inst, C> &
      Payload.NestedReferences<Inst, C>,
  ): Orm.EffectPromise<
    RecordType<
      Inst,
      Payload.IncludesOf<Inst, C>,
      Payload.Narrowed<Inst, C, N, Payload.PatchOf<Inst, "create">>,
      "exact"
    >,
    Payload.CreateError<Inst> | Payload.NestedError<Inst, C>,
    Payload.CreateRequirements<Inst> | Payload.NestedRequirements<Inst, C>
  >;
  create<const C extends Payload.Values<Inst, N>>(
    values: readonly (C &
      Payload.Values<Inst, N> &
      ValidTags<Inst, C> &
      Payload.Only<C, keyof Payload.Values<Inst, N>> &
      Payload.RequiredReferences<Inst, C> &
      Payload.NoDoubleReference<Inst, C> &
      Payload.NestedReferences<Inst, C>)[],
  ): Orm.EffectPromise<
    RecordType<
      Inst,
      Payload.IncludesOf<Inst, C>,
      Payload.Narrowed<Inst, C, N, Payload.PatchOf<Inst, "create">>,
      "exact"
    >[],
    Payload.CreateError<Inst> | Payload.NestedError<Inst, C>,
    Payload.CreateRequirements<Inst> | Payload.NestedRequirements<Inst, C>
  >;
  /** Bulk insert with the relation's equalities as defaults: a count
   * back, no hooks, generation per row; `{ onConflict: "skip" }` leaves
   * rows already present alone (writes.md §2). */
  insertAll<const C extends Payload.RowValues<Inst, N>>(
    rows: readonly (C &
      Payload.RowValues<Inst, N> &
      ValidTags<Inst, C> &
      Payload.OnlyColumns<Inst, C>)[],
    options?: Payload.InsertAllOptions,
  ): Orm.EffectPromise<
    number,
    Payload.BulkError<Inst>,
    Payload.UpsertRequirements<Inst>
  >;
  /** Insert-or-update (writes.md §2): `conflict` picks the target columns
   * (the primary key when omitted, where the dialect names targets, so
   * the payload must then carry the id), `update` picks which supplied
   * columns the conflict branch writes (default: every supplied column
   * except the target, insert-only generated and immutable ones;
   * `onUpdate` generators always join). No hooks; the row comes back
   * through `returning`, typed as declared and never narrowed by the
   * payload: on the conflict branch only the update set is written, so
   * the row the database holds is not knowable from the literal. Three
   * overloads by the options' shape (none, update only, with a conflict
   * target); the pick checks ride the return type as type-level refusals
   * (Payload.UpsertResult). The payload is `RowValues` (columns only, no
   * slots), as on every slot-less door. */
  upsert<const C extends Payload.RowValues<Inst, N>>(
    values: C &
      Payload.RowValues<Inst, N> &
      ValidTags<Inst, C> &
      Payload.OnlyColumns<Inst, C> &
      Payload.BulkGenerators<Inst, C> &
      Payload.IdRequired<C>,
  ): Orm.EffectPromise<
    RecordType<
      Inst,
      {},
      Payload.UpsertNarrowed<Inst, C, N, Payload.NoPick, Payload.NoPick>,
      "exact"
    >,
    Payload.UpsertError<Inst>,
    Payload.UpsertRequirements<Inst>
  >;
  upsert<
    const C extends Payload.RowValues<Inst, N>,
    U extends Payload.Picks | Payload.NoPick,
  >(
    values: C &
      Payload.RowValues<Inst, N> &
      ValidTags<Inst, C> &
      Payload.OnlyColumns<Inst, C> &
      Payload.BulkGenerators<Inst, C> &
      Payload.IdRequired<C>,
    options: Payload.UpdateOnlyOptions<Inst, U>,
  ): Payload.UpsertResult<
    Inst,
    C,
    Payload.NoPick,
    U,
    RecordType<
      Inst,
      {},
      Payload.UpsertNarrowed<Inst, C, N, Payload.NoPick, U>,
      "exact"
    >,
    Payload.UpsertError<Inst>,
    Payload.UpsertRequirements<Inst>
  >;
  upsert<
    const C extends Payload.RowValues<Inst, N>,
    T extends Payload.Picks | Payload.NoPick,
    U extends Payload.Picks | Payload.NoPick = Payload.NoPick,
  >(
    values: C &
      Payload.RowValues<Inst, N> &
      ValidTags<Inst, C> &
      Payload.OnlyColumns<Inst, C> &
      Payload.BulkGenerators<Inst, C>,
    options: Payload.ConflictOptions<Inst, T, U>,
  ): Payload.UpsertResult<
    Inst,
    C,
    T,
    U,
    RecordType<Inst, {}, Payload.UpsertNarrowed<Inst, C, N, T, U>, "exact">,
    Payload.UpsertError<Inst>,
    Payload.UpsertRequirements<Inst>
  >;
  /** The bulk form of `upsert`: a count back, same options. */
  upsertAll<const C extends Payload.RowValues<Inst, N>>(
    rows: readonly (C &
      Payload.RowValues<Inst, N> &
      ValidTags<Inst, C> &
      Payload.OnlyColumns<Inst, C> &
      Payload.BulkGenerators<Inst, C>)[] &
      Payload.IdRequired<C>,
  ): Orm.EffectPromise<
    number,
    Payload.BulkError<Inst>,
    Payload.UpsertRequirements<Inst>
  >;
  upsertAll<
    const C extends Payload.RowValues<Inst, N>,
    U extends Payload.Picks | Payload.NoPick,
  >(
    rows: readonly (C &
      Payload.RowValues<Inst, N> &
      ValidTags<Inst, C> &
      Payload.OnlyColumns<Inst, C> &
      Payload.BulkGenerators<Inst, C>)[] &
      Payload.IdRequired<C>,
    options: Payload.UpdateOnlyOptions<Inst, U>,
  ): Payload.UpsertResult<
    Inst,
    C,
    Payload.NoPick,
    U,
    number,
    Payload.BulkError<Inst>,
    Payload.UpsertRequirements<Inst>
  >;
  upsertAll<
    const C extends Payload.RowValues<Inst, N>,
    T extends Payload.Picks | Payload.NoPick,
    U extends Payload.Picks | Payload.NoPick = Payload.NoPick,
  >(
    rows: readonly (C &
      Payload.RowValues<Inst, N> &
      ValidTags<Inst, C> &
      Payload.OnlyColumns<Inst, C> &
      Payload.BulkGenerators<Inst, C>)[],
    options: Payload.ConflictOptions<Inst, T, U>,
  ): Payload.UpsertResult<
    Inst,
    C,
    T,
    U,
    number,
    Payload.BulkError<Inst>,
    Payload.UpsertRequirements<Inst>
  >;
  findOrCreateBy<
    const K extends Payload.FindCriteria<Inst>,
    const X extends Partial<Payload.RowValues<Inst, N>> = {},
  >(
    criteria: K &
      Payload.FindCriteria<Inst> &
      ValidTags<Inst, K> &
      Payload.OnlyColumns<Inst, K> &
      Payload.Covers<Inst, N, K, X>,
    extra?: X &
      Partial<Payload.RowValues<Inst, N>> &
      ValidTags<Inst, X> &
      Payload.OnlyColumns<Inst, X>,
  ): Orm.EffectPromise<
    RecordType<Inst, {}, Payload.Narrowed<Inst, K, N>, "exact">,
    Payload.CreateError<Inst>,
    Payload.CreateRequirements<Inst>
  >;
}

export type Relation<
  Inst,
  Scopes extends Scope.AnyScopes,
  I = {},
  N = {},
  T extends string = Adapter.UnknownTable,
  Cls = unknown,
  /** Whether `order` was called: what makes a relation given to
   * `Association.hasOne` a first-row target (has-one-relation-target.md). */
  O extends boolean = false,
> = { readonly [relTypes]?: { inst: Inst; i: I; n: N; table: T; cls: Cls; ordered: O } } & {
  [K in keyof Scopes]: (...args: Scope.Params<Scopes[K]>) => Relation<
    Inst,
    Scopes,
    I,
    // Composition carries opacity: a body calling an opaque scope is opaque.
    N & Scope.NarrowsOf<Scopes[K]> & Scope.OpaqueNOf<Scopes[K]>,
    T,
    Cls,
    O
  >;
} & RelationBase<Inst, Scopes, I, N, T, Cls, O>;

// ==================== the filter-shaped scope body =======================
// forwarded-scopes.md, "the filter-shaped body type": scope bodies receive
// this instead of the full Relation, so the states the conditions-only
// contract refuses are unwritable at authoring time. ADVISORY by design —
// the runtime hands the same full relation object in; the type is a mask,
// and `(q: any) =>` bodies (a documented pattern) satisfy anything, so the
// first-application probe stays the source of truth.

interface FilterRelationBase<
  Inst,
  Scopes extends Scope.AnyScopes,
  N,
  T extends string,
> {
  /** `where`'s FULL overload set rides along — scope bodies are the
   * documented home of `Condition.native`, and opacity/narrowing accumulate
   * exactly as on Relation (the return phantom is what `BodyNarrow` /
   * `OpaqueOf` read). */
  where(
    expr: NativeWhereExpr<T>,
  ): FilterRelation<Inst, Scopes, N & Scope.OpaqueN, T>;
  where(
    expr: CustomWhereExpr & OpaqueWhereExpr,
  ): FilterRelation<Inst, Scopes, N & Scope.OpaqueN, T>;
  where(expr: CustomWhereExpr): FilterRelation<Inst, Scopes, N, T>;
  where<R extends WhereExpr>(
    build: (refs: WhereRefs<Inst>) => R,
  ): FilterRelation<Inst, Scopes, N & BuildOpaqueN<R>, T>;
  where<const C extends Criteria<Inst>>(
    criteria: C & Criteria<Inst> & ValidTags<Inst, C>,
  ): FilterRelation<Inst, Scopes, N & CriteriaNarrow<Inst, C>, T>;
  narrow<N2 extends Partial<ColumnValues<Inst>>>(): FilterRelation<
    Inst,
    Scopes,
    N & N2,
    T
  >;
}

/**
 * What a scope body receives: filtering only — `where` (every arm),
 * `narrow`, and the earlier-block scope methods (the scope-block rule is
 * unchanged). Everything that isn't filtering is absent: order/limit/
 * offset/includes, the terminals, the writes, and the native anchors — a
 * body calling `deleteAll()` is exactly as much not-a-filter as one calling
 * `order()`. A parallel recursive interface, never a `Pick` of `Relation`
 * (the GroupedRelation/ProjectedRelation precedent): the scope methods must
 * RETURN the filter shape too, or `q.scope1().order(...)` reintroduces
 * order one call deep. Parameterized over exactly what it consumes — `Inst`
 * (columns), `Scopes` (composition), `N` (narrowing + opacity
 * accumulation), `T` (the native `where` overload's table check); no `I` —
 * bodies cannot include. The `relTypes` phantom rides in BOTH directions:
 * `Scope.DefInst` reads the PARAMETER's, `BodyNarrow`/`OpaqueOf` the
 * RETURN's — drop either and tagging breaks silently.
 */
export type FilterRelation<
  Inst,
  Scopes extends Scope.AnyScopes,
  N = {},
  T extends string = Adapter.UnknownTable,
> = { readonly [relTypes]?: { inst: Inst; n: N; table: T } } & {
  [K in keyof Scopes]: (
    ...args: Scope.Params<Scopes[K]>
  ) => FilterRelation<
    Inst,
    Scopes,
    N & Scope.NarrowsOf<Scopes[K]> & Scope.OpaqueNOf<Scopes[K]>,
    T
  >;
} & FilterRelationBase<Inst, Scopes, N, T>;

/** The relation's table name as a type-level literal (from the phantom) —
 * what lets an adapter type a composed filter against its own schema.
 * `string` when the relation was built in a generic context; `never` when the
 * value is not a relation at all. */
export type TableOf<R> = R extends { readonly [relTypes]?: infer P }
  ? P extends { table: infer T extends string }
    ? T
    : never
  : never;

/** The relation's instance type (from the phantom) — lets an adapter check
 * the model's columns against its own schema at a composition site. */
export type InstOf<R> = R extends { readonly [relTypes]?: infer P }
  ? P extends { inst: infer Inst }
    ? Inst
    : never
  : never;

// ============================== runtime ==================================


export type State = {
  readonly model: any;
  readonly adapter: Adapter | undefined;
  readonly conditions: readonly Query.Condition[];
  readonly order: readonly Query.OrderEntry[];
  readonly limit: number | undefined;
  readonly offset: number | undefined;
  readonly lock: Query.RowLock | undefined;
  /** The raw, unresolved include spec (values may hold scope expressions). */
  readonly includes: { readonly [key: string]: unknown };
};

/** Package-internal reader for adapters composing with a relation's built-up
 * IR (e.g. the kysely adapter's `filter`). Not part of the public entry —
 * the IR itself is the public contract, not this accessor. */
export const stateOf = (relation: unknown): State | undefined =>
  (relation as any)?.[relState];

const columnSym = Symbol("orm.columnRef");
const propSym = Symbol("orm.columnRef.prop");
const scopeSym = Symbol("orm.columnRef.scope");
/** A DERIVED ref's operand (`at`): never beside columnSym, so every pick
 * that requires a column ref refuses it by name, and `order` reads it. */
const operandSym = Symbol("orm.derivedRef.operand");
/** On every ref: the kind it yields (undefined when undeclared), the
 * column it decodes and encodes through (undefined for count/sum/avg
 * scalars), and the outer-reference classifier its comparisons use. What
 * `applyDerivation` reads, so a derived ref inherits its input's root and
 * rules without re-deriving them. */
const refKindSym = Symbol("orm.ref.kind");
const refSchemaSym = Symbol("orm.ref.schema");
const outerRefSym = Symbol("orm.ref.outerRef");
// Also the ScalarRef type's REQUIRED brand key (a scalar ref carries the
// built Query.Scalar under it; own-column positions carry it `?: never`).
const scalarSym = Symbol("orm.scalarRef");

/** On every association member's ref surface: how the member is written, for
 * the refusal of a member used where a condition belongs. */
const memberSym = Symbol("orm.memberRef");

/** An association member (`b.template`, `b.template.is(Service)`) is not a
 * condition. Untyped code that returns one from a builder is refused by
 * name; it would otherwise travel as an empty condition. */
const refuseMember = (value: unknown): void => {
  if (value === null || typeof value !== "object") return;
  const member = (value as { readonly [memberSym]?: string })[memberSym];
  if (member !== undefined)
    throw new Error(
      `${member} is a member of the model, not a condition; ask about its rows with ` +
        `.some(), .none() or .every(...).`,
    );
};

/** Identity of one expression-builder invocation: which scope a ref came
 * from, and the table outer references to it are qualified with. */
type RefScope = { readonly token: object; readonly table: string };

// -------------------------- existence filters ----------------------------

/** The target-side filter of some/none, as subquery conditions: a scope
 * expression evaluates through the target's scope definitions (same
 * machinery as scoped preloads — or/and trees welcome), a function is a
 * nested expression builder over the target. The nested builder's PARENT is
 * the enclosing builder's scope, so refs closed over from there become
 * correlated conditions. */
const existsFilterConditions = (
  target: any,
  filter: unknown,
  parent: RefScope,
): Query.Condition[] => {
  if (filter === undefined) return [];
  if (Scope.isExpr(filter)) {
    const condition = dnfCondition(target, Scope.dnfOf(filter));
    return condition === undefined ? [] : [condition];
  }
  if (typeof filter === "function") {
    const condition = (filter as (refs: any) => Query.Condition)(whereRefs(target, parent));
    refuseMember(condition);
    return [condition];
  }
  throw new Error(
    `some/none take a scope expression (Model.scopes.x) or a builder ` +
      `callback, got ${JSON.stringify(filter)}.`,
  );
};

/** One association member of a path, as the ref builders read it. A
 * polymorphic member is a step only once it is narrowed to a target
 * (`b.template.is(Service)`); from there it is the belongsTo to that
 * target, for the rows whose reference names it. */
type PathStep =
  | {
      readonly source: any;
      readonly key: string;
      readonly association: Association.Targeted;
      readonly narrowed?: undefined;
    }
  | {
      readonly source: any;
      readonly key: string;
      readonly association: Association.PolymorphicBelongsTo<any>;
      readonly narrowed: Reflect_.NarrowedRouting;
    };

/** The step's target class; undefined while a code-split target is in flight. */
const stepTarget = (step: PathStep): any =>
  step.narrowed === undefined ? Association.syncTarget(step.association) : step.narrowed.target;

/** The target's id as the step's own row holds it, for the two kinds that
 * have one: a belongsTo's key column, and a narrowed polymorphic member's
 * id column or the id parsed out of its reference. */
const referenceOperand = (step: PathStep): Query.LocalOperand =>
  step.narrowed?.reference ?? {
    column: Reflect_.belongsToForeignKey(step.source, step.key, step.association as Association.BelongsTo<any>),
  };

/** `column = <reference>`, read inside a subquery, where the reference is
 * on the row of the enclosing scope over `table`. */
const equalsOuter = (column: string, reference: Query.LocalOperand, table: string): Query.Condition =>
  "column" in reference
    ? { operand: { column }, op: "eq", outerColumn: reference.column, outerTable: table }
    : { operand: { column }, op: "eq", outer: { table, operand: reference } };

const isNull = (operand: Query.LocalOperand): Query.Condition => ({ operand, op: "isNull", value: null });

/** A path as it is written, for messages. */
const pathOf = (steps: readonly PathStep[]): string =>
  steps
    .map((step) => (step.narrowed === undefined ? step.key : `${step.key}.is(${step.narrowed.type})`))
    .join(".");

/** Whether any condition (at any depth) references the given enclosing
 * table — the correlated-vs-uncorrelated fork for some/none emission. */
const hasOuterRefs = (
  conditions: readonly Query.Condition[],
  table: string,
): boolean =>
  conditions.some((c) =>
    "or" in c
      ? hasOuterRefs(c.or, table)
      : "and" in c
        ? hasOuterRefs(c.and, table)
        : "not" in c
          ? hasOuterRefs([c.not], table)
          : "exists" in c
            ? hasOuterRefs(c.exists.conditions, table)
            : "subquery" in c
              ? hasOuterRefs(c.subquery.conditions, table)
              : "outer" in c
                ? c.outer.table === table
                : "outerColumn" in c && c.outerTable === table,
  );

/** Runtime of ExistsRef: builds the semi-join condition from the
 * association's routing — the same foreign-key resolution handles use.
 * Synchronous by design (conditions are plain data): code-split targets must
 * have settled, like the native-anchor path. UNCORRELATED filters emit the
 * `subquery` (IN) form, which every adapter can run (a lowering plugin splits it);
 * filters referencing the enclosing builder's columns emit the correlated
 * `exists` form, which adapters must execute themselves. A narrowed
 * polymorphic member filters as the belongsTo it stands for, with the
 * condition that the row names this target beside it. */
const existsRef = (step: PathStep, scope: RefScope) => {
  const { source: model, key, narrowed } = step;
  const member = narrowed === undefined ? `"${key}"` : `"${key}".is(${narrowed.type})`;
  const build = (
    filter: unknown,
    negateInner: boolean,
    verb: string,
  ): Query.Condition => {
    const ownerName = Reflect_.of(model).name;
    const target = stepTarget(step);
    if (!target)
      throw new Reflect_.UnresolvedTarget(
        `"${key}".${verb} on ${ownerName}: the association's code-split target ` +
          `has not resolved yet — await any query touching it once, then ` +
          `filter.`,
      );
    const targetMeta = Reflect_.of(target);
    const raw = existsFilterConditions(target, filter, scope);
    // `every` rides through here as none-of-the-negation: a filter that
    // contributes no conditions matches EVERYTHING, so its negation matches
    // nothing — the always-false `in []` keeps `every`'s vacuous truth
    // (`none(false)` holds for every record) without a TRUE literal.
    const inner: Query.Condition[] = !negateInner
      ? raw
      : raw.length === 0
        ? [{ operand: { column: "id" }, op: "in", value: [] }]
        : [{ not: raw.length === 1 ? raw[0]! : { and: raw } }];
    const correlated = hasOuterRefs(inner, scope.table);
    // The IR carries no aliases, so a correlated reference to a table that
    // appears again inside the subquery chain would resolve to the INNER
    // occurrence in SQL (innermost scope wins) — silently wrong. Refuse.
    const chainTables = (...joins: readonly any[]) => [
      targetMeta.table,
      ...joins.map((join) => Reflect_.of(join).table),
    ];
    const refuseShadow = (...joins: readonly any[]) => {
      if (correlated && chainTables(...joins).includes(scope.table))
        throw new Error(
          `${member}.${verb} on ${ownerName}: a correlated reference to ` +
            `"${scope.table}" would be shadowed — the same table appears ` +
            `inside the subquery, and the IR carries no aliases to ` +
            `disambiguate. Use the native anchor for self-referential ` +
            `correlation.`,
        );
    };
    if (step.narrowed !== undefined || step.association.kind === "belongsTo") {
      const reference = referenceOperand(step);
      if (correlated) refuseShadow();
      const names: Query.Condition = correlated
        ? {
            exists: {
              model: targetMeta.name,
              table: targetMeta.table,
              conditions: [equalsOuter("id", reference, scope.table), ...inner],
            },
          }
        : {
            operand: reference,
            op: "in",
            subquery: {
              model: targetMeta.name,
              table: targetMeta.table,
              select: "id",
              conditions: inner,
            },
          };
      // The type column is on this builder's own row, so its condition
      // stays outside the subquery, which keeps the semi-join uncorrelated.
      if (narrowed === undefined) return names;
      if (narrowed.typeColumn !== undefined) return { and: [namesTarget(narrowed.typeColumn, narrowed.type), names] };
      // A reference in one column: the parse is NULL for another target as
      // for no reference, and `NULL IN (...)` is UNKNOWN, so the second
      // condition makes "names another target" false, as the type column
      // does on a pair. `not(some())` then keeps those rows on every
      // layout. `none` spells the NULL out itself, and `exists` is never
      // UNKNOWN.
      return verb === "some" && !correlated
        ? { and: [names, { or: [{ not: isNull(reference) }, isNull({ column: narrowed.refColumn! })] }] }
        : names;
    }
    const association = step.association;
    if (
      association.kind === "hasManyThrough" ||
      association.kind === "hasOneThrough"
    ) {
      const hopClasses = Association.syncHops(association);
      if (!hopClasses)
        throw new Reflect_.UnresolvedTarget(
          `"${key}".${verb} on ${ownerName}: a code-split join model on the ` +
            `association's path has not resolved yet — await any query ` +
            `touching the association once, then filter.`,
        );
      const hops = Reflect_.throughHops(
        model,
        key,
        association,
        hopClasses,
        target,
      );
      if (correlated) {
        // Every hop becomes an exists level. The inner filter's outer refs
        // skip every hop and name the owner's table directly, and each
        // hop's entry ref names its immediate parent (SQL scoping resolves
        // through every enclosing level; the matcher's scope stack mirrors
        // it) — so the owner's table must not reappear anywhere in the
        // chain, and no two ADJACENT levels may bind the same table.
        refuseShadow(...hops.map((hop) => hop.cls));
        const levels = [scope.table, ...hops.map((hop) => hop.table)];
        if (levels.some((table, index) => table === levels[index + 1]))
          throw new Error(
            `"${key}".${verb} on ${ownerName}: adjacent hops of this path bind ` +
              `the same table, so the entry reference between them would be ` +
              `shadowed — the IR carries no aliases to disambiguate. Use ` +
              `the native anchor for self-referential correlation.`,
          );
        const last = hops[hops.length - 1]!;
        let existsCondition: Query.Condition = {
          exists: {
            model: targetMeta.name,
            table: targetMeta.table,
            conditions: [
              {
                operand: { column: "id" },
                op: "eq",
                outerColumn: last.outFk,
                outerTable: last.table,
              },
              ...inner,
            ],
          },
        };
        for (let index = hops.length - 1; index >= 1; index -= 1) {
          const hop = hops[index]!;
          const previous = hops[index - 1]!;
          existsCondition = {
            exists: {
              model: hop.model,
              table: hop.table,
              conditions: [
                {
                  operand: { column: hop.inFk },
                  op: "eq",
                  outerColumn: previous.outFk,
                  outerTable: previous.table,
                },
                existsCondition,
              ],
            },
          };
        }
        return {
          exists: {
            model: hops[0]!.model,
            table: hops[0]!.table,
            conditions: [
              {
                operand: { column: hops[0]!.inFk },
                op: "eq",
                outerColumn: "id",
                outerTable: scope.table,
              },
              existsCondition,
            ],
          },
        };
      }
      // One subquery per hop, innermost first; the target-level one keeps
      // target-row existence honest (a dangling exit fk matches nothing,
      // like the loads).
      let subquery: Query.Subquery = {
        model: targetMeta.name,
        table: targetMeta.table,
        select: "id",
        conditions: inner,
      };
      for (let index = hops.length - 1; index >= 0; index -= 1) {
        const hop = hops[index]!;
        subquery = {
          model: hop.model,
          table: hop.table,
          select: hop.inFk,
          conditions: [{ operand: { column: hop.outFk }, op: "in", subquery }],
        };
      }
      return { operand: { column: "id" }, op: "in", subquery };
    }
    const routing = Reflect_.polymorphicRouting(
      model,
      key,
      association,
      target,
    );
    if (routing?.via)
      throw new Error(
        `"${key}".${verb} on ${ownerName}: this association rides a ` +
          `single-column polymorphic layout ("${routing.via.ref.layout}"), ` +
          `whose ref values are computed — not expressible as a semi-join ` +
          `over a raw column.`,
      );
    const foreignKey =
      routing?.foreignKey ??
      Reflect_.hasForeignKey(model, key, association, target);
    // A hasOne whose target is a relation (has-one-relation-target.md)
    // adds the relation's conditions. When the relation is ordered the
    // member is its FIRST row: with no filter the question is whether any
    // row belongs to the member, which the ordinary emission below
    // answers; with a filter the question is whether the first row passes
    // it: `EXISTS (target WHERE <first row's id> = target.id AND filter)`,
    // the first row's id being the member's own scalar. That form is
    // correlated by construction, so the shadow refusal applies whatever
    // the filter references.
    const related = Reflect_.relationTarget(model, key, association);
    if (related?.first !== undefined && inner.length > 0) {
      const what = `"${key}".${verb} on ${ownerName}`;
      const levels = stepLevels(step, what);
      assertNoShadow(scope, levels, what);
      return {
        exists: {
          model: targetMeta.name,
          table: targetMeta.table,
          conditions: [
            {
              operand: {
                scalar: buildScalar(scope, levels, { operand: { column: "id" } }, []),
              },
              op: "eq",
              outerColumn: "id",
              outerTable: targetMeta.table,
            },
            ...inner,
          ],
        },
      };
    }
    const typeConditions = [
      ...(routing?.typeCondition === undefined ? [] : [routing.typeCondition]),
      ...(related?.conditions ?? []),
    ];
    if (correlated) {
      refuseShadow();
      return {
        exists: {
          model: targetMeta.name,
          table: targetMeta.table,
          conditions: [
            {
              operand: { column: foreignKey },
              op: "eq",
              outerColumn: "id",
              outerTable: scope.table,
            },
            ...typeConditions,
            ...inner,
          ],
        },
      };
    }
    return {
      operand: { column: "id" },
      op: "in",
      subquery: {
        model: targetMeta.name,
        table: targetMeta.table,
        select: foreignKey,
        conditions: [...typeConditions, ...inner],
      },
    };
  };
  // belongsTo: plain NOT would 3VL-drop NULL-fk rows (`NULL IN (...)` is
  // UNKNOWN in SQL and the matcher alike), but "no associated row"
  // plainly includes them — the IS NULL arm says so explicitly. (`every`
  // negates the same way, which is exactly its vacuous truth: a NULL fk
  // means no associated row, and no row fails the filter.) A narrowed
  // polymorphic member says it for both halves of its pair, where a row
  // that names another target makes the type condition plainly false; the
  // id parsed out of a single column is NULL for such a row too.
  const negate = (condition: Query.Condition): Query.Condition => {
    if (narrowed === undefined && step.association.kind !== "belongsTo") return { not: condition };
    return {
      or: [
        ...(narrowed?.typeColumn === undefined ? [] : [isNull({ column: narrowed.typeColumn })]),
        isNull(referenceOperand(step)),
        { not: condition },
      ],
    };
  };
  const some = (filter?: unknown): Query.Condition =>
    build(filter, false, "some");
  const none = (filter?: unknown): Query.Condition =>
    negate(build(filter, false, "none"));
  // `every(X)` ≡ `none(not X)` — no associated row fails the filter
  // (joins.md). Sugar over shipped IR, so it runs everywhere `some` does,
  // client-side lowering included. NULL data passes by 3VL: a row where
  // the filter is UNKNOWN doesn't satisfy the negation either.
  const every = (filter?: unknown): Query.Condition => {
    if (filter === undefined)
      throw new Error(
        `${member}.every on ${Reflect_.of(model).name}: every takes a ` +
          `target-side filter — every() with no filter would be vacuously ` +
          `true for every record.`,
      );
    return negate(build(filter, true, "every"));
  };
  return { some, none, every, [memberSym]: `${member} on ${Reflect_.of(model).name}` };
};

/** The type half of a pair's reference, as a condition on the row that
 * holds it. */
const namesTarget = (typeColumn: string, type: string): Query.Condition => ({
  operand: { column: typeColumn },
  op: "eq",
  value: type,
});
/** The same condition read from inside a subquery, about the row of the
 * enclosing scope over `table`. */
const outerNamesTarget = (typeColumn: string, type: string, table: string): Query.Condition => ({
  outer: { table, operand: { column: typeColumn } },
  op: "eq",
  value: type,
});

/** Runtime of PolymorphicWhereRef and PolymorphicPathRef: `is(Target)`
 * narrows the member and hands the step to `open`, which builds the ref
 * surface the position gives a single-target member. Everything else is
 * refused by name: the member spans several tables, so there is no one
 * target to filter or read. `path` is the member as written from the
 * builder's own model, `root`. */
const polymorphicRef = (
  member: { readonly source: any; readonly key: string; readonly association: Association.PolymorphicBelongsTo<any> },
  path: string,
  root: any,
  open: (step: PathStep) => any,
): any =>
  new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === memberSym) return `"${path}" on ${Reflect_.of(root).name}`;
        if (typeof prop !== "string" || prop in Object.prototype) return undefined;
        if (prop === "is")
          return (target: unknown) =>
            open({
              ...member,
              narrowed: Reflect_.narrowedRouting(member.source, member.key, member.association, target),
            });
        throw new Error(
          `"${path}".${prop} on ${Reflect_.of(root).name}: a polymorphic member spans several tables; ` +
            `pick the target first, ${path}.is(Target).${prop}.`,
        );
      },
    },
  );

// -------------------------- association scalars ---------------------------
// Emission for Query.Scalar (scalar.md): a per-outer-row subquery over the
// TARGET-rooted association chain. Deliberately NOT existsRef's correlated
// emission with the wrapper peeled: that chain roots at the first hop, and
// an aggregate over join rows would double-count wherever the path fans out
// — the aggregate must run over TARGET rows, reached through exists levels,
// so nothing multiplies (through counts are distinct-by-id by construction).

/** One level of a scalar's chain. `thisColumn`/`previous` encode the
 * equality linking this level to the PREVIOUS one (closer to the root):
 * `this.thisColumn = <previous read on the previous row>`. `extra` carries
 * conditions on this level's own table (the polymorphic inverse's type
 * filter). */
type ScalarLevel = {
  readonly model: string;
  readonly table: string;
  readonly thisColumn: string;
  readonly previous: Query.LocalOperand;
  readonly extra: readonly Query.Condition[];
  /** Present on a polymorphic step narrowed over a type and id pair: the
   * PREVIOUS row is linked to this level only when its type column names
   * this target. */
  readonly names?: { readonly typeColumn: string; readonly type: string };
  /** Present when the step is a hasOne whose target is an ordered relation
   * (has-one-relation-target.md): the level stands for ONE row, the first
   * under this order among the rows `extra` and the link admit. `extra`
   * already holds the relation's conditions. */
  readonly first?: { readonly order: readonly Query.OrderEntry<Query.LocalOperand>[] };
};

/** One association step's levels: a singular/plural step is one level; a
 * through step contributes one level per hop plus the target. Shares
 * existsRef's refusals (`via` layouts, unsettled code-split targets) —
 * `what` names the surface for the error. */
const stepLevels = (step: PathStep, what: string): ScalarLevel[] => {
  const { source, key } = step;
  const ownerName = Reflect_.of(source).name;
  const target = stepTarget(step);
  if (!target)
    throw new Reflect_.UnresolvedTarget(
      `${what}: the code-split target of "${key}" on ${ownerName} has not ` +
        `resolved yet — await any query touching the association once, ` +
        `then build the scalar.`,
    );
  const targetMeta = Reflect_.of(target);
  if (step.narrowed !== undefined || step.association.kind === "belongsTo")
    return [
      {
        model: targetMeta.name,
        table: targetMeta.table,
        thisColumn: "id",
        previous: referenceOperand(step),
        extra: [],
        ...(step.narrowed?.typeColumn === undefined
          ? {}
          : { names: { typeColumn: step.narrowed.typeColumn, type: step.narrowed.type } }),
      },
    ];
  const association = step.association;
  if (
    association.kind === "hasManyThrough" ||
    association.kind === "hasOneThrough"
  ) {
    const hopClasses = Association.syncHops(association);
    if (!hopClasses)
      throw new Reflect_.UnresolvedTarget(
        `${what}: a code-split join model on the path of "${key}" on ` +
          `${ownerName} has not resolved yet — await any query touching ` +
          `the association once, then build the scalar.`,
      );
    const hops = Reflect_.throughHops(
      source,
      key,
      association,
      hopClasses,
      target,
    );
    return [
      ...hops.map((hop, index) => ({
        model: hop.model,
        table: hop.table,
        thisColumn: hop.inFk,
        previous: { column: index === 0 ? "id" : hops[index - 1]!.outFk },
        extra: [],
      })),
      {
        model: targetMeta.name,
        table: targetMeta.table,
        thisColumn: "id",
        previous: { column: hops[hops.length - 1]!.outFk },
        extra: [],
      },
    ];
  }
  const routing = Reflect_.polymorphicRouting(source, key, association, target);
  if (routing?.via)
    throw new Error(
      `${what}: "${key}" on ${ownerName} rides a single-column polymorphic ` +
        `layout ("${routing.via.ref.layout}"), whose ref values are ` +
        `computed — not expressible as a scalar subquery over a raw column.`,
    );
  const related = Reflect_.relationTarget(source, key, association);
  return [
    {
      model: targetMeta.name,
      table: targetMeta.table,
      thisColumn:
        routing?.foreignKey ??
        Reflect_.hasForeignKey(source, key, association, target),
      previous: { column: "id" },
      extra: [
        ...(routing?.typeCondition === undefined ? [] : [routing.typeCondition]),
        ...(related?.conditions ?? []),
      ],
      ...(related?.first === undefined ? {} : { first: related.first }),
    },
  ];
};

/** The shadow refusals, scalar edition — a scalar is correlated by
 * construction, so they apply unconditionally: the owner's table must not
 * reappear anywhere in the chain (its root reference would resolve to the
 * inner occurrence — innermost scope wins), and no two ADJACENT levels may
 * bind one table (each level references its neighbor one scope out). */
const assertNoShadow = (
  scope: RefScope,
  levels: readonly ScalarLevel[],
  what: string,
): void => {
  const tables = levels.map((level) => level.table);
  if (tables.includes(scope.table))
    throw new Error(
      `${what}: a correlated reference to "${scope.table}" would be ` +
        `shadowed — the same table appears inside the scalar's chain, and ` +
        `the IR carries no aliases to disambiguate. Use the native anchor ` +
        `for self-referential scalars.`,
    );
  const all = [scope.table, ...tables];
  if (all.some((table, index) => table === all[index + 1]))
    throw new Error(
      `${what}: adjacent levels of this path bind the same table, so the ` +
        `reference between them would be shadowed — the IR carries no ` +
        `aliases to disambiguate. Use the native anchor for ` +
        `self-referential scalars.`,
    );
};

/** Assembles the Scalar node: the TERMINAL level is the subquery's table;
 * every earlier level nests as an `exists`, innermost first, each carrying
 * (a) the equality to the level above it (an outer ref one scope out) and
 * (b) — on the innermost level — the root equality, whose ref reaches the
 * owner's table across every enclosing level (synthesized routing; the
 * one-level limit binds user-written refs only).
 *
 * A level with `first` (a hasOne whose target is an ordered relation,
 * has-one-relation-target.md) stands for one row. As the TERMINAL of a
 * singular read it is the scalar's own `first` (`ORDER BY … LIMIT 1` over
 * exactly the conditions built here). Anywhere else its `exists` level is
 * tied to that one row by id, `<first row's id> = level.id`, that
 * id being this same function over the levels up to it; that scalar
 * already walks back to the owner, so the level carries nothing else.
 *
 * A polymorphic level narrowed over a pair (`names`) adds the type condition, which
 * is about the row BEFORE it. For the first level that row is the owner's,
 * outside the whole subquery, so the level carries an `outer` condition.
 * For any later level it is the previous level's row, whose own `exists`
 * is nested inside this one, so it is an ordinary condition there. */
const buildScalar = (
  scope: RefScope,
  levels: readonly ScalarLevel[],
  select: Query.Scalar["select"],
  inner: readonly Query.Condition[],
): Query.Scalar => {
  // The first level's link to the owner's row.
  const first = levels[0]!;
  const root: readonly Query.Condition[] = [
    equalsOuter(first.thisColumn, first.previous, scope.table),
    ...(first.names === undefined ? [] : [outerNamesTarget(first.names.typeColumn, first.names.type, scope.table)]),
  ];
  let nested: Query.Condition | undefined;
  for (let index = 0; index < levels.length - 1; index += 1) {
    const level = levels[index]!;
    const above = levels[index + 1]!;
    const aboveNames = above.names === undefined ? [] : [namesTarget(above.names.typeColumn, above.names.type)];
    if (level.first !== undefined) {
      nested = {
        exists: {
          model: level.model,
          table: level.table,
          conditions: [
            {
              operand: above.previous,
              op: "eq",
              outerColumn: above.thisColumn,
              outerTable: above.table,
            },
            {
              operand: {
                scalar: buildScalar(
                  scope,
                  levels.slice(0, index + 1),
                  { operand: { column: "id" } },
                  [],
                ),
              },
              op: "eq",
              outerColumn: "id",
              outerTable: level.table,
            },
            ...aboveNames,
          ],
        },
      };
      continue;
    }
    const conditions: Query.Condition[] = [
      {
        operand: above.previous,
        op: "eq",
        outerColumn: above.thisColumn,
        outerTable: above.table,
      },
      ...(index === 0 ? root : []),
      ...aboveNames,
      ...level.extra,
      ...(nested === undefined ? [] : [nested]),
    ];
    nested = {
      exists: { model: level.model, table: level.table, conditions },
    };
  }
  const terminal = levels[levels.length - 1]!;
  return {
    model: terminal.model,
    table: terminal.table,
    ...(terminal.first === undefined ? {} : { first: terminal.first }),
    select,
    conditions: [
      ...(levels.length === 1 ? root : []),
      ...terminal.extra,
      ...inner,
      ...(nested === undefined ? [] : [nested]),
    ],
  };
};

/** Runtime of ScalarRef: comparison methods build the two scalar condition
 * arms. A ref argument INVERTS the plain same-token refusal — the
 * builder's own column is the useful case (from the subquery's viewpoint
 * it IS an enclosing-scope ref); one level out stays legal; anything else
 * is refused, and either accepted table gets the shadow check against the
 * scalar's own chain. */
/** On a path scalar ref whose terminal column declares its order: the
 * refusal `order()` and the positional comparisons raise. Lowering a scalar
 * SELECT through `among` is a later adoption step (derived-values.md), and
 * comparing the literal text meanwhile would be silent wrongness. */
/** On a ref over a declaration-ordered column (own, or reached through a
 * singular path): the `Positional` record (the literal list, a thunk
 * building the operand the column lowers to through `among` (own: the
 * derived node; path: the scalar with the derivation pushed inside its
 * select), and the names refusals use), read by `order()`, the positional
 * comparisons, and `composite`. */
const positionalSym = Symbol("orm.ref.positional");

const scalarRef = (
  scope: RefScope,
  parent: RefScope | undefined,
  node: Query.Scalar,
  chainTables: readonly string[],
  /** The target's columns by database column name — a singular column or
   * min/max compares against a value in that column's domain, encoded at
   * the door like every condition value. */
  targetColumns: { readonly [column: string]: Column.Any },
  /** Present when the selected column declares its order: the literal list
   * and the positional operand gt/lt and `order()` lower through, exactly
   * as `operatorsFor` takes it for an own column. */
  positional?: Positional,
  /** Present when the selected column declares a sort key: the channel
   * gt/lt, `order()`, and `composite` lower through, each path pushed
   * inside the scalar's select. */
  sorted?: SortKeyChannel,
): any => {
  const select = node.select;
  const selectColumn =
    "operand" in select ? Query.Operand.columnName(select.operand) : undefined;
  const schema =
    "agg" in select && select.agg === "pluck"
      ? pluckedColumn(targetColumns, select)
      : "operand" in select &&
          (!("agg" in select) || select.agg === "min" || select.agg === "max")
        ? selectColumn !== undefined
          ? targetColumns[selectColumn]
          : "derived" in select.operand
            ? Derived.outputOf(select.operand.derived)
            : undefined
        : undefined;
  const operand: Query.StatementOperand = { scalar: node };
  if (schema !== undefined && Column.info(schema).polymorphicRef !== undefined)
    return polymorphicRefRef(selectColumn ?? "", schema, operand);
  const classify = (
    value: unknown,
  ): { outerColumn: string; outerTable: string } | undefined => {
    if (value === null || typeof value !== "object") return undefined;
    if (operandSym in value) throw new Error(derivedValueRefusal(value));
    // Same silent-serialization hazard as outerRef's guard: a second
    // scalar ref would otherwise ride into the IR as a literal `value`.
    // Scalar-vs-scalar has no IR form (deferred, scalar.md).
    if (scalarSym in value)
      throw new Error(
        `Comparing two scalars isn't supported — compare a scalar against ` +
          `a value or one of the builder's own columns, or use the native ` +
          `anchor.`,
      );
    if (polymorphicRefSym in value) throw new Error(polymorphicRefRefusal);
    if (!(columnSym in value)) return undefined;
    const refToken = (value as any)[scopeSym];
    const outerTable =
      refToken === scope.token
        ? scope.table
        : parent !== undefined && refToken === parent.token
          ? parent.table
          : undefined;
    if (outerTable === undefined)
      throw new Error(
        `This column ref belongs to another builder scope — a scalar ` +
          `compares against its own builder's columns, or the immediately ` +
          `enclosing builder's (one level out).`,
      );
    if (chainTables.includes(outerTable))
      throw new Error(
        `A reference to "${outerTable}" from this scalar comparison would ` +
          `be shadowed — the same table appears inside the scalar's chain, ` +
          `and the IR carries no aliases to disambiguate. Use the native ` +
          `anchor for self-referential scalars.`,
      );
    return { outerColumn: (value as any)[columnSym], outerTable };
  };
  const classifyOuter: OuterRef = Object.assign(classify, { scope });
  return {
    [scalarSym]: node,
    [refKindSym]:
      "agg" in select
        ? select.kind
        : schema === undefined
          ? undefined
          : Column.info(schema).kind,
    [refSchemaSym]: schema,
    [outerRefSym]: classifyOuter,
    ...(positional === undefined ? {} : { [positionalSym]: positional }),
    // The one operator block (a column's and a scalar's rules agree: values
    // encode through the schema at the door, a declared order lowers
    // gt/lt to positions, eq/neq with null become the isNull op).
    ...operatorsFor(operand, schema, classifyOuter, positional),
    ...(sorted === undefined ? {} : sortKeyOperators(sorted)),
  };
};

/** Runtime of PluralAggregates: the steps end in a plural association; each
 * verb resolves its pick against the TARGET, folds the optional filter in
 * (some's machinery — correlated refs classify identically), and wraps the
 * built Scalar in a comparison/order-ready ref. */
const pluralAggregates = (
  steps: readonly PathStep[],
  scope: RefScope,
  parent: RefScope | undefined,
): any => {
  const owner = Reflect_.of(steps[0]!.source).name;
  const path = pathOf(steps);
  const last = steps[steps.length - 1]!;
  const ref = (
    verb: string,
    select: Query.Scalar["select"],
    filter: unknown,
  ): any => {
    const what = `"${path}".${verb}(...) on ${owner}`;
    const levels = steps.flatMap((step) => stepLevels(step, what));
    assertNoShadow(scope, levels, what);
    // stepLevels validated the target; through targets resolve the same way.
    const target = stepTarget(last);
    const inner = existsFilterConditions(target, filter, scope);
    return scalarRef(
      scope,
      parent,
      buildScalar(scope, levels, select, inner),
      levels.map((level) => level.table),
      Reflect_.of(target).columnsByName,
    );
  };
  const aggregate = (
    verb: Query.Aggregate.Verb,
    pick: unknown,
    options?: unknown,
  ): Query.ScalarAggregate => {
    const target = stepTarget(last);
    if (!target)
      throw new Reflect_.UnresolvedTarget(
        `"${path}".${verb}(...) on ${owner}: the code-split target has not ` +
          `resolved yet — await any query touching the association once, ` +
          `then build the scalar.`,
      );
    return resolveAggregate(target, verb, pick, options, `"${path}".${verb}(...) on ${owner}`).spec;
  };
  return {
    count: (filter?: unknown) =>
      ref("count", { agg: "count", kind: "int64" }, filter),
    sum: (pick: unknown, filter?: unknown) =>
      ref("sum", aggregate("sum", pick), filter),
    avg: (pick: unknown, filter?: unknown) =>
      ref("avg", aggregate("avg", pick), filter),
    min: (pick: unknown, filter?: unknown) =>
      ref("min", aggregate("min", pick), filter),
    max: (pick: unknown, filter?: unknown) =>
      ref("max", aggregate("max", pick), filter),
    pluck: (pick: unknown, ...rest: readonly unknown[]) => {
      // pluck(pick, options?) or pluck(pick, filter, options?): a filter is
      // a builder callback or a scope expression, options are neither
      const [first, second] = rest;
      const filtered = first === undefined || typeof first === "function" || Scope.isExpr(first);
      if (!filtered && second !== undefined)
        throw new Error(
          `"${path}".pluck(...) on ${owner} takes a filter (a scope expression or a ` +
            `builder callback) before its options: pluck(pick, filter, options).`,
        );
      const plucked = ref(
        "pluck",
        aggregate("pluck", pick, filtered ? second : first),
        filtered ? first : undefined,
      );
      return {
        ...plucked,
        ...structuredOperators(plucked, plucked[refSchemaSym], `"${path}".pluck(...) on ${owner}`),
      };
    },
  };
};

/** Runtime of PathRefs: the steps so far are all singular; property access
 * on the proxy either deepens the path (singular association), ends it in
 * aggregates (plural association), or reads a terminal column — a scalar
 * over the terminal table with one synthesized exists hop per step. */
const pathRef = (
  steps: readonly PathStep[],
  scope: RefScope,
  parent: RefScope | undefined,
): any =>
  new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === memberSym)
          return `"${pathOf(steps)}" on ${Reflect_.of(steps[0]!.source).name}`;
        // Object-protocol names stay object protocol (coercion, inspection);
        // a real column named like one stays reachable nowhere — the same
        // trade chainProp makes for handles.
        if (typeof prop !== "string" || prop in Object.prototype)
          return undefined;
        const owner = Reflect_.of(steps[0]!.source).name;
        const path = pathOf(steps);
        const last = steps[steps.length - 1]!;
        const target = stepTarget(last);
        if (!target)
          throw new Reflect_.UnresolvedTarget(
            `path "${path}" on ${owner}: the code-split target has not ` +
              `resolved yet — await any query touching the association ` +
              `once, then build the scalar.`,
          );
        const association = Reflect_.of(target).associations.get(prop);
        if (association) {
          if (association.kind === "polymorphicBelongsTo")
            return polymorphicRef(
              { source: target, key: prop, association },
              `${path}.${prop}`,
              steps[0]!.source,
              (step) => pathRef([...steps, step], scope, parent),
            );
          const next = [...steps, { source: target, key: prop, association }];
          return association.kind === "hasMany" || association.kind === "hasManyThrough"
            ? pluralAggregates(next, scope, parent)
            : pathRef(next, scope, parent);
        }
        const what = `path "${path}.${prop}" on ${owner}`;
        const levels = steps.flatMap((step) => stepLevels(step, what));
        assertNoShadow(scope, levels, what);
        const column = Reflect_.columnOf(target, prop);
        const node = buildScalar(scope, levels, { operand: { column } }, []);
        const declared = declaredOrder(target, prop);
        // A declaration-ordered column through a path: the positional
        // forms push `among` INSIDE the select (one row, the same value;
        // the select then carries the output kind).
        const positional: Positional | undefined =
          declared === undefined
            ? undefined
            : {
                literals: declared.literals,
                operand: () => ({
                  scalar: {
                    ...node,
                    select: {
                      operand: orderedOperand(target, prop, column, what),
                    },
                  },
                }),
                what,
                prop,
              };
        // A sort-keyed column through a path: every path operand is
        // pushed inside the select the same way.
        const schema = Reflect_.of(target).columns[prop];
        const sortKey =
          schema === undefined ? undefined : Column.info(schema).sortKey;
        const sorted =
          sortKey === undefined || schema === undefined
            ? undefined
            : sortKeyChannel(what, column, schema, sortKey, (operand) => ({
                scalar: { ...node, select: { operand } },
              }));
        const ref = scalarRef(
          scope,
          parent,
          node,
          levels.map((level) => level.table),
          Reflect_.of(target).columnsByName,
          positional,
          sorted,
        );
        // A json or array column through the path has its operators like an
        // own column; the derivation lands inside the scalar's select.
        return {
          ...ref,
          ...structuredOperators(
            ref,
            schema,
            `"${prop}" of ${Reflect_.of(target).name} through "${path}" on ${owner}`,
          ),
        };
      },
    },
  );

/** A column's declaration-order facts, when it declares one: the literal
 * list and the kind `among` reads. Undefined for every other column. */
const declaredOrder = (
  model: any,
  prop: string,
):
  | {
      readonly literals: readonly (string | number | boolean)[];
      readonly kind: Column.Kind;
    }
  | undefined => {
  const schema = Reflect_.of(model).columns[prop];
  if (schema === undefined) return undefined;
  const info = Column.info(schema);
  return info.order === "declaration" &&
    info.literals !== undefined &&
    info.kind !== undefined
    ? { literals: info.literals, kind: info.kind }
    : undefined;
};

/** The order-shaped operand of an own column: `among` over it when the
 * column declares its order, else the column itself. */
const orderedOperand = (
  model: any,
  prop: string,
  column: string,
  what: string,
): Query.LocalOperand => {
  const declared = declaredOrder(model, prop);
  if (declared === undefined) return { column };
  return Derived.node(
    Derivation.among[Derived.ref],
    { list: declared.literals },
    { column },
    declared.kind,
    Column.Int32,
    what,
  );
};

const refusePositional = (verb: string, over: string): void => {
  if (verb !== "min" && verb !== "max") return;
  throw new Error(
    `${verb} over ${over} is refused: the column declares its order ` +
      `(Column.declarationOrder), and ${verb} would return a position, ` +
      `not the literal.`,
  );
};

/** min/max over a declaration-ordered column would return a position, not
 * the literal, and reconstructing the row's value is a different query
 * shape; the honest answer is a refusal (custom-columns.md applies the
 * same rule to path sort keys). */
const refuseDeclaredAggregate = (
  model: any,
  prop: string,
  verb: string,
): void => {
  if (verb !== "min" && verb !== "max") return;
  if (declaredOrder(model, prop) !== undefined) refusePositional(verb, `"${prop}"`);
  const schema = Reflect_.of(model).columns[prop];
  if (schema !== undefined && Column.info(schema).sortKey !== undefined)
    throw new Error(
      `${verb} over "${prop}" is refused: the column declares a sort key ` +
        `(Column.sortKey), and ${verb} would return a path's value, not the column's.`,
    );
};

/** On a ref over a sort-keyed json column: the `orm.json.at` operands in
 * priority order, and the reader of a decoded value's row (the value is
 * encoded through the column to its canonical text and each path read
 * off it by the derivation's own evaluator, the three steps a query-site
 * `at` value takes, so the value side is the row side by construction:
 * a freeform leaf reads as text, a negative index counts from the end, a
 * missing path is null, SQL's NULL). */
const sortKeySym = Symbol("orm.ref.sortKey");
type SortKeyChannel = {
  readonly operands: readonly Query.StatementOperand[];
  readonly row: (value: unknown) => readonly unknown[];
  readonly what: string;
};
/** The channel for a sort-keyed column: own (`wrap` is identity, the
 * operands are the `orm.json.at` nodes) or through a singular path
 * (`wrap` pushes each node inside the path's scalar select, the way
 * `pathRef` pushes `among`). */
const sortKeyChannel = (
  what: string,
  column: string,
  schema: Column.Any,
  paths: readonly {
    readonly path: readonly (string | number)[];
    readonly output: Column.Any;
  }[],
  wrap: (operand: Query.LocalOperand) => Query.StatementOperand = (operand) =>
    operand,
): SortKeyChannel => {
  const operands = paths.map((p) =>
    wrap(
      Derived.node(
        Derived.at,
        { path: p.path },
        { column },
        "json",
        p.output,
        what,
      ),
    ),
  );
  const row = (value: unknown): readonly unknown[] => {
    if (isRefShaped(value))
      throw new Error(
        `${what}: comparing a sort-keyed column against another column isn't supported; compare against a value.`,
      );
    const text = Column.encode(schema, value);
    if (text === null || text === undefined) return paths.map(() => null);
    return paths.map(
      (p) => Derived.at.evaluate!(text, { path: p.path }, p.output, schema) ?? null,
    );
  };
  return { operands, row, what };
};
const sortKeyOperators = (channel: SortKeyChannel) => {
  const compare =
    (op: "gt" | "gte" | "lt" | "lte") =>
    (value: unknown): Query.Condition => {
      const row = channel.row(value);
      return channel.operands.length === 1
        ? { operand: channel.operands[0]!, op, value: row[0] }
        : { composite: channel.operands, op, value: row };
    };
  return {
    [sortKeySym]: channel,
    gt: compare("gt"),
    gte: compare("gte"),
    lt: compare("lt"),
    lte: compare("lte"),
  };
};

/** A singular member at the top of a builder: existence filters PLUS the
 * path. Scope calls win nothing here (some/none/every are fixed names), so
 * plain precedence is safe. */
const singularRef = (step: PathStep, scope: RefScope, parent: RefScope | undefined): any => {
  const path = pathRef([step], scope, parent);
  return new Proxy(existsRef(step, scope) as object, {
    get: (target, p, receiver) => (p in target ? Reflect.get(target, p, receiver) : path[p]),
  });
};

const whereRefs = (model: any, parent?: RefScope): any => {
  const token: RefScope["token"] = {};
  const table = Reflect_.of(model).table;
  // Classifies a ref handed to an operator: refs from THIS builder are a
  // same-scope column comparison (unsupported — no IR form yet), refs from
  // the immediately ENCLOSING builder become correlated outer references,
  // anything further out (or from an unrelated builder) is refused —
  // correlation reaches exactly one level.
  const classify = (
    value: unknown,
  ): { outerColumn: string; outerTable: string } | undefined => {
    if (value === null || typeof value !== "object") return undefined;
    if (operandSym in value) throw new Error(derivedValueRefusal(value));
    // A scalar ref as a comparison VALUE would silently serialize the ref
    // object into the IR. Comparisons live on the scalar's own methods;
    // scalar-vs-scalar has no IR form (deferred, scalar.md).
    if (scalarSym in value)
      throw new Error(
        `A scalar ref cannot be a comparison value — write the comparison ` +
          `on the scalar itself (m.things.count().gte(...)); comparing two ` +
          `scalars isn't supported.`,
      );
    if (polymorphicRefSym in value) throw new Error(polymorphicRefRefusal);
    if (!(columnSym in value)) return undefined;
    const refToken = (value as any)[scopeSym];
    if (refToken === token)
      throw new Error(
        `Comparing two columns of the same builder isn't supported — column ` +
          `refs compose with values, or with the ENCLOSING builder's columns ` +
          `inside some/none (correlated filters).`,
      );
    if (parent !== undefined && refToken === parent.token)
      return {
        outerColumn: (value as any)[columnSym],
        outerTable: parent.table,
      };
    throw new Error(
      `This column ref belongs to an unrelated builder scope — correlated ` +
        `references reach exactly ONE level out (the immediately enclosing ` +
        `some/none builder).`,
    );
  };
  const outerRef: OuterRef = Object.assign(classify, { scope: { token, table } });
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop !== "string") return undefined;
        const association = Reflect_.of(model).associations.get(prop);
        if (association) {
          const scope: RefScope = { token, table };
          if (association.kind === "polymorphicBelongsTo")
            return polymorphicRef({ source: model, key: prop, association }, prop, model, (step) =>
              singularRef(step, scope, parent),
            );
          const step: PathStep = { source: model, key: prop, association };
          return association.kind === "hasMany" || association.kind === "hasManyThrough"
            ? { ...existsRef(step, scope), ...pluralAggregates([step], scope, parent) }
            : singularRef(step, scope, parent);
        }
        const column = Reflect_.columnOf(model, prop);
        const schema = Reflect_.of(model).columns[prop];
        if (
          schema !== undefined &&
          Column.info(schema).polymorphicRef !== undefined
        )
          return polymorphicRefRef(prop, schema, { column }, token);
        const declared = declaredOrder(model, prop);
        const owner = Reflect_.of(model).name;
        const what = `"${prop}" on ${owner}`;
        const positional: Positional | undefined =
          declared === undefined
            ? undefined
            : {
                literals: declared.literals,
                operand: () => orderedOperand(model, prop, column, what),
                what,
                prop,
              };
        const operators = operatorsFor(
          { column },
          schema,
          outerRef,
          positional,
        );
        const base = {
          [columnSym]: column,
          [propSym]: prop,
          [scopeSym]: token,
          ...(positional === undefined ? {} : { [positionalSym]: positional }),
          [refKindSym]:
            schema === undefined ? undefined : Column.info(schema).kind,
          [refSchemaSym]: schema,
          [outerRefSym]: outerRef,
          ...operators,
        };
        const sortKey =
          schema === undefined ? undefined : Column.info(schema).sortKey;
        const sorted =
          sortKey === undefined || schema === undefined
            ? {}
            : sortKeyOperators(sortKeyChannel(what, column, schema, sortKey));
        return { ...base, ...structuredOperators(base, schema, `"${prop}" of ${owner}`), ...sorted };
      },
    },
  );
};

type OuterRef = {
  (value: unknown): { outerColumn: string; outerTable: string } | undefined;
  /** The builder the ref came from: what an array element's comparisons
   * may name a column of. */
  readonly scope: RefScope;
};

/** A declaration-ordered column's facts for its operators: the literal
 * list (the value side lowers to its index at the door) and a thunk for
 * the positional operand the order-shaped surfaces use. */
type Positional = {
  readonly literals: readonly (string | number | boolean)[];
  readonly operand: () => Query.StatementOperand;
  readonly what: string;
  readonly prop: string;
};

/** A declared literal's position, the wire form of a comparison value on
 * a declaration-ordered column; a value outside the list is refused. */
const positionIndex = (positional: Positional, value: unknown): number => {
  const index = positional.literals.indexOf(value as string | number | boolean);
  if (index === -1)
    throw new Error(
      `${positional.what}: ${JSON.stringify(value)} is not one of the declared ` +
        `literals of "${positional.prop}" (${positional.literals.join(", ")}).`,
    );
  return index;
};

// ------------------------- row-value comparison ---------------------------
// `Condition.composite(a, b).lt([x, y])` (custom-columns.md "Composite
// comparison"): components are any orderable ref (an own column, a derived
// ref, an association scalar, a declaration-ordered column, a sort-keyed
// json column, which expands to its paths), every value encodes through its
// component's column at the door (a declared order to its position), and
// the result is the IR's composite arm. A ref on the right is refused: the
// IR has no same-scope column-vs-column arm anywhere, and the outer-ref
// twin waits for a case that needs it.

/** A component: any ref `order` accepts. */
export type CompositeComponent =
  | SomeOrderableRef
  | SomeOrderableDerivedRef
  | SomeOrderableScalarRef;
type ComponentValue<R> = R extends { readonly [scalarSym]: Query.Scalar }
  ? R extends { readonly [scalarValue]?: (value: infer T) => unknown }
    ? T
    : never
  : R extends { readonly [refValue]?: (value: infer T) => unknown }
    ? T
    : never;
type RowOf<Refs extends readonly unknown[]> = {
  readonly [I in keyof Refs]: ComponentValue<Refs[I]>;
};

export type Composite<Refs extends readonly unknown[]> = {
  eq(row: RowOf<Refs>): WhereExpr;
  neq(row: RowOf<Refs>): WhereExpr;
  gt(row: RowOf<Refs>): WhereExpr;
  gte(row: RowOf<Refs>): WhereExpr;
  lt(row: RowOf<Refs>): WhereExpr;
  lte(row: RowOf<Refs>): WhereExpr;
  in(rows: readonly RowOf<Refs>[]): WhereExpr;
};

const isRefShaped = (value: unknown): boolean =>
  value !== null &&
  typeof value === "object" &&
  (columnSym in value || operandSym in value || scalarSym in value);

type Component = {
  readonly operands: readonly Query.StatementOperand[];
  readonly values: (value: unknown) => readonly unknown[];
};

/** A component's operands (one, or a sort key's several) and the encoder
 * of its value into the row's wire forms. */
const componentOf = (ref: unknown, index: number): Component => {
  const where = `Condition.composite: component ${index + 1}`;
  if (ref === null || typeof ref !== "object")
    throw new Error(`${where} is not a ref.`);
  const refuseRef = (value: unknown) => {
    if (isRefShaped(value))
      throw new Error(
        `${where}: a ref on the right of a composite is not supported; compare against values.`,
      );
  };
  // A sort-keyed json column (own or through a path) expands to its path
  // operands, so it sits before the positional and column branches.
  if (sortKeySym in ref) {
    const channel = (ref as { [sortKeySym]: SortKeyChannel })[sortKeySym];
    return { operands: channel.operands, values: channel.row };
  }
  if (positionalSym in ref) {
    const positional = (ref as { [positionalSym]: Positional })[positionalSym];
    return {
      operands: [positional.operand()],
      values: (value) => {
        refuseRef(value);
        return [positionIndex(positional, value)];
      },
    };
  }
  if ((ref as { [refKindSym]?: Column.Kind })[refKindSym] === "array")
    throw new Error(
      `${where}: a whole array has no order here; name its length() or one element, at(i).`,
    );
  const schema = (ref as { [refSchemaSym]?: Column.Any })[refSchemaSym];
  const values = (value: unknown) => {
    refuseRef(value);
    return [Column.encode(schema, value)];
  };
  if (operandSym in ref)
    return {
      operands: [(ref as { [operandSym]: Query.StatementOperand })[operandSym]],
      values,
    };
  if (scalarSym in ref)
    return {
      operands: [{ scalar: (ref as { [scalarSym]: Query.Scalar })[scalarSym] }],
      values,
    };
  if (!(columnSym in ref)) throw new Error(`${where} is not a ref.`);
  if ((ref as { [refKindSym]?: Column.Kind })[refKindSym] === "json")
    throw new Error(
      `${where}: a json column has no order; declare Column.sortKey on it or pick a path with at().`,
    );
  return {
    operands: [{ column: (ref as { [columnSym]: string })[columnSym] }],
    values,
  };
};

export const composite = <
  const Refs extends readonly [CompositeComponent, ...CompositeComponent[]],
>(
  ...refs: Refs
): Composite<Refs> => {
  if (refs.length === 0)
    throw new Error(`Condition.composite needs at least one component.`);
  const components = refs.map((ref, index) => componentOf(ref, index));
  const operands = components.flatMap((component) => component.operands);
  const row = (values: unknown): readonly unknown[] => {
    if (!Array.isArray(values) || values.length !== refs.length)
      throw new Error(
        `Condition.composite: ${refs.length} components, got a row of ` +
          `${Array.isArray(values) ? values.length : "a non-array"}.`,
      );
    return components.flatMap((component, i) => component.values(values[i]));
  };
  const compare =
    (op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte") =>
    (values: unknown): WhereExpr =>
      ({ composite: operands, op, value: row(values) }) as unknown as WhereExpr;
  return {
    eq: compare("eq"),
    neq: compare("neq"),
    gt: compare("gt"),
    gte: compare("gte"),
    lt: compare("lt"),
    lte: compare("lte"),
    in: (rows: readonly unknown[]): WhereExpr =>
      (rows.length === 0
        ? { operand: operands[0]!, op: "in", value: [] }
        : {
            composite: operands,
            op: "in",
            value: rows.map(row),
          }) as unknown as WhereExpr,
  } as Composite<Refs>;
};

/** A derived ref handed to an operator as its VALUE: refused by name
 * (comparisons live on the derived ref's own methods). */
const derivedValueRefusal = (value: object): string => {
  const operand = (value as any)[operandSym] as Query.StatementOperand;
  if ("column" in operand)
    return `An array's element cannot be a comparison value; compare it on its own methods.`;
  const name =
    "derived" in operand ? operand.derived.name : "a scalar's derivation";
  return `A derived ref (${name}) cannot be a comparison value; compare it on its own methods.`;
};

/** The runtime of an applicable definition (Derivation.Defined): a derived
 * ref over any ref whose kind is in the definition's input, rooted where
 * the input is rooted (derived-values.md "The authoring surface"). A
 * derived input chains, keeping its root; an aggregate scalar is wrapped
 * (max(f(x)) differs from f(max(x))); a singular path's column takes the
 * derivation INSIDE the select (one row, the same value either way, and
 * the select then carries the output kind). The result inherits its
 * input's outer-reference classifier, so a scalar-rooted derived ref
 * compares against its own builder's columns as the scalar does. */
export const applyDerivation = (
  definition: Derived.Definition<any>,
  outputColumn: Column.Any,
  ref: unknown,
  args: unknown,
  what: string,
): any =>
  derivedRef(
    (of, kind, column) => Derived.node(definition, args, of, kind, outputColumn, what, column),
    outputColumn,
    ref,
    what,
  );

/** `applyDerivation` for an operator core knows by its signature alone:
 * the node names it, and an executor finds the mounted definition. */
const applySignature = (
  signature: Derived.Signature,
  outputColumn: Column.Any,
  ref: unknown,
  args: unknown,
  what: string,
): any =>
  derivedRef(
    (of, kind, column) => Derived.named(signature, args, of, kind, outputColumn, what, column),
    outputColumn,
    ref,
    what,
  );

const derivedRef = (
  node: <Leaf>(
    of: Query.Operand<Leaf>,
    kind: Column.Kind | undefined,
    column: Column.Any | undefined,
  ) => Query.Operand<Leaf>,
  outputColumn: Column.Any,
  ref: unknown,
  what: string,
): any => {
  if (ref === null || typeof ref !== "object" || !(outerRefSym in ref))
    throw new Error(
      `${what}: the first argument must be a column ref, a derived ref, or an ` +
        `association scalar from the builder callback (r.column, ` +
        `r.association.count()).`,
    );
  const input = ref as any;
  const kind = input[refKindSym] as Column.Kind | undefined;
  const column = input[refSchemaSym] as Column.Any | undefined;
  const classifier = input[outerRefSym] as OuterRef;
  let operand: Query.StatementOperand;
  let scalar: Query.Scalar | undefined;
  if (operandSym in input) {
    operand = node(input[operandSym] as Query.StatementOperand, kind, column);
    scalar = input[scalarSym];
  } else if (scalarSym in input) {
    const inner = input[scalarSym] as Query.Scalar;
    if ("agg" in inner.select) {
      operand = node<{ readonly column: string } | { readonly scalar: Query.Scalar }>(
        { scalar: inner },
        kind,
        column,
      );
      scalar = inner;
    } else {
      scalar = { ...inner, select: { operand: node(inner.select.operand, kind, column) } };
      operand = { scalar };
    }
  } else
    operand = node<{ readonly column: string } | { readonly scalar: Query.Scalar }>(
      { column: input[columnSym] as string },
      kind,
      column,
    );
  const derived = {
    [operandSym]: operand,
    [refKindSym]: Column.info(outputColumn).kind,
    [refSchemaSym]: outputColumn,
    [outerRefSym]: classifier,
    ...(scalar === undefined ? {} : { [scalarSym]: scalar }),
    ...operatorsFor(operand, outputColumn, classifier),
  };
  return { ...derived, ...structuredOperators(derived, outputColumn, what) };
};

/** The operator methods of one operand over one column schema. Values
 * cross into the IR in WIRE form, encoded through the schema at the door
 * (a temporal value becomes ISO text): the IR is plain JSON, and no
 * adapter or matcher recognizes rich values by sight. eq/neq with null
 * normalize to the `isNull` op HERE, at build time — SQL `= NULL` is
 * never true, which is never what the caller meant; this is the IR's ONLY
 * IS NULL form (executors apply no eq-null rewrite). A declaration-ordered
 * column lowers gt/lt to positions, the value side at the door: leaving
 * them as text comparison on a column whose author declared an order
 * would be silent wrongness. A column ref and a derived ref share this
 * block; what differs is the operand and the symbols around it. */
const operatorsFor = (
  operand: Query.StatementOperand,
  schema: Column.Any | undefined,
  outerRef: OuterRef,
  positional?: Positional,
) => {
  const encode = (value: unknown) => Column.encode(schema, value);
  const op =
    (op: Query.Op) =>
    (value: unknown = null): Query.Condition => {
      const outer = outerRef(value);
      if (outer) return { operand, op, ...outer };
      return {
        operand,
        op,
        value:
          op === "in" && Array.isArray(value)
            ? value.map(encode)
            : encode(value),
      };
    };
  const byPosition =
    (op: Query.Op) =>
    (value: unknown = null): Query.Condition => {
      if (outerRef(value) !== undefined)
        throw new Error(
          `${positional!.what}: comparing a declaration-ordered column against ` +
            `another column isn't supported; compare against a literal.`,
        );
      return {
        operand: positional!.operand(),
        op,
        value: positionIndex(positional!, value),
      };
    };
  const compare = positional === undefined ? op : byPosition;
  return {
    eq: (value: unknown = null): Query.Condition => {
      const outer = outerRef(value);
      if (outer) return { operand, op: "eq", ...outer };
      return value === null
        ? { operand, op: "isNull", value: null }
        : { operand, op: "eq", value: encode(value) };
    },
    neq: (value: unknown = null): Query.Condition => {
      const outer = outerRef(value);
      if (outer) return { operand, op: "neq", ...outer };
      return value === null
        ? { not: { operand, op: "isNull", value: null } }
        : { operand, op: "neq", value: encode(value) };
    },
    gt: compare("gt"),
    gte: compare("gte"),
    lt: compare("lt"),
    lte: compare("lte"),
    in: op("in"),
    like: op("like"),
    isNull: () => ({ operand, op: "isNull", value: null }),
    isNotNull: () => ({ not: { operand, op: "isNull", value: null } }),
  };
};

const polymorphicRefRefusal =
  `a polymorphic reference column is read through its association member, not compared; ` +
  `test it with isNull()/isNotNull().`;

/** The ref over a polymorphic reference column (Column.PolymorphicRef):
 * the null tests only, no column symbol, so every pick floor refuses it
 * with its own message and the association member stays the one way to
 * read or filter the reference. Own columns and singular-path scalars
 * share it; only the operand differs. */
const polymorphicRefRef = (
  prop: string,
  schema: Column.Any,
  operand: Query.StatementOperand,
  token?: object,
) => ({
  [propSym]: prop,
  ...(token === undefined ? {} : { [scopeSym]: token }),
  [refSchemaSym]: schema,
  [refKindSym]: Column.info(schema).kind,
  [polymorphicRefSym]: true,
  isNull: (): Query.Condition => ({ operand, op: "isNull", value: null }),
  isNotNull: (): Query.Condition => ({
    not: { operand, op: "isNull", value: null },
  }),
});

/** A boolean derived ref used as a filter: the IR's `predicate` arm over
 * its operand. */
const predicateOf = (ref: { readonly [operandSym]: Query.StatementOperand }): Query.Condition => ({
  predicate: ref[operandSym],
});

/** The operators a structured column adds to its ref, over an own column,
 * a path scalar and a derived ref alike: the json ones, the array ones, or
 * none. Each applies a derivation to the ref, so one over a path scalar
 * lands inside the scalar's select. */
const structuredOperators = (
  ref: object,
  schema: Column.Any | undefined,
  what: string,
): object => {
  const kind = schema === undefined ? undefined : Column.info(schema).kind;
  return kind === "json"
    ? jsonOperators(ref, schema!, what)
    : kind === "array"
      ? arrayOperators(ref, schema!, what)
      : {};
};

/** The json operators (json.md grain 2): `at`, the picker's path validated
 * against the schema and read by `orm.json.at`; `contains` and `has`, core's
 * boolean derivations as filters, the needle encoded at the door. */
const jsonOperators = (ref: object, schema: Column.Any, on: string) => ({
  at: (pick: unknown) => {
    const what = `at on ${on}`;
    const path = JsonPath.pick(pick, what);
    const shown = path.join(".");
    const field = Column.jsonFieldAt(schema, path);
    if (field === "subtree")
      throw new Error(
        `${what}: path "${shown}" yields a json value; extracting a subtree is not ` +
          `supported yet, name a scalar field.`,
      );
    if (field === undefined)
      throw new Error(
        `${what}: the schema says nothing about path "${shown}".`,
      );
    // The derivation's output is the leaf itself, given the wire kind its
    // encoded side is and the leaf's own encode, so a comparison value
    // encodes through the codec at the door and a result decodes back
    // through it. A freeform path reads as text.
    const output =
      field === "freeform" ? Column.String : Column.jsonPathOutput(field);
    return applyDerivation(Derived.at, output, ref, { path }, what);
  },
  contains: (needle: unknown) => {
    const what = `contains on ${on}`;
    const encode = Column.info(schema).encodeSubset;
    if (encode === undefined) throw new Error(`${what}: not a json column.`);
    return predicateOf(
      applyDerivation(Derived.jsonContains, Column.Boolean, ref, { value: encode(needle) }, what),
    );
  },
  has: (key: string) =>
    predicateOf(applyDerivation(Derived.jsonHas, Column.Boolean, ref, { key }, `has on ${on}`)),
});

/** A ref over one element of an array. An element that declares its order
 * compares and sorts by position, as a column of it does. */
const byDeclaredOrder = (read: any, element: Column.Any, what: string, prop: string): any => {
  const { order, literals } = Column.info(element);
  if (order !== "declaration" || literals === undefined) return read;
  const positional: Positional = {
    literals,
    operand: () =>
      applyDerivation(Derived.among, Column.Int32, read, { list: literals }, what)[operandSym],
    what,
    prop,
  };
  return {
    ...read,
    [positionalSym]: positional,
    ...operatorsFor(read[operandSym], element, read[outerRefSym], positional),
  };
};

/** Any ref as the operand it stands for. */
type OperandRef = { readonly [outerRefSym]: OuterRef } & (
  | { readonly [operandSym]: Query.StatementOperand }
  | { readonly [scalarSym]: Query.Scalar }
  | { readonly [columnSym]: string }
);
const operandOf = (ref: OperandRef): Query.StatementOperand =>
  operandSym in ref
    ? ref[operandSym]
    : scalarSym in ref
      ? { scalar: ref[scalarSym] }
      : { column: ref[columnSym] };

/** `some`, `none` and `every` of an array ref: the IR's `element` arm and
 * its negations, as an association's three words are around `exists`. */
const elementTests = (ref: OperandRef, element: Column.Any, on: string) => {
  const { scope } = ref[outerRefSym];
  // Recognized by identity, so a condition on a column of the row written
  // inside the filter is told apart from one on the element.
  const leaf: Query.ElementOperand = { column: "value" };

  const elementRef = (what: string): any => {
    const classify = (value: unknown) => {
      if (value === null || typeof value !== "object") return undefined;
      if (operandSym in value) throw new Error(derivedValueRefusal(value));
      if (polymorphicRefSym in value) throw new Error(polymorphicRefRefusal);
      if (!isRefShaped(value)) return undefined;
      if (!(columnSym in value) || (value as any)[scopeSym] !== scope.token)
        throw new Error(
          `${what}: an element is compared with a value or with a column of the row its ` +
            `array is on; this ref is neither.`,
        );
      return { outerColumn: (value as any)[columnSym] as string, outerTable: scope.table };
    };
    const outerRef: OuterRef = Object.assign(classify, { scope });
    const read = {
      [operandSym]: leaf,
      [refKindSym]: Column.info(element).kind,
      [refSchemaSym]: element,
      [outerRefSym]: outerRef,
      ...operatorsFor(leaf, element, outerRef),
    };
    return byDeclaredOrder(read, element, what, on);
  };

  const checked = (condition: unknown, what: string): Query.ElementCondition => {
    refuseMember(condition);
    const c = condition as Query.Condition;
    if ("or" in c) return { or: c.or.map((inner) => checked(inner, what)) };
    if ("and" in c) return { and: c.and.map((inner) => checked(inner, what)) };
    if ("not" in c) return { not: checked(c.not, what) };
    if ("operand" in c && Query.Operand.leaf(c.operand) === leaf) return c as Query.ElementCondition;
    throw new Error(
      `${what}: the filter compares the element it is given. Put a condition on the row, or ` +
        `on an association, beside it: Condition.and(r.name.eq(...), r.tags.some(...)).`,
    );
  };

  const conditionsOf = (filter: unknown, what: string): readonly Query.ElementCondition[] => {
    if (filter === undefined) return [];
    if (typeof filter !== "function")
      throw new Error(
        `${what} takes a filter over one element ((element) => element.eq(...)), got ` +
          `${JSON.stringify(filter)}.`,
      );
    return [checked((filter as (element: any) => unknown)(elementRef(what)), what)];
  };
  const kind = Column.info(element).kind as Column.ScalarKind;
  const arm = (conditions: readonly Query.ElementCondition[]): Query.Condition => ({
    element: { of: operandOf(ref), kind, conditions },
  });
  return {
    some: (filter?: unknown) => arm(conditionsOf(filter, `some on ${on}`)),
    none: (filter?: unknown): Query.Condition => ({
      not: arm(conditionsOf(filter, `none on ${on}`)),
    }),
    every: (filter: unknown): Query.Condition => {
      const what = `every on ${on}`;
      if (filter === undefined)
        throw new Error(`${what} takes a filter; without one it holds for every array.`);
      return { not: arm(conditionsOf(filter, what).map((not) => ({ not }))) };
    },
  };
};

/** The array operators (array-columns.md "The operator surface"), built
 * from their signatures: element arguments are encoded through the element
 * column at the door. The four containment tests are boolean derivations
 * used as filters. */
const arrayOperators = (ref: object, schema: Column.Any, on: string) => {
  const element = Column.elementOf(schema)!;
  const encode = (value: unknown, what: string): unknown => {
    if (value === null || value === undefined)
      throw new Error(
        `${what}: the element is ${value}; the database matches a null element against nothing.`,
      );
    return Column.encode(element, value);
  };
  const encodeAll = (values: unknown, what: string): readonly unknown[] => {
    if (!Array.isArray(values)) throw new Error(`${what} takes an array of elements.`);
    return values.map((value) => encode(value, what));
  };
  const list = (signature: Derived.Signature, verb: string) => (values: unknown) => {
    const what = `${verb} on ${on}`;
    return applySignature(signature, Column.Boolean, ref, { list: encodeAll(values, what) }, what);
  };
  const tests = {
    has: (value: unknown) => {
      const what = `has on ${on}`;
      return applySignature(ArrayOperators.has, Column.Boolean, ref, { value: encode(value, what) }, what);
    },
    contains: list(ArrayOperators.contains, "contains"),
    containedBy: list(ArrayOperators.containedBy, "containedBy"),
    overlaps: list(ArrayOperators.overlaps, "overlaps"),
  };
  // An element an array of this column can hold, null for a nullable one.
  const held = (value: unknown, what: string): unknown =>
    value === null && Column.isNullable(element) ? null : encode(value, what);
  const joined = (verb: string, values: unknown) => {
    const what = `${verb} on ${on}`;
    if (!Array.isArray(values)) throw new Error(`${what} takes an array of elements.`);
    return applySignature(
      ArrayOperators.concat,
      schema,
      ref,
      { list: values.map((value) => held(value, what)) },
      what,
    );
  };
  const fold = (verb: "min" | "max" | "sum" | "avg") => () => {
    const what = `${verb} on ${on}`;
    const { kind, order } = Column.info(element);
    const picks = verb === "min" || verb === "max";
    if (order === "declaration") refusePositional(verb, `the elements of ${on}`);
    const folded = Query.Aggregate.kindOf(verb, kind);
    if (folded === undefined || kind === "boolean")
      throw new Error(`${what}: ${kind} elements have no ${verb}.`);
    return applySignature(
      ArrayOperators[verb],
      picks ? element : Column.ofKind(folded),
      ref,
      {},
      what,
    );
  };
  const unordered = (verb: string) => (): never => {
    throw new Error(
      `${verb} on ${on}: a whole array has no order here; compare its length() or one element, at(i).`,
    );
  };
  return {
    [ArrayOperators.tests]: tests,
    has: (value: unknown) => predicateOf(tests.has(value)),
    contains: (values: unknown) => predicateOf(tests.contains(values)),
    containedBy: (values: unknown) => predicateOf(tests.containedBy(values)),
    overlaps: (values: unknown) => predicateOf(tests.overlaps(values)),
    length: () => applySignature(ArrayOperators.length, Column.Int32, ref, {}, `length on ${on}`),
    at: (index: unknown) => {
      const what = `at on ${on}`;
      if (typeof index !== "number" || !Number.isSafeInteger(index))
        throw new Error(
          `${what} takes a whole number: 0 is the first element, -1 the last.`,
        );
      return byDeclaredOrder(
        applySignature(ArrayOperators.at, element, ref, { index }, what),
        element,
        what,
        on,
      );
    },
    append: (value: unknown) => joined("append", [value]),
    concat: (values: unknown) => joined("concat", values),
    remove: (value: unknown) => {
      const what = `remove on ${on}`;
      return applySignature(ArrayOperators.remove, schema, ref, { value: held(value, what) }, what);
    },
    min: fold("min"),
    max: fold("max"),
    sum: fold("sum"),
    avg: fold("avg"),
    ...elementTests(ref as OperandRef, element, on),
    gt: unordered("gt"),
    gte: unordered("gte"),
    lt: unordered("lt"),
    lte: unordered("lte"),
    like: unordered("like"),
  };
};

const criteriaConditions = (
  model: any,
  criteria: { [prop: string]: unknown },
): Query.Condition[] =>
  Object.entries(criteria)
    // An explicitly-undefined value means "not provided" (optional request
    // params), never `= undefined` — the entry contributes no filter. null
    // means IS NULL. Values are encoded through the column at the door
    // (wire form in the IR), like the ref builders do. An array means `in`
    // over its members, except on a json or an array column, where an
    // array is one value (their `in` is the ref form, `d.col.in([...])`):
    // the criteria type admits the array as a value there, so the runtime
    // must read it the same way.
    .filter(([, value]) => value !== undefined)
    .map(([prop, value]) => {
      const column = Reflect_.columnOf(model, prop);
      const schema = Reflect_.of(model).columns[prop];
      if (
        schema !== undefined &&
        Column.info(schema).polymorphicRef !== undefined
      )
        throw new Error(
          `"${prop}" on ${Reflect_.of(model).name} is a polymorphic reference column; read or ` +
            `filter it through its association member, or test it with isNull().`,
        );
      const operand: Query.StatementOperand = { column };
      if (value === null) return { operand, op: "isNull", value: null };
      const kind = schema === undefined ? undefined : Column.info(schema).kind;
      if (Array.isArray(value) && kind !== "json" && kind !== "array")
        return {
          operand,
          op: "in",
          value: value.map((v) => Column.encode(schema, v)),
        };
      return { operand, op: "eq", value: Column.encode(schema, value) };
    });

const whereConditions = (model: any, argument: unknown): Query.Condition[] => {
  const conditions =
    typeof argument === "function"
      ? [argument(whereRefs(model)) as Query.Condition]
      : typeof argument === "object" &&
          argument !== null &&
          // Branded condition VALUES ride through as-is (never criteria
          // translation): forwarded natives and custom conditions.
          (nativeBrand in argument || CustomCondition.ref in argument)
        ? [argument as unknown as Query.Condition]
        : criteriaConditions(model, argument as { [prop: string]: unknown });
  // Builders can nest natives through combinators, where the table phantom
  // has been erased — validate every entry point uniformly.
  assertConditions(Reflect_.of(model).table, conditions);
  return conditions;
};

// ---------------------- aggregate preloads (runtime) ----------------------
// aggregate-preloads.md. Aggregate demands ride include values under
// Record.ts's aggKey (entry arrays: { agg, pick?, expr? }), with a combined
// value's record branch under recordsKey. These helpers are shared with the
// record side: pick resolution (markers and handle verbs alike), the
// serving identity, and the in-memory fold a loaded record branch serves
// aggregate demands with.

const aggEntriesOfValue = (value: any): readonly any[] =>
  (typeof value === "object" || typeof value === "function") &&
  value !== null &&
  aggKey in value
    ? (value[aggKey] as readonly any[])
    : [];

const recordPartOfValue = (value: any): unknown =>
  (typeof value === "object" || typeof value === "function") &&
  value !== null &&
  aggKey in value
    ? value[recordsKey]
    : value;

/** Two aggregate entries are the same demand when verb, pick (by FUNCTION
 * identity — the same marker folded in along two paths, the diamond), and
 * scope expression agree. Identical demands authored separately slip
 * through (picks are functions; structural identity stops here) and
 * collapse at resolve time by serveKey instead. */
const sameAggEntry = (a: any, b: any): boolean =>
  a.agg === b.agg &&
  a.pick === b.pick &&
  a.options === b.options &&
  (a.expr == null) === (b.expr == null) &&
  (a.expr == null || Scope.exprEqual(a.expr, b.expr));

/** What an aggregate pick resolved to: a column (with its property, for
 * serving and decoding) or a derivation over one (no property; it decodes
 * through its output column). A scalar-rooted derived ref is refused: an
 * aggregate over an association scalar has no group form. */
type AggregablePick = {
  readonly operand: Query.LocalOperand;
  readonly kind: Column.Kind | undefined;
  readonly prop?: string;
  readonly column?: string;
  readonly schema?: Column.Any;
};

/** `what` labels refusals; `agg` is the aggregate verb itself when the
 * label is descriptive (a plural-path scalar, a preload demand), so the
 * min/max refusals reach every caller. */
const aggregablePick = (
  model: any,
  ref: unknown,
  what: string,
  agg: string = what,
): AggregablePick => {
  const name = Reflect_.of(model).name;
  if (ref !== null && typeof ref === "object" && refKindSym in ref && ref[refKindSym] === "array")
    throw new Error(
      `${what} on model ${name} picks a whole array; pick its length() or one element, at(i).`,
    );
  if (ref !== null && typeof ref === "object" && operandSym in ref && positionalSym in ref)
    refusePositional(agg, (ref[positionalSym] as Positional).what);
  if (
    ref !== null &&
    typeof ref === "object" &&
    operandSym in ref &&
    !(scalarSym in ref)
  ) {
    const schema = (ref as any)[refSchemaSym] as Column.Any;
    return {
      operand: (ref as any)[operandSym] as Query.LocalOperand,
      kind: (ref as any)[refKindSym] as Column.Kind | undefined,
      schema,
    };
  }
  if (ref === null || typeof ref !== "object" || !(columnSym in ref))
    throw new Error(
      `${what} on model ${name} must pick a column reference or a ` +
        `derivation over one (association scalars cannot aggregate).`,
    );
  const prop = (ref as any)[propSym] as string;
  refuseDeclaredAggregate(model, prop, agg);
  const schema = Reflect_.of(model).columns[prop];
  return {
    operand: { column: (ref as any)[columnSym] as string },
    kind: schema === undefined ? undefined : Column.info(schema).kind,
    prop,
    column: (ref as any)[columnSym] as string,
    schema,
  };
};

/** One aggregate verb call, resolved against the model whose rows it
 * folds. */
export type ResolvedVerb = {
  readonly spec: Query.ScalarAggregate;
  /** The property a bare column pick names; a derived pick has none and
   * decodes through its output column. */
  readonly prop: string | undefined;
  /** The column the value is in the domain of: a min's or max's operand's,
   * an array of a pluck's. */
  readonly schema: Column.Any | undefined;
  /** What the call reads, as an aggregate preload is keyed by it: the
   * column, and a pluck's order and distinct as written. Undefined when a
   * derivation is part of it, which no preload serves. */
  readonly identity: string | undefined;
};

export const resolveAggregate = (
  model: any,
  verb: Query.Aggregate.Verb,
  pick: unknown,
  options: unknown,
  what: string,
): ResolvedVerb => {
  if (verb === "count")
    return { spec: { agg: "count", kind: "int64" }, prop: undefined, schema: undefined, identity: "" };
  if (typeof pick !== "function")
    throw new Error(
      `${what} takes a column pick, got ${JSON.stringify(pick)}.`,
    );
  const ref = (pick as (refs: any) => any)(whereRefs(model));
  const picked = aggregablePick(model, ref, what, verb);
  if (verb === "pluck") return resolvePluck(model, ref, picked, options, what);
  return {
    spec: { agg: verb, operand: picked.operand, kind: Query.Aggregate.kindOf(verb, picked.kind) },
    prop: picked.prop,
    schema: verb === "min" || verb === "max" ? picked.schema : undefined,
    identity: picked.column,
  };
};

/** A `pluck`'s options as every grain takes them: `order` holds what
 * `order()` takes, one tuple of it or a list of them. */
type AuthoredOrder = {
  readonly pick: (refs: any) => any;
  readonly direction: "asc" | "desc";
  readonly nulls: "first" | "last" | undefined;
};
const pluckOptions = (
  options: unknown,
  what: string,
): { readonly order: readonly AuthoredOrder[]; readonly distinct: boolean } => {
  if (options === undefined) return { order: [], distinct: false };
  const { order = [], distinct = false } = (options ?? {}) as {
    readonly order?: unknown;
    readonly distinct?: unknown;
  };
  if (
    typeof options !== "object" ||
    Scope.isExpr(options) ||
    typeof distinct !== "boolean" ||
    !Array.isArray(order)
  )
    throw new Error(
      `${what} takes { order, distinct } as its options, got ${JSON.stringify(options)}.`,
    );
  const entries = typeof order[0] === "function" ? [order] : order;
  return {
    distinct,
    order: entries.map((entry) => {
      const [pick, direction = "asc", placement] = Array.isArray(entry) ? entry : [];
      if (typeof pick !== "function" || (direction !== "asc" && direction !== "desc"))
        throw new Error(
          `${what}: \`order\` takes what order() takes, as a tuple or a list of tuples: ` +
            `[(m) => m.createdAt, "desc"].`,
        );
      const nulls = placement?.nulls;
      if (nulls !== undefined && nulls !== "first" && nulls !== "last")
        throw new Error(
          `${what}: \`nulls\` is "first" or "last", got ${JSON.stringify(nulls)}.`,
        );
      return { pick, direction, nulls };
    }),
  };
};

const refuseDistinctOrder = (what: string): never => {
  throw new Error(
    `${what}: distinct values can be ordered by the value itself only; ordering them by ` +
      `another one has no single answer, since equal values may come from several rows.`,
  );
};

/** `pluck` as an aggregate (array-columns.md): the picked values of a set of
 * rows as one array, in the authored order and then by the value itself, so
 * the array is one defined value. */
const resolvePluck = (
  model: any,
  ref: any,
  { operand, kind, prop, column }: AggregablePick,
  options: unknown,
  what: string,
): ResolvedVerb => {
  if (kind === undefined || kind === "json" || kind === "array")
    throw new Error(
      `${what} picks a ${kind === "json" ? "json value" : "column of no declared kind"}, which ` +
        `cannot be an array's element. Pick a scalar field of it (at(...)), or load the records.`,
    );
  const { order, distinct } = pluckOptions(options, what);
  const refs = whereRefs(model);
  const own = orderOperands(model, ref, what)[0]!;
  const authored = order.map(({ pick, ...entry }) => {
    const by = pick(refs);
    const operands = orderOperands(model, by, what);
    if (operands.some(Query.Operand.hasScalar))
      throw new Error(
        `${what} is ordered by an association value; its order reads the row's own columns.`,
      );
    if (distinct && !operands.every((operand) => Query.Operand.same(operand, own)))
      refuseDistinctOrder(what);
    return { ...entry, column: by[columnSym] as string | undefined, operands };
  });
  const entries = [
    ...authored.flatMap(({ operands, direction, nulls }) =>
      operands.map((operand) => ({
        operand,
        direction,
        ...(nulls === undefined ? {} : { nulls }),
      })),
    ),
    ...(authored.some(({ operands }) => operands.some((by) => Query.Operand.same(by, own)))
      ? []
      : [{ operand: own, direction: "asc" as const }]),
  ] as readonly Query.OrderEntry<Query.LocalOperand>[];
  const spec: Query.PluckAggregate = {
    agg: "pluck",
    operand,
    kind: "array",
    element: kind,
    order: entries.map((entry) => Reflect_.placed(model, entry)),
    ...(distinct ? { distinct } : {}),
  };
  return {
    spec,
    prop,
    schema: pluckedColumn(Reflect_.of(model).columnsByName, spec),
    identity:
      column === undefined || authored.some((entry) => entry.column === undefined)
        ? undefined
        : JSON.stringify([
            column,
            ...authored.map((entry) => [entry.column, entry.direction, entry.nulls ?? "last"]),
            distinct,
          ]),
  };
};

/** By element, apart for elements as they are and made nullable: one shared
 * constructor (`Column.String`) can be a column's and a derivation's output. */
const arrayColumns = {
  plain: new WeakMap<object, Column.Any>(),
  nullable: new WeakMap<object, Column.Any>(),
};
/** The array column a pluck's value is one of: its elements are the picked
 * column's, or a derivation's output, which can be NULL. */
const pluckedColumn = (
  columns: { readonly [column: string]: Column.Any },
  { operand, element }: Query.PluckAggregate,
): Column.Any => {
  const name = Query.Operand.columnName(operand);
  const picked =
    name !== undefined
      ? columns[name]
      : "derived" in operand
        ? Derived.outputOf(operand.derived)
        : undefined;
  const source = picked ?? Column.ofKind(element);
  const asIs = (name !== undefined && picked !== undefined) || Column.isNullable(source);
  const cache = asIs ? arrayColumns.plain : arrayColumns.nullable;
  const known = cache.get(source);
  if (known !== undefined) return known;
  const array: Column.Any = Column.Array(asIs ? (source as any) : Column.Nullable(source as any));
  cache.set(source, array);
  return array;
};

/** The serving identity of one aggregate demand: verb, what it reads
 * (`ResolvedVerb.identity`), and the
 * order-free scope SET (a stored entry's single and-set / an access
 * chain). Exact identity is the whole rule — an aggregate is ONE value
 * over ONE row set, so the record side's subset matching has no analogue
 * (there are no rows to re-filter). */
export const aggregateServeKey = (
  agg: string,
  identity: string,
  set: readonly Scope.RuntimeEntry[],
): string => `${agg}(${identity})|${Scope.setKey(set)}`;

/** SQL aggregate semantics over ALREADY-MATERIALIZED records (decoded
 * property values) — how a loaded record branch serves an aggregate
 * demand. NULL data never contributes; the empty set is count 0 and null
 * for every other verb; min/max order by the column's declared kind
 * (Column.compare accepts decoded values — a raw driver Date never appears
 * here), and text by `text`, the collation the record's adapter has for
 * the column (text-ordering.md). */
export const foldAggregate = (
  agg: Query.Aggregate.Reduction,
  records: readonly any[],
  prop: string | undefined,
  column?: Column.Any,
  text?: Collation,
): unknown => {
  if (agg === "count") return records.length;
  const values = records
    .map((record) => record[prop!])
    .filter((value) => value !== null && value !== undefined);
  if (values.length === 0) return null;
  if (agg === "sum") return values.reduce((a: any, b: any) => a + b, 0);
  if (agg === "avg")
    return (
      (values.reduce((a: any, b: any) => a + b, 0) as number) / values.length
    );
  const kind = column === undefined ? undefined : Column.info(column).kind;
  const before = (x: unknown, y: unknown) => {
    if (text !== undefined && typeof x === "string" && typeof y === "string" && (kind === "text" || kind === undefined))
      return text.compare(x, y) < 0;
    const order = Column.compare(kind, x, y);
    return order !== undefined ? order < 0 : (x as any) < (y as any);
  };
  return values.reduce((a, b) =>
    agg === "min" ? (before(b, a) ? b : a) : before(a, b) ? b : a,
  );
};

const isScopedValue = (value: unknown): boolean =>
  Scope.isExpr(value) ||
  (typeof value === "object" && value !== null && Scope.scopedKey in value);

const scopedChildren = (value: any): object => {
  if (Scope.isExpr(value)) return {};
  const children = { ...value };
  delete children[Scope.scopedKey];
  return children;
};

const exprOf = (value: any): any =>
  Scope.isExpr(value) ? value : value[Scope.scopedKey];

/** One key's RECORD values merged (today's forms: expr, scoped, children). */
const mergeValues = (previous: any, next: any): any => {
  const previousScoped = isScopedValue(previous);
  const nextScoped = isScopedValue(next);
  if (previousScoped && nextScoped) {
    // Scoped + scoped: OR the branches — the union loads once and serves
    // both components (the same set semantics as an authored Model.or).
    // Identical expressions dedupe, so diamond composition (one spec
    // folded in along two paths) stays a single branch.
    const previousExpr = exprOf(previous);
    const nextExpr = exprOf(next);
    const expr = Scope.exprEqual(previousExpr, nextExpr)
      ? previousExpr
      : { [Scope.exprBrand]: { kind: "or", exprs: [previousExpr, nextExpr] } };
    const children = mergeIncludes(
      scopedChildren(previous),
      scopedChildren(next),
    );
    return hasDemands(children)
      ? { [Scope.scopedKey]: expr, ...children }
      : expr;
  }
  if (previousScoped || nextScoped) {
    // A scope on the member itself beside a target's entry: the rule below
    // would drop the scope, so it is refused here, before it is gone.
    if (entriesKey in Object(previousScoped ? next : previous))
      throw new Error(
        `A scope on a polymorphic member cannot merge with Preload.is(...) entries: ` +
          `a scope belongs to one model, so put it in that target's entry, ` +
          `Preload.is(Target, scope).`,
      );
    // Full-set + scoped: the full set serves every subset, so keep the
    // plain (broader) entry and fold the scoped entry's children in.
    const scoped = previousScoped ? previous : next;
    const plain = previousScoped ? next : previous;
    return mergeIncludes(plain, scopedChildren(scoped));
  }
  return mergeIncludes(previous, next);
};

/** One key's values merged — the full rule (aggregates + records).
 * Aggregate entries accumulate as a SET — never OR (each entry is one
 * value over one row set; an OR-merged scope would compute a union
 * aggregate serving neither component). Record parts merge by the record
 * rules and ride under recordsKey when both worlds are present. */
const mergeTop = (previous: any, next: any): any => {
  const previousAggs = aggEntriesOfValue(previous);
  const nextAggs = aggEntriesOfValue(next);
  if (previousAggs.length > 0 || nextAggs.length > 0) {
    const entries = [...previousAggs];
    for (const entry of nextAggs)
      if (!entries.some((existing) => sameAggEntry(existing, entry)))
        entries.push(entry);
    const previousRecords = recordPartOfValue(previous);
    const nextRecords = recordPartOfValue(next);
    const records =
      previousRecords === undefined
        ? nextRecords
        : nextRecords === undefined
          ? previousRecords
          : mergeValues(previousRecords, nextRecords);
    return records === undefined
      ? { [aggKey]: entries }
      : { [recordsKey]: records, [aggKey]: entries };
  }
  return mergeValues(previous, next);
};

/** An ARRAY include value is an inline merge — the single-literal spelling
 * of what chained includes calls do, folded left. (The type twin is
 * Record.ts's NormalizeValue.) */
export const normalizeIncludeValue = (value: unknown): unknown => {
  if (!Array.isArray(value)) return value;
  if (value.length === 0)
    throw new Error(
      `An empty include-demand array loads nothing — remove the entry or ` +
        `add a demand.`,
    );
  return value.reduce((merged, demand) => mergeTop(merged, demand));
};

/** The two overloads of every include door meet here: an array argument
 * is the list, a tree is a list of one. The fold is left to right. An
 * empty array is refused, the `normalizeIncludeValue` precedent. */
export const includeTreesOf = (
  model: any,
  argument: unknown,
): readonly unknown[] => {
  if (!Array.isArray(argument)) return [argument];
  if (argument.length === 0)
    throw new Error(
      `includes([]) on model ${Reflect_.of(model).name} loads nothing; pass at least one tree.`,
    );
  return argument;
};

/** One include-door argument folded onto an already-merged tree, left to
 * right: what `includes` and `record.include` both do. */
export const foldIncludeArgument = (
  model: any,
  base: unknown,
  argument: unknown,
): unknown =>
  includeTreesOf(model, argument).reduce<unknown>(
    (merged, tree) => mergeIncludes(merged, tree),
    base,
  );

export const mergeIncludes = (base: any, extra: any): any => {
  const merged: any = { ...base };
  for (const key of Object.keys(extra ?? {})) {
    // Below the root neither side has been normalized yet: both may be
    // arrays.
    const previous = normalizeIncludeValue(merged[key]);
    const next = normalizeIncludeValue(extra[key]);
    merged[key] = previous === undefined ? next : mergeTop(previous, next);
  }
  // Annotation specs append in composition order; keys fold last-wins when
  // the picks run at resolve (annotations.md "Conflicts"). Symbol keys are
  // invisible to Object.keys, so the slot merges explicitly.
  const slot = extra?.[annotationsKey];
  if (slot !== undefined)
    merged[annotationsKey] = [...(base?.[annotationsKey] ?? []), ...slot];
  // The mark of a polymorphic member's entries (polymorphic-narrowing.md):
  // the targets named on either side. The entries themselves are string
  // keys and merged above, target by target. A side with no mark is a
  // whole load: it asked for every target whole, so it absorbs the scope
  // of each entry, and the mark remembers it for entries merged later.
  if (entriesKey in Object(base) || entriesKey in Object(extra)) {
    const names = new Set([base, extra].flatMap((side) => side?.[entriesKey] ?? [everyTarget]));
    merged[entriesKey] = [...names];
    if (names.has(everyTarget))
      for (const name of names) if (name in merged) merged[name] = mergeTop({}, normalizeIncludeValue(merged[name]));
  }
  return merged;
};

/** Whether a child tree carries anything to load: a string key, or the
 * annotation slot (symbol keys are invisible to Object.keys). */
const hasDemands = (tree: object): boolean =>
  Object.keys(tree).length > 0 || annotationsKey in tree;

// ------------------------ scope → conditions -----------------------------

const sameEntries = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a === b || (a.length === b.length && a.every((entry, i) => entry === b[i]));

const sameIncludes = (
  a: { readonly [key: string]: unknown },
  b: { readonly [key: string]: unknown },
): boolean => {
  if (a === b) return true;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k])
  );
};

/** The first-application probe — the conditions-only contract's source of
 * truth (forwarded-scopes.md): apply the def, diff the relation's state;
 * anything but conditions moved is a loud refusal, and the conditions diff
 * must be APPEND-ONLY (the input's stay a prefix of the output's — a body
 * returning an unrelated or rebuilt relation is not a filter over `q`).
 * Returns the appended conditions: the same diff the chain wrapper reads
 * the scope's condition group from — one mechanism, two consumers. */
const scopeBodyConditions = (
  model: any,
  name: string,
  before: State,
  result: any,
): readonly Query.Condition[] => {
  const modelName = Reflect_.of(model).name;
  const after: State | undefined = result?.[relState];
  if (!after)
    throw new Error(
      `Scope "${name}" on model ${modelName} did not return a relation.`,
    );
  // Identity first: a rebuilt/unrelated relation trips MANY diffs at once
  // (fresh order array, no adapter, other model), and "not a filter over
  // your argument" is the diagnosis that names the actual mistake.
  if (
    after.model !== before.model ||
    after.conditions.length < before.conditions.length ||
    before.conditions.some((c, i) => after.conditions[i] !== c)
  )
    throw new Error(
      `Scope "${name}" on model ${modelName} returned a relation not built ` +
        `from the one its body received — a scope body is a filter over ` +
        `its argument (\`(q) => q.where(...)\`).`,
    );
  const moved = !sameEntries(after.order, before.order)
    ? "sets order"
    : after.limit !== before.limit
      ? "sets limit"
      : after.offset !== before.offset
        ? "sets offset"
        : after.lock !== before.lock
          ? "sets a lock"
        : !sameIncludes(after.includes, before.includes)
          ? "adds includes"
          : after.adapter !== before.adapter
            ? "moves the adapter"
            : undefined;
  if (moved !== undefined)
    throw new Error(
      `Scope "${name}" on model ${modelName} ${moved} — a scope body may ` +
        `move conditions and nothing else. A canned query (filter + ` +
        `order/limit) is a static method; a named include demand is a ` +
        `Preload spec.`,
    );
  return after.conditions.slice(before.conditions.length);
};

/** The group a scope call emits: its resolved conditions as an ordinary
 * `and` group carrying the call's identity as an inert, symbol-keyed annex
 * (`Query.scope` — forwarded-scopes.md). Every call is annexed, a
 * zero-condition scope included (`{ and: [] }` is TRUE in every executor):
 * the call still forwards, and the receiving side's def may resolve it to
 * real conditions. */
const scopeGroup = (
  model: any,
  name: string,
  args: readonly unknown[],
  conditions: readonly Query.Condition[],
): Query.Condition => ({
  and: conditions,
  [Query.scope]: { name, args, model: Reflect_.of(model).name },
});

/** Conditions a scope call implies: apply the definition to a fresh relation
 * of the target, read the appended conditions off through the probe (the
 * conditions-only contract means there is nothing else to read), and wrap
 * them in the call's annexed group — exactly what a chain call emits. */
const scopeCallConditions = (
  target: any,
  entry: Scope.RuntimeEntry,
): readonly Query.Condition[] => {
  const def = Reflect_.scopeDefs(target)[entry.name];
  if (!def)
    throw new Error(
      `Unknown scope "${entry.name}" on model ${Reflect_.of(target).name}.`,
    );
  const fresh = create(target);
  const applied = def(fresh);
  const relation =
    typeof applied === "function" ? applied(...entry.args) : applied;
  const conditions = scopeBodyConditions(
    target,
    entry.name,
    fresh[relState],
    relation,
  );
  return [scopeGroup(target, entry.name, entry.args, conditions)];
};

export const scopeChainConditions = (
  target: any,
  chain: readonly Scope.RuntimeEntry[],
): Query.Condition[] =>
  chain.flatMap((entry) => [...scopeCallConditions(target, entry)]);

const dnfCondition = (
  target: any,
  dnf: Scope.RuntimeDNF,
): Query.Condition | undefined => {
  const branches = dnf.map((andSet) => {
    const conditions = andSet.flatMap((entry) => [
      ...scopeCallConditions(target, entry),
    ]);
    return conditions.length === 1 ? conditions[0]! : { and: conditions };
  });
  return branches.length === 1 ? branches[0] : { or: branches };
};

// --------------------------- include resolve ----------------------------

/** Resolves one branch's aggregate entries: pick → column, scope expression
 * → a SINGLE and-set (an OR expression is refused — handle access paths
 * are AND-chains of scope calls, so the loaded value would have no access
 * path), and the correlated scalar rooted at the parent table — the SAME
 * emission as the where-side verbs (stepLevels/buildScalar), so the
 * refusal matrix (`via` layouts, self-referential shadowing, unsettled
 * code-split targets) is inherited, not invented.
 * Entries deduplicate by serveKey (merge can only dedupe by pick identity;
 * separately-authored identical demands collapse here). */
const resolveAggregates = (
  model: any,
  key: string,
  association: Association.Targeted,
  target: any,
  entries: readonly any[],
): ResolvedAggregate[] => {
  const meta = Reflect_.of(model);
  const resolved = new Map<string, ResolvedAggregate>();
  for (const entry of entries) {
    const what = `preloaded ${entry.agg} on "${key}" of ${meta.name}`;
    const { spec, prop, identity } = resolveAggregate(
      target,
      entry.agg,
      entry.pick,
      entry.options,
      what,
    );
    if (identity === undefined)
      throw new Error(
        `${what}: a derived pick${entry.agg === "pluck" ? " or a derived order" : ""} cannot be ` +
          `served; an aggregate preload's served overload is keyed on column names (derived-values.md). ` +
          `Compute it on a relation instead: Target.on(adapter).where(...).` +
          `${entry.agg}(...).`,
      );
    let set: readonly Scope.RuntimeEntry[] = [];
    let inner: Query.Condition[] = [];
    if (entry.expr != null) {
      const dnf = Scope.dnfOf(entry.expr);
      if (dnf.length !== 1)
        throw new Error(
          `${what}: an OR scope expression cannot key an aggregate preload ` +
            `— handle access paths are AND-chains of scope calls, so the ` +
            `loaded value would have no access path. Load each branch as ` +
            `its own aggregate.`,
        );
      set = dnf[0]!;
      inner = set.flatMap((call) => [...scopeCallConditions(target, call)]);
    }
    const scope: RefScope = { token: {}, table: meta.table };
    const levels = stepLevels({ source: model, key, association }, what);
    assertNoShadow(scope, levels, what);
    const scalar = buildScalar(scope, levels, spec, inner);
    const serveKey = aggregateServeKey(entry.agg, identity, set);
    if (resolved.has(serveKey)) continue;
    // Indexed, not serveKey-based: the alias is a SQL identifier (Postgres
    // silently truncates those at 63 bytes, which would break the value
    // lookup) and only needs uniqueness within this resolve.
    const alias = `$agg:${key}:${resolved.size}`;
    resolved.set(serveKey, {
      agg: entry.agg,
      serveKey,
      alias,
      node: { key, kind: "aggregate", alias, parentTable: meta.table, scalar },
      decode: (rawValue) => decodeAggregate(target, spec, prop, rawValue),
    });
  }
  return [...resolved.values()];
};

// The resolve pass: resolves all (possibly code-split) association targets
// up front, in parallel, so IR construction itself stays synchronous.
// Module-load promises (`resolveTarget`, `resolveHops`, `polymorphicTargets`)
// stay memoized promises consumed through `Effect.promise`: an import
// failure is a defect.
export const resolveIncludes: (
  model: any,
  includes: unknown,
) => Effect.Effect<ResolvedTree> = Effect.fn("orm.Relation.resolveIncludes")(
  function* (model: any, includes: unknown) {
    const meta = Reflect_.of(model);
    if (entriesKey in Object(includes ?? {}))
      throw new Error(
        `includes on model ${meta.name}: ${entryNames(includes)} is the value of a ` +
          `polymorphic member, not an include tree. Write it under the member's name.`,
      );
    const entries = Object.entries(
      (includes ?? {}) as { [key: string]: unknown },
    );
    const resolved = yield* Effect.forEach(
      entries,
      ([key, rawValue]) => resolveEntry(model, meta, key, rawValue),
      { concurrency: "unbounded" },
    );
    const tree: {
      [key: string]: any;
      [annotationsKey]?: readonly ResolvedAnnotation[];
      [specsKey]?: readonly AnnotationSpec[];
    } = {};
    for (const [key, entry] of resolved) tree[key] = entry;
    // The annotation slot: the picks run HERE, at include time, against the
    // model of the resolving position (the root, or the association's target
    // one level down), never at spec creation (annotations.md).
    const specs = (includes as any)?.[annotationsKey] as
      | readonly AnnotationSpec[]
      | undefined;
    if (specs !== undefined && specs.length > 0) {
      tree[annotationsKey] = resolveAnnotationSpecs(
        model,
        specs,
        `includes on model ${meta.name}`,
      );
      tree[specsKey] = specs;
    }
    return tree as ResolvedTree;
  },
);

/** `Preload.is(A, …), Preload.is(B, …)`: an entries value as a refusal
 * names it. */
const entryNames = (value: unknown): string =>
  (value as { readonly [entriesKey]: readonly string[] })[entriesKey]
    .filter((name) => name !== everyTarget)
    .map((name) => `Preload.is(${name}, …)`)
    .join(", ");

/** One single-target include value resolved against its target: the scope
 * it filters by, the children it loads, and the same two as the IR carries
 * them. What a singular or plural member's record node and one target of
 * a polymorphic node share. */
const resolveBranch = (
  target: any,
  value: unknown,
): Effect.Effect<ResolvedBranch & { readonly ir: Query.TargetBranch }> =>
  Effect.gen(function* () {
    const scoped = isScopedValue(value);
    const expr = scoped ? exprOf(value) : null;
    const children = yield* resolveIncludes(target, scoped ? scopedChildren(value) : value);
    const dnf = expr === null ? null : Scope.dnfOf(expr);
    const condition = dnf === null ? undefined : dnfCondition(target, dnf);
    return {
      target,
      dnf,
      children,
      ir: {
        scope: expr === null ? null : Scope.toScopeExpr(expr),
        conditions: condition === undefined ? [] : [condition],
        children: includeNodesOf(children),
        ...nodeAnnotations(children),
      },
    };
  });

/** A polymorphic member's include value resolved per declared target
 * (polymorphic-narrowing.md): `{}` loads every target whole, and each
 * `Preload.is(Target, value)` entry says what its own target loads, as
 * an include of a plain belongsTo to that target would. */
const resolvePolymorphicEntry = (
  model: any,
  meta: Reflect_.Meta,
  key: string,
  association: Association.PolymorphicBelongsTo<any>,
  raw: unknown,
): Effect.Effect<ResolvedInclude> =>
  Effect.gen(function* () {
    const member = `Polymorphic association "${key}" on model ${meta.name}`;
    if (aggEntriesOfValue(raw).length > 0)
      throw new Error(
        `${member} cannot carry an aggregate preload: the member is singular, so there is ` +
          `nothing to aggregate. Aggregate a target's plural member inside its entry, ` +
          `Preload.is(Target, { member: Preload.aggregate(...) }).`,
      );
    const value = (raw ?? {}) as { readonly [key: string]: unknown; readonly [entriesKey]?: readonly string[] };
    const targets = yield* Effect.promise(() =>
      Reflect_.polymorphicTargets(model, key, association),
    );
    const names = targets.map((cls) => Reflect_.of(cls).name);
    const marked = (value[entriesKey] ?? []).filter((name) => name !== everyTarget);
    const byHand = Object.keys(value).filter((name) => !marked.includes(name));
    if (isScopedValue(value) || annotationsKey in value || byHand.length > 0) {
      const named = byHand.find((name) => names.includes(name));
      throw new Error(
        named !== undefined
          ? `${member}: write Preload.is(${named}, value) for the target ${named}; an object ` +
              `keyed by a model name is not an include value.`
          : `${member} spans several models (${names.join(", ")}), and scopes, children and ` +
              `annotations belong to one. Write { ${key}: {} } to load every target whole, or ` +
              `{ ${key}: Preload.is(Target, value) } to say what one of them loads.`,
      );
    }
    const unknown = marked.find((name) => !names.includes(name));
    if (unknown !== undefined)
      throw new Error(
        `${member}: Preload.is(${unknown}, …) names a model that is not one of the member's ` +
          `targets (${names.join(", ")}).`,
      );
    const branches = yield* Effect.forEach(
      targets,
      (cls) =>
        Effect.gen(function* () {
          const name = Reflect_.of(cls).name;
          const entry = normalizeIncludeValue(value[name] ?? {});
          if (aggEntriesOfValue(entry).length > 0)
            throw new Error(
              `${member}: Preload.is(${name}, …) cannot be an aggregate preload; a row names at ` +
                `most one ${name}. Aggregate one of its plural members instead, ` +
                `Preload.is(${name}, { member: Preload.aggregate(...) }).`,
            );
          return { name, entry, branch: yield* resolveBranch(cls, entry) };
        }),
      { concurrency: "unbounded" },
    );
    const ref = Reflect_.polymorphicRef(model, key, association);
    return {
      association,
      target: undefined,
      targetsByType: new Map(branches.map(({ name, branch }) => [name, branch])),
      // A row of a scoped target that fails the scope is not loaded, so the
      // member as a whole cannot be read once any target is scoped: the
      // empty set of loaded sets, which serves no read of it.
      dnf: branches.some(({ branch }) => branch.dnf !== null) ? [] : null,
      children: {},
      node: {
        key,
        kind: "polymorphicBelongsTo",
        ref,
        targets: branches.map(({ name, entry, branch }): Query.PolymorphicTarget => {
          const idKind = Reflect_.referenceIdKind(branch.target, ref);
          const target = {
            type: name,
            model: name,
            table: Reflect_.of(branch.target).table,
            ...(idKind === undefined ? {} : { idKind }),
          };
          // `Preload.is(Target, {})` says no more than a whole load does.
          return isScopedValue(entry) || hasDemands(entry as object) ? { ...target, ...branch.ir } : target;
        }),
      },
      raw,
    };
  });

/** One include entry resolved to its tree node. A throw here is a defect:
 * every refusal below is deterministic per (program, models). */
const resolveEntry = (
  model: any,
  meta: Reflect_.Meta,
  key: string,
  rawValue: unknown,
): Effect.Effect<readonly [string, unknown]> =>
  Effect.gen(function* () {
    // Array values fold to their merge here too — nested branches reach
    // this recursion without passing through mergeIncludes.
    const raw = normalizeIncludeValue(rawValue);
    const association = meta.associations.get(key);
    if (!association)
      throw new Error(
        `Unknown association "${key}" on model ${meta.name} in includes(...).`,
      );
    // Aggregate entries split off before the record forms: the record part
    // of a combined value rides under recordsKey (absent for a bare marker).
    const aggEntries = aggEntriesOfValue(raw);
    const recordRaw = aggEntries.length > 0 ? recordPartOfValue(raw) : raw;
    if (association.kind === "polymorphicBelongsTo")
      return [key, yield* resolvePolymorphicEntry(model, meta, key, association, raw)] as const;
    if (entriesKey in Object(recordRaw ?? {}))
      throw new Error(
        `Association "${key}" on model ${meta.name} has one target, so it takes no ` +
          `${entryNames(recordRaw)}: write what the entry loads as the member's own value.`,
      );
    const target = yield* Effect.promise(() =>
      Association.resolveTarget(association),
    );
    if (
      aggEntries.length > 0 &&
      association.kind !== "hasMany" &&
      association.kind !== "hasManyThrough"
    )
      throw new Error(
        `Association "${key}" on model ${meta.name} is singular — aggregate ` +
          `preloads (count/sum/avg/min/max) apply to plural associations.`,
      );
    const aggregates =
      aggEntries.length > 0
        ? resolveAggregates(model, key, association, target, aggEntries)
        : undefined;
    if (recordRaw === undefined) {
      // Aggregate-only branch: no record node; the values ride the PARENT's
      // rows under their aliases and the store never materializes targets.
      return [
        key,
        {
          association,
          target,
          dnf: null,
          children: {},
          raw,
          aggregates,
        },
      ] as const;
    }
    const { dnf, children, ir } = yield* resolveBranch(target, recordRaw);
    const targetMeta = Reflect_.of(target);
    if (
      association.kind === "hasManyThrough" ||
      association.kind === "hasOneThrough"
    ) {
      // The through path encodes as ORDINARY nested nodes — so every adapter
      // batches it with machinery it already has; the IR gains nothing new.
      // Each hop contributes a hasMany over its join table (entered by the
      // entry fk) plus a belongsTo to the class its exit door targets: for
      // middle hops that is the shared node class (queried here, unlike the
      // pure fk-chain of the semi-join loads — nesting joins through pks,
      // which is what IncludeNode speaks), for the last hop the target.
      // Scope conditions and children ride the LAST node (target-space);
      // every outer node is bare routing. The outermost node is `hasMany`
      // even for hasOneThrough: a hasOne hop would attach ONE arbitrary join
      // row, and a scoped include could then read null while the lazy path
      // (which scans all join rows) finds a match — extraction to a
      // singular value happens in the preload store, walking `path`.
      const hopClasses = yield* Effect.promise(() =>
        Association.resolveHops(association),
      );
      const hops = Reflect_.throughHops(
        model,
        key,
        association,
        hopClasses,
        target,
      );
      const last = hops[hops.length - 1]!;
      // Innermost node: the target, reached by the last hop's exit door.
      let child: Query.IncludeNode = {
        key: last.outKey,
        kind: "belongsTo",
        model: targetMeta.name,
        table: targetMeta.table,
        foreignKey: last.outFk,
        ...ir,
      };
      const path: string[] = [last.outKey];
      for (let index = hops.length - 2; index >= 0; index -= 1) {
        const hop = hops[index]!;
        const next = hops[index + 1]!;
        const middle = yield* Effect.promise(() =>
          Association.resolveTarget(hop.outMember),
        );
        const middleMeta = Reflect_.of(middle);
        // The shared-node class's rows carry the next hop's join rows under
        // the join TABLE's name (there may be no member to borrow a name
        // from; extraction reads `path`, adapters nest verbatim).
        child = {
          key: hop.outKey,
          kind: "belongsTo",
          model: middleMeta.name,
          table: middleMeta.table,
          foreignKey: hop.outFk,
          scope: null,
          conditions: [],
          children: [
            {
              key: next.table,
              kind: "hasMany",
              model: next.model,
              table: next.table,
              foreignKey: next.inFk,
              scope: null,
              conditions: [],
              children: [child],
            },
          ],
        };
        path.unshift(hop.outKey, next.table);
      }
      const node: Query.IncludeNode = {
        key,
        kind: "hasMany",
        model: hops[0]!.model,
        table: hops[0]!.table,
        foreignKey: hops[0]!.inFk,
        scope: null,
        conditions: [],
        children: [child],
      };
      return [
        key,
        {
          association,
          target,
          dnf,
          children,
          node,
          raw,
          through: { path },
          ...(aggregates === undefined ? {} : { aggregates }),
        },
      ] as const;
    }
    // A has side whose named inverse is a polymorphic member rides through
    // it. Under the two-column layout the type filter is an ordinary
    // condition; under a single-column layout the node carries `via` and
    // adapters batch by computed refs. Scopes, children, and serving behave
    // like any single-target branch either way.
    const routing =
      association.kind === "belongsTo"
        ? undefined
        : Reflect_.polymorphicRouting(model, key, association, target);
    // A hasOne whose target is a relation (has-one-relation-target.md): the
    // node carries the relation's conditions, and `first` when it is
    // ordered. A scoped include of a first-row member means "the first
    // row, if it is in the scope" (what a scope call on the loaded member
    // gives): the scope's condition is applied AFTER the first row is
    // taken (`first.filter`), not to the candidates.
    const related = Reflect_.relationTarget(model, key, association);
    const first = related?.first;
    const node: Query.IncludeNode = {
      key,
      kind: association.kind,
      model: targetMeta.name,
      table: targetMeta.table,
      foreignKey:
        association.kind === "belongsTo"
          ? Reflect_.belongsToForeignKey(model, key, association)
          : (routing?.foreignKey ??
            Reflect_.hasForeignKey(model, key, association, target)),
      ...ir,
      conditions: [
        ...(first === undefined ? ir.conditions : []),
        ...(routing?.typeCondition === undefined
          ? []
          : [routing.typeCondition]),
        ...(related?.conditions ?? []),
      ],
      ...(routing?.via === undefined ? {} : { via: routing.via }),
      // The node's one order: of each parent's array on an ordered hasMany
      // (ordered-has-many.md), and the order the first row is taken under
      // on a first-row hasOne, which `first` marks.
      ...(first !== undefined
        ? { order: first.order, first: ir.conditions.length === 0 ? {} : { filter: ir.conditions } }
        : related?.order !== undefined
          ? { order: related.order }
          : {}),
    };
    return [
      key,
      {
        association,
        target,
        dnf,
        children,
        node,
        raw,
        ...(aggregates === undefined ? {} : { aggregates }),
      },
    ] as const;
  });

/** The nested annotation list of a resolved child tree, as the IR field. */
const nodeAnnotations = (
  children: ResolvedTree,
): { readonly annotations?: Query.Annotations } =>
  (children[annotationsKey]?.length ?? 0) === 0
    ? {}
    : {
        annotations: {
          entries: children[annotationsKey]!.map((entry) => entry.value),
        },
      };

// --------------------------- aggregation runtime -------------------------

const aggSym = Symbol("orm.aggRef");
const aggPropSym = Symbol("orm.aggRef.prop");

/** Decodes ONE column value through the column's own schema — group keys
 * and min/max results come from the column's domain, so they get the
 * column's codec (never the whole-row decode; only this value was
 * fetched). */
const columnDecoder = (
  model: any,
  prop: string,
): ((value: unknown) => unknown) => {
  const schema = Reflect_.of(model).columns[prop];
  if (!schema)
    throw new Error(
      `Unknown column property "${prop}" on model ${Reflect_.of(model).name}.`,
    );
  const decode = Schema.decodeUnknownSync(schema as any);
  return (value) => decode(value);
};

/** The entry-codec table for aggregate values (projection.md): `count`
 * decodes through a fixed integer codec, `sum`/`avg` through a fixed
 * numeric codec (`number | null` — the domain widens; pg returns numeric
 * sums as strings), `min`/`max` through the COLUMN's own codec `| null`
 * (the value comes from the column's domain), `pluck` through an array of
 * the column. Never bolted onto column schemas. */
export const decodeAggregate = (
  model: any,
  agg: Query.GroupAggregate,
  prop: string | undefined,
  raw: unknown,
): unknown => {
  if (agg.agg === "count")
    return Column.decode(Column.ofKind("int64"), raw ?? 0);
  if (agg.agg === "pluck")
    return Column.decode(
      pluckedColumn(Reflect_.of(model).columnsByName, agg),
      raw ?? Query.Aggregate.empty(agg.agg),
    );
  if (raw === null || raw === undefined) return null;
  if (agg.agg === "sum" || agg.agg === "avg")
    // No declared kind (a numeric column, older IR): no cast was emitted,
    // so a driver's numeric text is read as the number it denotes.
    return agg.kind === undefined
      ? (Column.numberOf("float64", raw) ?? raw)
      : Column.decode(Column.ofKind(agg.kind), raw);
  // min/max over a derivation: the column's domain is the output column.
  if (agg.operand !== undefined && "derived" in agg.operand) {
    const output = Derived.outputOf(agg.operand.derived);
    return output === undefined ? raw : Column.decode(output, raw);
  }
  return columnDecoder(model, prop!)(raw);
};

type ResolvedGroupPick = {
  readonly shape: "bare" | "tuple" | "object";
  readonly entries: readonly {
    readonly alias: string | undefined;
    /** The key operand (a column or a derivation over one); its value
     * comes back under the positional alias `$g:<index>`. */
    readonly operand: Query.LocalOperand;
    readonly decode: (raw: unknown) => unknown;
    /** The column the key's values encode through for bucket lookup: the
     * own column, or a derived key's output column. */
    readonly column: Column.Any | undefined;
    /** The property a bare column key reads off a loaded record (the
     * buckets form); a derived key has none and is evaluated instead. */
    readonly prop: string | undefined;
  }[];
};

/** Classifies a groupBy pick's runtime shape. The shape is a client-side
 * reshape concern only — the IR carries the ordered key operands and
 * nothing else. */
const resolveGroupPick = (
  model: any,
  pick: (refs: any) => any,
): ResolvedGroupPick => {
  const picked = pick(whereRefs(model));
  const entry = (ref: any, alias: string | undefined) => {
    if (
      ref !== null &&
      typeof ref === "object" &&
      operandSym in ref &&
      !(scalarSym in ref)
    ) {
      const output = ref[refSchemaSym] as Column.Any;
      return {
        alias,
        operand: ref[operandSym] as Query.LocalOperand,
        decode: (raw: unknown) =>
          raw === null || raw === undefined ? null : Column.decode(output, raw),
        column: output,
        prop: undefined,
      };
    }
    if (ref === null || typeof ref !== "object" || !(columnSym in ref))
      throw new Error(
        `groupBy on model ${Reflect_.of(model).name}: group keys are own ` +
          `column references or derivations over them (association ` +
          `members and scalars cannot key a group).`,
      );
    const prop = ref[propSym] as string;
    return {
      alias,
      operand: { column: ref[columnSym] as string },
      decode: columnDecoder(model, prop),
      column: Reflect_.of(model).columns[prop],
      prop,
    };
  };
  if (Array.isArray(picked)) {
    if (picked.length === 0)
      throw new Error(
        `groupBy on model ${Reflect_.of(model).name}: an empty tuple pick ` +
          `groups nothing — pick at least one column.`,
      );
    return {
      shape: "tuple",
      entries: picked.map((ref) => entry(ref, undefined)),
    };
  }
  if (columnSym in picked || operandSym in picked)
    return { shape: "bare", entries: [entry(picked, undefined)] };
  const entries = Object.entries(picked).map(([alias, ref]) =>
    entry(ref, alias),
  );
  if (entries.length === 0)
    throw new Error(
      `groupBy on model ${Reflect_.of(model).name}: an empty object pick ` +
        `groups nothing — pick at least one column.`,
    );
  return { shape: "object", entries };
};

/** The plain key shape for one group, from the values aligned with the
 * pick's entries. The container interns it (RecordTuple.Map resolves plain
 * shapes through RecordTuple.deep), so this never touches record-tuple
 * directly. */
const groupKeyOf = (
  pick: ResolvedGroupPick,
  values: readonly unknown[],
): unknown => {
  if (pick.shape === "bare") return values[0];
  if (pick.shape === "tuple") return [...values];
  return Object.fromEntries(pick.entries.map((e, i) => [e.alias!, values[i]]));
};

/** Runtime of AggRefs: each verb resolves its pick and returns an aggregate
 * ref, usable as an `aggregate` entry (aggSym carries the IR fragment) and
 * as a `having` operand: the operator block every ref has, over the
 * aggregate as its operand. */
const aggRefsFor = (model: any) => {
  const outerRef: OuterRef = Object.assign(
    (value: unknown) => {
      if (isRefShaped(value))
        throw new Error(`An aggregate in \`having\` compares with a value, not with a ref.`);
      return undefined;
    },
    { scope: { token: {}, table: Reflect_.of(model).table } },
  );
  const verb = (agg: Query.Aggregate.Verb) => (pick?: unknown, options?: unknown) => {
    const { spec, prop, schema } = resolveAggregate(model, agg, pick, options, agg);
    const operand = { aggregate: spec } satisfies Query.AggregateOperand as unknown as Query.StatementOperand;
    const ref = {
      [operandSym]: operand,
      [refKindSym]: spec.kind,
      [refSchemaSym]: schema,
      [outerRefSym]: outerRef,
      // min/max/pluck compare in the column's domain: values encode at the
      // door like any condition value. count/sum/avg are numeric already.
      ...operatorsFor(operand, schema, outerRef),
    };
    return {
      ...ref,
      ...structuredOperators(ref, schema, `${agg}(...) in having on ${Reflect_.of(model).name}`),
      [aggSym]: spec,
      [aggPropSym]: prop,
    };
  };
  return {
    count: verb("count"),
    sum: verb("sum"),
    avg: verb("avg"),
    min: verb("min"),
    max: verb("max"),
    pluck: verb("pluck"),
  };
};

/** The one comparison a `having` callback returned, as its IR entry. */
const havingOf = (expr: any): Query.GroupHaving => {
  const operand: Query.AggregateOperand | undefined =
    expr === null || typeof expr !== "object" ? undefined : (expr.predicate ?? expr.operand);
  if (operand === undefined || !("aggregate" in Query.Operand.leaf(operand)))
    throw new Error(
      `having takes a comparison built from the callback's builder ` +
        `(e.g. (g) => g.count().gte(2)).`,
    );
  return expr;
};

// --------------------------- projection runtime ---------------------------
// projection.md. Entries resolve at the `select`/`pluck` call (the pick runs
// against `where`'s refs); the IR carries them as an ordered array whose
// index IS the row alias (`$p:<index>` — synthesized, never caller-derived:
// an alias is a SQL identifier and Postgres silently truncates identifiers
// at 63 bytes). Decode maps index → caller key client-side, each entry
// through its own codec (the entry-codec table — decodeAggregate).

/** Recovers a model CLASS from a scalar's model NAME by walking the
 * association graph from the root (`Query.Scalar` carries only the name,
 * and `columnDecoder` wants the class — the annotation-preloads wrinkle).
 * Every scalar was built by walking settled associations from the root, so
 * the class is reachable and resolved by construction. */
const modelByName = (root: any, name: string): any => {
  const queue = [root];
  const seen = new Set<any>(queue);
  while (queue.length > 0) {
    const cls = queue.shift()!;
    if (Reflect_.of(cls).name === name) return cls;
    for (const association of Reflect_.of(cls).associations.values()) {
      const targets =
        association.kind === "polymorphicBelongsTo"
          ? (Association.peekPolymorphicTargets(association) ?? [])
          : [Association.syncTarget(association)];
      for (const target of targets)
        if (target && !seen.has(target)) {
          seen.add(target);
          queue.push(target);
        }
    }
  }
  throw new Error(
    `Cannot decode a scalar over model "${name}": no association path from ` +
      `${Reflect_.of(root).name} reaches it.`,
  );
};

/** The property behind a database column on one model — scalar decode works
 * from the IR (column names), and column codecs are keyed by property. */
const propForColumn = (model: any, column: string): string => {
  const prop = Reflect_.of(model).propNames.get(column);
  if (!prop)
    throw new Error(
      `Unknown column "${column}" on model ${Reflect_.of(model).name}.`,
    );
  return prop;
};

/** One scalar projection entry's decode — the entry-codec table applied to
 * `Query.Scalar`: `count` fixed integer, `sum`/`avg` fixed numeric,
 * `min`/`max` and singular-path columns through the TERMINAL model's column
 * codec (`| null`: NULL means empty set / no row on some hop). */
const decodeScalar = (
  root: any,
  scalar: Query.Scalar,
  raw: unknown,
): unknown => {
  const select = scalar.select;
  const column =
    "operand" in select ? Query.Operand.columnName(select.operand) : undefined;
  if ("agg" in select) {
    // count/sum/avg decode through their declared kind; min/max over a
    // derivation through its output column (decodeAggregate's own branch).
    if (
      select.agg === "count" ||
      select.agg === "sum" ||
      select.agg === "avg" ||
      column === undefined
    )
      return decodeAggregate(root, select, undefined, raw);
    const target = modelByName(root, scalar.model);
    return decodeAggregate(target, select, propForColumn(target, column), raw);
  }
  if (raw === null || raw === undefined) return null;
  if (column === undefined) {
    // A derived singular select: the value is the output column's.
    const output = Derived.outputOf(
      (select.operand as { derived: object }).derived,
    );
    return output === undefined ? raw : Column.decode(output, raw);
  }
  const target = modelByName(root, scalar.model);
  return columnDecoder(target, propForColumn(target, column))(raw);
};

type ResolvedProjectionEntry = {
  readonly key: string;
  readonly value: Query.StatementOperand;
  readonly decode: (raw: unknown) => unknown;
  /** The schema the value decodes through (decodeScalar's codec, as a
   * column): what an annotation's serializer encodes back through. */
  readonly schema: Column.Any;
};

/** The schema a scalar's value decodes through: count/sum/avg by declared
 * kind, min/max and singular-path columns by the terminal column, a derived
 * singular select (or min/max over a derivation) by its output. */
const scalarSchema = (root: any, scalar: Query.Scalar): Column.Any => {
  const select = scalar.select;
  const column =
    "operand" in select ? Query.Operand.columnName(select.operand) : undefined;
  if (
    "agg" in select &&
    (select.agg === "count" || select.agg === "sum" || select.agg === "avg")
  )
    return Column.ofKind(
      select.kind ?? (select.agg === "count" ? "int64" : "float64"),
    );
  if (column === undefined && "agg" in select && select.agg === "pluck")
    return pluckedColumn({}, select);
  if (column === undefined) {
    const output = Derived.outputOf(
      (select.operand as { derived: object }).derived,
    );
    return output ?? Column.ofKind("text");
  }
  const target = modelByName(root, scalar.model);
  if ("agg" in select && select.agg === "pluck")
    return pluckedColumn(Reflect_.of(target).columnsByName, select);
  return Reflect_.of(target).columns[propForColumn(target, column)]!;
};

/** Classifies one picked ref as a projection entry and pairs it with its
 * codec: own columns decode through their own codec, scalars through the
 * entry-codec table above. */
const resolveProjectionEntry = (
  model: any,
  key: string,
  ref: unknown,
  what: string,
): ResolvedProjectionEntry => {
  // A derived entry (either root): its operand, decoded through the output
  // column it carries.
  if (ref !== null && typeof ref === "object" && operandSym in ref) {
    const output = (ref as any)[refSchemaSym] as Column.Any;
    return {
      key,
      value: (ref as any)[operandSym] as Query.StatementOperand,
      decode: (raw) =>
        raw === null || raw === undefined ? null : Column.decode(output, raw),
      schema: output,
    };
  }
  if (ref !== null && typeof ref === "object" && scalarSym in ref) {
    const scalar = (ref as any)[scalarSym] as Query.Scalar;
    return {
      key,
      value: { scalar },
      decode: (raw) => decodeScalar(model, scalar, raw),
      schema: scalarSchema(model, scalar),
    };
  }
  if (ref !== null && typeof ref === "object" && columnSym in ref) {
    const prop = (ref as any)[propSym] as string;
    const decode = columnDecoder(model, prop);
    return {
      key,
      value: { column: (ref as any)[columnSym] as string },
      decode,
      schema: Reflect_.of(model).columns[prop]!,
    };
  }
  throw new Error(
    `${what} picks column references or association scalars (an aggregate ` +
      `over a plural member, or a singular path's column) — association ` +
      `members cannot be selected whole; include them on a record query ` +
      `instead.`,
  );
};

// ------------------------------ annotations ------------------------------

const RESERVED_RECORD_MEMBERS = new Set(["update", "delete", "include", "lock", "on", "toJSON", "is"]);

/** An object pick is a plain object of refs: never a bare ref of any root
 * (column, scalar, derived), never an array. */
const isObjectPick = (
  picked: unknown,
): picked is { readonly [key: string]: unknown } =>
  picked !== null &&
  typeof picked === "object" &&
  !Array.isArray(picked) &&
  !(columnSym in picked) &&
  !(scalarSym in picked) &&
  !(operandSym in picked);

/** A key may never shadow something the record already has: a column, an
 * association, a method or getter on the class, or core's own record
 * surface. Type-level refusal is LinkIncludes on the include doors; this
 * is its runtime twin, before any row loads. */
export const assertNoMemberCollision = (
  model: any,
  key: string,
  what: string,
  instance: object = new model(),
): void => {
  const meta = Reflect_.of(model);
  // `key in instance` walks the prototype chain: a getter or method in the
  // class body, and an own field a constructor installs (the class fields
  // records are built from, `new cls()` in materialize).
  const reason =
    key in meta.columns
      ? "a column"
      : meta.associations.has(key)
        ? "an association"
        : RESERVED_RECORD_MEMBERS.has(key)
          ? "part of the record surface"
          : key in instance
            ? "a member of the class"
            : undefined;
  if (reason !== undefined)
    throw new Error(
      `${what}: annotation "${key}" collides with an existing member of the ` +
        `record (${reason}). Pick another key.`,
    );
};

/** Runs each annotation spec's pick against the model's refs, in order,
 * classifies every entry exactly as a projection pick (the same surface,
 * the same codecs), and folds keys last-wins: a later spec's definition
 * replaces an earlier one's, enumerable setting included. */
export const resolveAnnotationSpecs = (
  model: any,
  specs: readonly AnnotationSpec[],
  what: string,
): readonly ResolvedAnnotation[] => {
  const definitions = new Map<string, ResolvedAnnotation>();
  const instance = new model();
  for (const spec of specs) {
    if (typeof spec.pick !== "function")
      throw new Error(
        `${what} takes a pick callback ((m) => ({ key: m.column, ... })).`,
      );
    const picked = spec.pick(whereRefs(model));
    if (!isObjectPick(picked))
      throw new Error(
        `${what} takes an object pick ((m) => ({ key: m.column, ... })).`,
      );
    const keys = Object.keys(picked);
    if (keys.length === 0)
      throw new Error(
        `${what}: an empty pick annotates nothing; pick at least one entry.`,
      );
    for (const key of keys) {
      assertNoMemberCollision(model, key, what, instance);
      const entry = resolveProjectionEntry(
        model,
        key,
        picked[key],
        `${what}, entry "${key}",`,
      );
      // Map insertion order is first-definition order; delete first so a
      // replaced key takes the LATER position, matching the type-level
      // object-spread fold.
      definitions.delete(key);
      definitions.set(key, {
        key,
        value: entry.value,
        decode: entry.decode,
        schema: entry.schema,
        enumerable: spec.options?.enumerable,
      });
    }
  }
  return [...definitions.values()];
};

// ------------------------------ execution -------------------------------

/** The synchronous resolution, for surfaces built outside any fiber (a
 * native `query` anchor, a composed `filter`): explicit `.on(adapter)`, then
 * the configured default. */
const resolveAdapter = (state: State): Adapter =>
  state.adapter ?? Orm.adapter();

/** The same order for execution, with the service as the last step
 * (effect.md §5): explicit `.on(adapter)`, then `Orm.Adapter`. Nothing
 * else routes: a model bound to another database is a declaration for a
 * service of its own (effect.md §11), never state on the class. The
 * service is read as an Option so an unconfigured promise-edge run dies
 * with the configure hint instead of Effect's generic missing-service
 * defect. */
export const executor = (
  state: State,
): Effect.Effect<Adapter, never, Orm.Adapter> =>
  state.adapter !== undefined
    ? Effect.succeed(state.adapter)
    : (Orm.requireAdapter as Effect.Effect<Adapter, never, Orm.Adapter>);

/** One annotation alias off a raw row. A missing alias is the forbidden
 * failure class (annotations.md): an adapter that does not understand the
 * field must throw, never return rows without the aliases, since an absent
 * alias would decode as a wrong value. The decode side backstops that
 * contract by name. */
export const annotationValue = (
  row: Adapter.Row,
  index: number,
  what: string,
): unknown => {
  const alias = `$a:${index}`;
  if (!(alias in row))
    throw new Error(
      `${what}: the adapter returned rows without the annotation alias ` +
        `"${alias}". An adapter must compute the \`annotations\` entries ` +
        `natively or mount a lowering plugin (lower-projection, ` +
        `lower-scalar-aggregates); it may never return rows without them.`,
    );
  return row[alias];
};

const buildSelect = (
  state: State,
  tree: ResolvedTree,
  overrides?: Partial<Pick<Query.Select, "order" | "limit" | "annotations">>,
): Query.Select => {
  const meta = Reflect_.of(state.model);
  const limit = overrides?.limit ?? state.limit;
  return {
    type: "select",
    model: meta.name,
    table: meta.table,
    conditions: state.conditions,
    order: overrides?.order ?? state.order,
    ...(limit === undefined ? {} : { limit }),
    ...(state.offset === undefined ? {} : { offset: state.offset }),
    ...(state.lock === undefined ? {} : { lock: state.lock }),
    // A branch contributes its record node (absent for aggregate-only
    // branches) plus one aggregate node per resolved entry.
    includes: includeNodesOf(tree),
    // One list: the tree's resolved annotations first (record members, read
    // back by position in storeAnnotations), then any caller-side entries
    // (the buckets form's derived keys), which read back from the offset
    // the tree's count sets.
    ...annotationsOf(tree, overrides?.annotations),
  };
};

const annotationsOf = (
  tree: ResolvedTree,
  extra: Query.Annotations | undefined,
): { readonly annotations?: Query.Annotations } => {
  const entries = [
    ...(tree[annotationsKey] ?? []).map((entry) => entry.value),
    ...(extra?.entries ?? []),
  ];
  return entries.length === 0 ? {} : { annotations: { entries } };
};

const runAll = Effect.fn("orm.Relation.runAll")(function* (
  state: State,
  overrides?: Partial<Pick<Query.Select, "order" | "limit" | "annotations">>,
) {
  const adapter = yield* executor(state);
  const tree = yield* resolveIncludes(state.model, state.includes);
  const rows = yield* Execute.select(
    adapter,
    buildSelect(state, tree, overrides),
  );
  // One memo for the whole result: a child row the adapter attached under
  // several root rows becomes one record under all of them.
  const memo: MaterializeMemo = new WeakMap();
  return yield* Failure.decoding(Reflect_.of(state.model).name, () =>
    rows.map((row) => materialize(state.model, row, adapter, tree, memo)),
  );
});

const invert = (order: readonly Query.OrderEntry[]): Query.OrderEntry[] =>
  order.map((entry) => ({
    ...entry,
    direction: entry.direction === "asc" ? "desc" : "asc",
    ...(entry.nulls === undefined
      ? {}
      : { nulls: entry.nulls === "first" ? "last" : "first" }),
  }));

const projectedQuery = (
  pstate: State,
  entries: readonly ResolvedProjectionEntry[],
  distinct: boolean,
): Query.Select => {
  const meta = Reflect_.of(pstate.model);
  return {
    type: "select",
    model: meta.name,
    table: meta.table,
    conditions: pstate.conditions,
    order: pstate.order,
    ...(pstate.limit === undefined ? {} : { limit: pstate.limit }),
    ...(pstate.offset === undefined ? {} : { offset: pstate.offset }),
    ...(pstate.lock === undefined ? {} : { lock: pstate.lock }),
    // `projection` presence implies includes: [] — projected queries have
    // no includes by construction (the builder type has no such method).
    includes: [],
    projection: {
      entries: entries.map((entry) => ({ key: entry.key, value: entry.value })),
      ...(distinct ? { distinct: true } : {}),
    },
  };
};

const projectedRows = Effect.fn("orm.Relation.projectedRows")(function* (
  pstate: State,
  entries: readonly ResolvedProjectionEntry[],
  distinct: boolean,
) {
  const adapter = yield* executor(pstate);
  return yield* Execute.select(
    adapter,
    projectedQuery(pstate, entries, distinct),
  );
});

const groupQuery = (
  state: State,
  keys: readonly Query.LocalOperand[],
  aggregates: Query.Group["aggregates"],
  having: readonly Query.GroupHaving[],
): Query.Group => {
  const meta = Reflect_.of(state.model);
  return {
    type: "group",
    model: meta.name,
    table: meta.table,
    conditions: state.conditions,
    keys,
    aggregates,
    having,
  };
};

/** A whole-relation aggregate: a grouping with zero keys (exactly one row
 * by contract, empty relation included). The pick was resolved at the call
 * (builder misuse throws there); only the round trip is deferred. */
const wholeAggregate = Effect.fn("orm.Relation.aggregate")(function* (
  state: State,
  spec: Query.GroupAggregate,
  prop: string | undefined,
) {
  const adapter = yield* executor(state);
  const rows = yield* Execute.group(
    adapter,
    groupQuery(state, [], { value: spec }, []),
  );
  return yield* Failure.decoding(Reflect_.of(state.model).name, () =>
    decodeAggregate(state.model, spec, prop, rows[0]?.["value"]),
  );
});

/** The operands `order` sorts by for one picked ref: a sort-keyed json
 * column's paths in priority order; a declaration-ordered column's position
 * (own or through a path); then a derived ref, a scalar, a bare column. */
const orderOperands = (
  model: any,
  picked: any,
  what = `order on model ${Reflect_.of(model).name}`,
): readonly Query.StatementOperand[] => {
  if (picked !== null && typeof picked === "object") {
    if (picked[refKindSym] === "array")
      throw new Error(
        `${what} picks a whole array, which has no ` +
          `order here; order by its length() or one element, at(i).`,
      );
    if (sortKeySym in picked) return (picked[sortKeySym] as SortKeyChannel).operands;
    if (positionalSym in picked) return [(picked[positionalSym] as Positional).operand()];
    if (operandSym in picked) return [picked[operandSym]];
    if (scalarSym in picked) return [{ scalar: picked[scalarSym] }];
    if (columnSym in picked) return [{ column: picked[columnSym] }];
  }
  throw new Error(
    `${what} picks a column ref or an ` +
      `association scalar (an aggregate over a plural member, or a ` +
      `singular path's column).`,
  );
};

const orderEntriesOf = (
  model: any,
  pick: (refs: any) => any,
  direction: "asc" | "desc",
  nulls?: "first" | "last",
): readonly Query.OrderEntry[] =>
  orderOperands(model, pick(whereRefs(model))).map((operand) => ({
    operand,
    direction,
    ...(nulls === undefined ? {} : { nulls }),
  }));

export const create = (model: any, seed?: Partial<State>): any => {
  const state: State = {
    model,
    adapter: undefined,
    conditions: [],
    order: [],
    limit: undefined,
    offset: undefined,
    lock: undefined,
    includes: {},
    ...seed,
  };
  /** Refuses a verb that returns no rows of the table to hold. */
  const refuseLock = (verb: string): void => {
    if (state.lock !== undefined)
      throw new Error(
        `${verb} on model ${Reflect_.of(model).name}: the relation carries lock(), which holds the rows a read ` +
          `returns, and ${verb} returns none. Lock the rows with a read of their own first.`,
      );
  };
  /** The writes that meet existing rows lock them themselves, and wait for
   * them: only the wish not to wait would be lost. */
  const refuseNoWaiting = (verb: string): void => {
    if (state.lock?.onLocked !== undefined)
      throw new Error(
        `${verb} on model ${Reflect_.of(model).name}: the relation carries lock({ ` +
          `${state.lock.onLocked === "skip" ? "skipLocked" : "noWait"}: true }), and ${verb} waits for every row. ` +
          `Read the ids with the lock first, then write those.`,
      );
  };
  const chain = (delta: Partial<State>) =>
    create(model, { ...state, ...delta });
  // `filter`/`filterAs` are pure (they compile conditions; nothing executes),
  // but compiling is adapter-specific — demand the capability like `query`.
  const composeAdapter = (): Adapter => {
    const adapter = resolveAdapter(state);
    if (!adapter.filter)
      throw new Error(
        `relation.filter on model ${Reflect_.of(model).name}: the resolved ` +
          `adapter exposes no composed-filter surface (no \`filter\` ` +
          `capability). Compose through a database-backed adapter, or use ` +
          `the portable relation API.`,
      );
    return adapter;
  };
  // `first`/`last` need a deterministic row when no order was given; primary
  // key order is the ActiveRecord convention.
  const defaultedOrder = (): readonly Query.OrderEntry[] =>
    state.order.length > 0
      ? state.order
      : [{ operand: { column: "id" }, direction: "asc" }];

  // ----------------------- projection (value world) -----------------------

  /** The projected builder (ProjectedRelation's runtime): rows-only chain
   * state on the same State shape; no scope methods, no includes, no record
   * verbs. Decode maps the positional aliases back to caller keys. */
  const projected = (
    pstate: State,
    entries: readonly ResolvedProjectionEntry[],
    distinct: boolean,
  ): any => ({
    where: (argument: unknown) =>
      projected(
        {
          ...pstate,
          conditions: [
            ...pstate.conditions,
            ...whereConditions(model, argument),
          ],
        },
        entries,
        distinct,
      ),
    order: (
      pick: (refs: any) => any,
      direction: "asc" | "desc" = "asc",
      options?: { readonly nulls?: "first" | "last" },
    ) =>
      projected(
        {
          ...pstate,
          order: [
            ...pstate.order,
            ...orderEntriesOf(model, pick, direction, options?.nulls),
          ],
        },
        entries,
        distinct,
      ),
    limit: (count: number) =>
      projected({ ...pstate, limit: count }, entries, distinct),
    offset: (count: number) =>
      projected({ ...pstate, offset: count }, entries, distinct),
    distinct: () => {
      refuseLock("distinct");
      return projected(pstate, entries, true);
    },
    all: () =>
      EffectPromise.make(() =>
        projectedRows(pstate, entries, distinct).pipe(
          Effect.flatMap((rows) =>
            Failure.decoding(Reflect_.of(model).name, () =>
              rows.map((row) => {
                const out: { [key: string]: unknown } = {};
                entries.forEach((entry, index) => {
                  out[entry.key] = entry.decode(row[`$p:${index}`]);
                });
                return out;
              }),
            ),
          ),
        ),
      ),
  });

  /** The bucket container for a pick: keyed by value through each entry's
   * column, a refusal naming the entry by its alias or property. */
  const bucketsOf = (pick: ResolvedGroupPick, adapter: Adapter) =>
    new Buckets<any>(
      pick.shape,
      pick.entries.map((e) => ({
        column: e.column,
        label: e.alias ?? e.prop ?? "derived key",
        alias: e.alias,
      })),
      adapter.capabilities?.orderableDurations === true,
    );

  const grouped = (pick: ResolvedGroupPick) => ({
    // Buckets: the relation's ordinary select runs (records, preloads and
    // all) and the partition happens here — exactly the rows the ungrouped
    // .all() would load, reshaped. SQL GROUP BY never runs for this form.
    all: () =>
      EffectPromise.make(() =>
        Effect.gen(function* () {
          // Derived keys are computed by the database beside each row (the
          // annotation arm, annotations.md), never by the matcher: the group
          // statement already evaluates keys in the database, and the two
          // forms must agree. Each derived entry reads back from the raw row
          // under its positional alias.
          const derived = pick.entries.filter((e) => e.prop === undefined);
          const adapter = yield* executor(state);
          const records = yield* runAll(
            state,
            derived.length === 0
              ? undefined
              : { annotations: { entries: derived.map((e) => e.operand) } },
          );
          const meta = Reflect_.of(model);
          return yield* Failure.decoding(meta.name, () => {
            const map = bucketsOf(pick, adapter);
            for (const record of records) {
              const state = record[$state] as RecordState;
              // The relation's own annotations come first in the statement's
              // list (buildSelect); the derived keys follow them, so they
              // read back from the offset the record's member count sets.
              let derivedIndex = state.annotations.size;
              const key = groupKeyOf(
                pick,
                pick.entries.map((e) =>
                  e.prop === undefined
                    ? e.decode(
                        annotationValue(
                          state.row,
                          derivedIndex++,
                          `groupBy on model ${meta.name}`,
                        ),
                      )
                    : record[e.prop],
                ),
              );
              map.getOrInsertComputed(key, () => []).push(record);
            }
            return map;
          });
        }),
      ),
    // The world switch: collapse via the group statement. Group rows are
    // NOT records — no identity, no handles, never materialized — but they
    // are typed data, reshaped into the same structurally-keyed container.
    aggregate: (build: (g: any) => any) => {
      if (typeof build !== "function")
        throw new Error(
          `aggregate takes a builder callback ((g) => ({ ... })).`,
        );
      const spec = build(aggRefsFor(model));
      const aggregates: { [alias: string]: Query.GroupAggregate } = {};
      const aggProps: { [alias: string]: string | undefined } = {};
      for (const [alias, ref] of Object.entries(spec ?? {})) {
        if (ref === null || typeof ref !== "object" || !(aggSym in ref))
          throw new Error(
            `aggregate entry "${alias}" is not an aggregate ref — build ` +
              `entries from the callback's builder (g.count(), g.sum(...), ...).`,
          );
        // Result rows are flat (keys under `$g:<index>` plus aggregates by
        // alias), so an alias in the key namespace would be ambiguous.
        if (alias.startsWith("$g:"))
          throw new Error(
            `aggregate alias "${alias}" is reserved for group keys (result ` +
              `rows carry keys under "$g:<index>"); pick another alias.`,
          );
        aggregates[alias] = (ref as any)[aggSym];
        aggProps[alias] = (ref as any)[aggPropSym];
      }
      refuseLock("aggregate");
      if (Object.keys(aggregates).length === 0)
        throw new Error(
          `aggregate needs at least one entry — an empty collapse computes ` +
            `nothing (use groupBy(...).all() for the buckets themselves).`,
        );
      const aggregated = (having: readonly Query.GroupHaving[]): any => ({
        having: (buildHaving: (g: any) => any) => {
          return aggregated([...having, havingOf(buildHaving(aggRefsFor(model)))]);
        },
        all: () =>
          EffectPromise.make(() =>
            Effect.gen(function* () {
              const adapter = yield* executor(state);
              const rows = yield* Execute.group(
                adapter,
                groupQuery(
                  state,
                  pick.entries.map((e) => e.operand),
                  aggregates,
                  having,
                ),
              );
              return yield* Failure.decoding(Reflect_.of(model).name, () => {
                const map = bucketsOf(pick, adapter);
                for (const row of rows) {
                  const key = groupKeyOf(
                    pick,
                    pick.entries.map((e, i) => e.decode(row[`$g:${i}`])),
                  );
                  const value: { [alias: string]: unknown } = {};
                  for (const [alias, aggSpec] of Object.entries(aggregates))
                    value[alias] = decodeAggregate(
                      model,
                      aggSpec,
                      aggProps[alias],
                      row[alias],
                    );
                  const { size } = map;
                  map.set(key, value);
                  // Two returned groups under one key: keeping the last would
                  // drop the other's rows from every total.
                  if (map.size === size)
                    throw new Error(
                      `groupBy: the database returned two groups for one key, ` +
                        `${JSON.stringify(key)}: it holds two spellings of that value. ` +
                        `Store the value in one spelling, or group by another key.`,
                    );
                }
                return map;
              });
            }),
          ),
      });
      return aggregated([]);
    },
  });

  /** The pick resolves synchronously (builder misuse throws at the call);
   * the statement is the deferred part. */
  const aggregateVerb = (agg: Query.Aggregate.Reduction, pick: unknown) => {
    refuseLock(agg);
    const { spec, prop } = resolveAggregate(model, agg, pick, undefined, agg);
    return EffectPromise.make(() => wholeAggregate(state, spec, prop));
  };

  const relation: any = {
    [relState]: state,
    get query() {
      if (state.lock !== undefined)
        throw new Error(
          `relation.query on model ${Reflect_.of(model).name}: the relation carries lock(), which a native ` +
            `query does not take over (only the conditions are). Leave lock() out and add the builder's ` +
            `own, .query.select.forUpdate() in kysely.`,
        );
      const adapter = resolveAdapter(state);
      if (!adapter.query)
        throw new Error(
          `relation.query on model ${Reflect_.of(model).name}: the resolved ` +
            `adapter exposes no native query surface (no \`query\` ` +
            `capability). Reach it through a database-backed adapter, or ` +
            `use the portable relation API.`,
        );
      return adapter.query(Reflect_.of(model).table, state.conditions);
    },
    get filter() {
      return composeAdapter().filter!(relation);
    },
    filterAs: (alias: string) => composeAdapter().filter!(relation, alias),
    where: (argument: unknown) =>
      chain({
        conditions: [...state.conditions, ...whereConditions(model, argument)],
      }),
    narrow: () => relation,
    includes: (argument: unknown) =>
      chain({
        includes: foldIncludeArgument(model, state.includes, argument) as any,
      }),
    // The verb normalizes to a root spec: one mechanism (annotations.md).
    annotate: (pick: unknown, options?: { readonly enumerable?: boolean }) =>
      relation.includes({ [annotationsKey]: [{ pick, options }] }),
    order: (
      pick: (refs: any) => any,
      direction: "asc" | "desc" = "asc",
      options?: { readonly nulls?: "first" | "last" },
    ) =>
      chain({
        order: [
          ...state.order,
          ...orderEntriesOf(model, pick, direction, options?.nulls),
        ],
      }),
    limit: (count: number) => chain({ limit: count }),
    offset: (count: number) => chain({ offset: count }),
    lock: (options?: LockOptions) => chain({ lock: rowLock(options, `${Reflect_.of(model).name}.lock`) }),

    find: (...ids: readonly (number | string)[]) =>
      // A spread of an empty array means "find nothing", not `id = undefined`.
      ids.length === 0
        ? EffectPromise.succeed([])
        : ids.length === 1
          ? EffectPromise.make(() =>
              runAll(
                {
                  ...state,
                  conditions: [
                    ...state.conditions,
                    { operand: { column: "id" }, op: "eq", value: ids[0] },
                  ],
                },
                { limit: 1 },
              ).pipe(Effect.map((records) => records[0])),
            )
          : EffectPromise.make(() =>
              runAll({
                ...state,
                conditions: [
                  ...state.conditions,
                  { operand: { column: "id" }, op: "in", value: ids },
                ],
              }),
            ),
    findBy: (criteria: object) => relation.where(criteria).first(),
    first: (count?: number) =>
      EffectPromise.make(() =>
        count === undefined
          ? runAll(state, { order: defaultedOrder(), limit: 1 }).pipe(
              Effect.map((records) => records[0]),
            )
          : runAll(state, { order: defaultedOrder(), limit: count }),
      ),
    last: (count?: number) =>
      EffectPromise.make(() =>
        count === undefined
          ? runAll(state, { order: invert(defaultedOrder()), limit: 1 }).pipe(
              Effect.map((records) => records[0]),
            )
          : runAll(state, { order: invert(defaultedOrder()), limit: count }),
      ),
    all: () => EffectPromise.make(() => runAll(state)),
    // Keyset pagination over `id` (the hardcoded-PK gap applies, as in
    // `find`): the options are checked at the call, the statements run as
    // the stream is pulled.
    batches: (options: { readonly size: number }) => {
      const what = `batches on model ${Reflect_.of(model).name}`;
      const size = (options as { readonly size?: unknown } | undefined)?.size;
      if (typeof size !== "number" || !Number.isInteger(size) || size < 1)
        throw new Error(
          `${what} takes { size }, a positive whole number of records per batch.`,
        );
      const carried = [
        ...(state.order.length > 0 ? ["an order"] : []),
        ...(state.limit === undefined ? [] : ["a limit"]),
        ...(state.offset === undefined ? [] : ["an offset"]),
      ];
      if (carried.length > 0)
        throw new Error(
          `${what}: the relation carries ${carried.join(" and ")}, and batches walks ` +
            `the rows in id order from the start to the end. Drop it, or load one ` +
            `page with all().`,
        );
      if (!Object.hasOwn(Reflect_.of(model).columns, "id"))
        throw new Error(
          `${what}: the model has no \`id\` column, and batches pages by it.`,
        );
      // Each page continues from the state the last one left: the
      // relation's own conditions plus `id > last`, built through the ref
      // so the cursor is encoded as any comparison value is.
      return StreamIterable.make(() =>
        Stream.paginate(state, (page) =>
          runAll(page, { order: defaultedOrder(), limit: size }).pipe(
            Effect.map(
              (records) =>
                [
                  // no trailing empty batch
                  records.length === 0 ? [] : [records],
                  // a short batch is the last: no further statement
                  records.length < size
                    ? Option.none<State>()
                    : Option.some<State>({
                        ...state,
                        conditions: [
                          ...state.conditions,
                          ...whereConditions(model, (m: any) =>
                            m.id.gt(records.at(-1).id),
                          ),
                        ],
                      }),
                ] as const,
            ),
          ),
        ),
      );
    },
    count: () => {
      refuseLock("count");
      return EffectPromise.make(() =>
        Effect.flatMap(executor(state), (adapter) =>
          Execute.count(adapter, buildSelect(state, {}, { order: [] })),
        ),
      );
    },
    // Whole-relation aggregates: a grouping with ZERO keys — SQL returns
    // exactly one row for an aggregate query without GROUP BY, empty input
    // included — so this is the group statement at key count 0, the same
    // adapter method as groupBy().aggregate(). (`count()` above keeps its
    // dedicated method — it predates this design; see aggregation.md.)
    sum: (pick: unknown) => aggregateVerb("sum", pick),
    avg: (pick: unknown) => aggregateVerb("avg", pick),
    min: (pick: unknown) => aggregateVerb("min", pick),
    max: (pick: unknown) => aggregateVerb("max", pick),
    groupBy: (pick: (refs: any) => any) =>
      grouped(resolveGroupPick(model, pick)),
    // The world switch (projection.md): plain typed rows. The relation's
    // accumulated includes deliberately do NOT travel — projected queries
    // have no includes by construction.
    select: (pick: unknown) => {
      const what = `select on model ${Reflect_.of(model).name}`;
      if (typeof pick !== "function")
        throw new Error(
          `${what} takes a pick callback ((m) => ({ key: m.column, ... })).`,
        );
      const picked = (pick as (refs: any) => any)(whereRefs(model));
      if (!isObjectPick(picked))
        throw new Error(
          `${what} takes an object pick ((m) => ({ key: m.column, ... })) — ` +
            `for one unwrapped value, use pluck.`,
        );
      const entries = Object.entries(picked).map(([key, ref]) =>
        resolveProjectionEntry(model, key, ref, `${what}, entry "${key}",`),
      );
      if (entries.length === 0)
        throw new Error(
          `${what}: an empty pick selects nothing — pick at least one entry.`,
        );
      return projected(state, entries, false);
    },
    // Chain-terminating like count(): one entry, no user-facing key. The
    // pick is validated synchronously (builder misuse throws at the call);
    // only the round trip is deferred.
    pluck: (pick: unknown, options?: unknown) => {
      const what = `pluck on model ${Reflect_.of(model).name}`;
      if (typeof pick !== "function")
        throw new Error(`${what} takes a pick callback ((m) => m.column).`);
      const picked = (pick as (refs: any) => any)(whereRefs(model));
      const entry = resolveProjectionEntry(model, "", picked, what);
      const { order, distinct } = pluckOptions(options, what);
      if (distinct) refuseLock("distinct");
      const ordered: State = {
        ...state,
        order: [
          ...state.order,
          ...order.flatMap(({ pick, direction, nulls }) =>
            orderEntriesOf(model, pick, direction, nulls).map((by) => Reflect_.placed(model, by)),
          ),
        ],
      };
      if (distinct)
        for (const { operand } of ordered.order) {
          if (Query.Operand.same(operand, entry.value)) continue;
          if (Query.Operand.over(operand as Query.LocalOperand, entry.value as Query.LocalOperand, { column: "" }))
            throw new Error(
              `${what}: distinct values cannot be sorted by a column's declared order ` +
                `(Column.declarationOrder), which sorts by a position that is not selected. ` +
                `Leave the order out and sort the result, or pluck without distinct.`,
            );
          refuseDistinctOrder(what);
        }
      return EffectPromise.make(() =>
        projectedRows(ordered, [entry], distinct).pipe(
          Effect.flatMap((rows) =>
            Failure.decoding(Reflect_.of(model).name, () =>
              rows.map((row) => entry.decode(row["$p:0"])),
            ),
          ),
        ),
      );
    },
    ids: () => relation.pluck((m: any) => m.id),
    exists: () =>
      EffectPromise.make(() =>
        Effect.flatMap(executor(state), (adapter) =>
          Execute.select(
            adapter,
            buildSelect(state, {}, { order: [], limit: 1 }),
          ),
        ).pipe(Effect.map((rows) => rows.length > 0)),
      ),
    // The write verbs run through Write.ts (writes.md): encoding inside
    // the effect, generation, the relation's equalities as defaults.
    create: (values: unknown) =>
      EffectPromise.make(() =>
        Array.isArray(values)
          ? Write.createMany(model, values, state)
          : Write.create(
              model,
              values as { readonly [prop: string]: unknown },
              state,
            ),
      ),
    insertAll: (
      rows: readonly { readonly [prop: string]: unknown }[],
      options?: { onConflict?: "skip" },
    ) => EffectPromise.make(() => Write.insertAll(model, rows, options, state)),
    upsert: (
      values: { readonly [prop: string]: unknown },
      options?: Write.UpsertOptions,
    ) => {
      refuseNoWaiting("upsert");
      return EffectPromise.make(() => Write.upsert(model, values, options, state));
    },
    upsertAll: (
      rows: readonly { readonly [prop: string]: unknown }[],
      options?: Write.UpsertOptions,
    ) => {
      refuseNoWaiting("upsertAll");
      return EffectPromise.make(() => Write.upsertAll(model, rows, options, state));
    },
    findOrCreateBy: (
      criteria: { readonly [prop: string]: unknown },
      extra?: { readonly [prop: string]: unknown },
    ) => {
      refuseNoWaiting("findOrCreateBy");
      return EffectPromise.make(() =>
        Write.findOrCreateBy(model, criteria, extra, state),
      );
    },
    updateAll: (changes: { [prop: string]: unknown }) => {
      refuseNoWaiting("updateAll");
      return EffectPromise.make(() => Write.updateAll(model, changes, state));
    },
    deleteAll: () => {
      refuseNoWaiting("deleteAll");
      const query: Query.Delete = {
        type: "delete",
        model: Reflect_.of(model).name,
        table: Reflect_.of(model).table,
        conditions: state.conditions,
      };
      return EffectPromise.make(() =>
        Effect.flatMap(executor(state), (adapter) =>
          Execute.delete_(adapter, query),
        ),
      );
    },
  };

  // Scope methods: apply the def as today, read the conditions delta off
  // through the probe (the conditions-only contract guarantees nothing else
  // moved), and append the call's ANNEXED GROUP instead of the raw span —
  // the group-emission half of forwarded-scopes.md. Composition nests
  // naturally: an outer scope's group contains the groups of scopes its
  // body called.
  for (const [name, def] of Object.entries(Reflect_.scopeDefs(model)))
    relation[name] = (...args: unknown[]) => {
      const applied = def(relation);
      const result = typeof applied === "function" ? applied(...args) : applied;
      const conditions = scopeBodyConditions(model, name, state, result);
      return chain({
        conditions: [
          ...state.conditions,
          scopeGroup(model, name, args, conditions),
        ],
      });
    };

  return relation;
};

/** `SomeModel.include(records, spec)` as a lazy dual value: the list form
 * of `record.include` (immutable-records.md "A list of records"). */
export const includeList = (
  model: any,
  records: readonly unknown[],
  includes: unknown,
  keepColumns: boolean,
) => EffectPromise.make(() => includeMany(model, records, includes, keepColumns));
