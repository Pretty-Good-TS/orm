import { expectTypeOf, test } from "vitest";
import type { Schema } from "effect";
import type {
  ColumnRef,
  RefOf,
  ScalarRef,
  SomeColumnRef,
  SomeOrderableRef,
  SomeScalarRef,
  WhereExpr,
  OpaqueWhereExpr,
  BuildOpaqueN,
  WhereRefs,
} from "../../src/model/Relation.js";
import type Scope from "../../src/model/Scope.js";

// Probe for derived-values.md (2026-10-09): do the proposed type shapes hold
// against the real ref types? Models the shapes WITHOUT touching src.

// ---- the proposed pieces ------------------------------------------------

declare const derivedSym: unique symbol;
declare const jsonBrand: unique symbol;
type Json = { readonly [jsonBrand]: true };
type IsJson<V> = NonNullable<V> extends Json ? true : false;
type IsTemporal<V> = NonNullable<V> extends
  | Temporal.Instant
  | Temporal.PlainDateTime
  | Temporal.PlainDate
  ? true
  : false;

// Family-preserving derived ref: a ColumnRef or ScalarRef of the output
// type (always nullable), carrying the derived marker, plus the operators
// its own output type offers (chaining).
type Family = "column" | "scalar";
type BaseRef<T, F extends Family> = F extends "column" ? ColumnRef<T> : ScalarRef<T>;
type Derived<T, F extends Family> = BaseRef<T | null, F> &
  Operators<T | null, F> & { readonly [derivedSym]: true };

// Opaque variant: every WhereExpr-returning method returns an opaque expr.
type Opaquify<R> = {
  [M in keyof R]: R[M] extends (...a: infer A) => WhereExpr
    ? (...a: A) => WhereExpr & OpaqueWhereExpr
    : R[M];
};
type OpaqueDerived<T, F extends Family> = Opaquify<BaseRef<T | null, F>> &
  Operators<T | null, F> & { readonly [derivedSym]: true };

// One block keyed by kind family, shared by both ref kinds.
type Operators<V, F extends Family> = (IsJson<V> extends true
  ? {
      at<S extends Schema.Top>(path: string, kind: S): Derived<S["Type"], F>;
      /** a plugin derivation with no evaluator */
      rank(): OpaqueDerived<number, F>;
    }
  : {}) &
  (IsTemporal<V> extends true
    ? { part(unit: "month" | "year"): Derived<number, F> }
    : {}) &
  (NonNullable<V> extends number ? { abs(): Derived<number, F> } : {});

// RefOf with the derived exclusion.
type RefOf2<V> = RefOf<V> & { readonly [derivedSym]?: never };

// WhereRefs with the operators intersected per column.
type WhereRefs2<Inst> = {
  [K in keyof WhereRefs<Inst>]: WhereRefs<Inst>[K] &
    (K extends keyof Inst ? Operators<Inst[K], "column"> : {});
};

// ---- a wide instance type -------------------------------------------------

type Inst = {
  id: number;
  name: string;
  data: Json;
  meta: Json | null;
  createdAt: Temporal.Instant;
  dueOn: Temporal.PlainDate | null;
  c01: number; c02: number; c03: number; c04: number; c05: number;
  c06: string; c07: string; c08: string; c09: string; c10: string;
  c11: Temporal.Instant; c12: Temporal.Instant; c13: Temporal.Instant;
  c14: Json; c15: Json; c16: Json; c17: Json | null; c18: Json | null;
  c19: number | null; c20: number | null; c21: string | null;
  c22: boolean; c23: boolean | null; c24: Temporal.PlainDateTime;
  c25: Temporal.PlainDate; c26: Temporal.PlainTime; c27: Temporal.Duration;
  c28: number; c29: number; c30: string;
};

declare const r: WhereRefs2<Inst>;
declare const s: ScalarRef<Json | null> & Operators<Json | null, "scalar">;
declare const orderPick: <P extends SomeOrderableRef>(pick: P) => P;
declare const groupPick: <P extends SomeColumnRef>(pick: P) => P;
declare const scalarOrderPick: <P extends SomeScalarRef>(pick: P) => P;
declare const gt2: (value: number | RefOf2<number>) => WhereExpr;

test("1. own refs keep their floors with the operators block", () => {
  orderPick(r.name);
  groupPick(r.id);
  // invariance anchor survives the intersection
  const narrow: ColumnRef<"a" | "b"> & Operators<"a" | "b", "column"> = null!;
  // @ts-expect-error wider ref must not flow into a narrower one
  const bad: ColumnRef<"a" | "b"> = r.name;
  void narrow; void bad;
});

test("2. derived refs: nullable, typed, floors, chaining", () => {
  const w = r.data.at("weight", null! as typeof import("../../src/model/Column.js").default.Int32);
  expectTypeOf(w.gt(3)).toEqualTypeOf<WhereExpr>();
  expectTypeOf(w.isNull()).toEqualTypeOf<WhereExpr>();
  orderPick(w);
  groupPick(w);
  // chaining through the output type's own family
  const ts = r.data.at("ts", null! as typeof import("../../src/model/Column.js").default.Instant);
  const month = ts.part("month");
  expectTypeOf(month.gt(3)).toEqualTypeOf<WhereExpr>();
  orderPick(month);
  // own temporal column chains too
  orderPick(r.createdAt.part("year"));
  // non-json has no `at`
  // @ts-expect-error
  r.name.at("x", null! as Schema.Top);
  // nullable json still offers at
  orderPick(r.meta.at("x", null! as typeof import("../../src/model/Column.js").default.Int32));
});

test("3. derived refs are excluded from the value side (RefOf)", () => {
  gt2(r.c01);
  gt2(5);
  const w = r.data.at("weight", null! as typeof import("../../src/model/Column.js").default.Int32);
  // @ts-expect-error no column-vs-derived arm in one scope
  gt2(w);
  // @ts-expect-error scalar refs stay excluded as before
  gt2(null! as ScalarRef<number>);
});

test("4. scalar family preserved", () => {
  const sw = s.at("weight", null! as typeof import("../../src/model/Column.js").default.Int32);
  scalarOrderPick(sw);
  scalarOrderPick(sw.abs());
  // @ts-expect-error a scalar-rooted tree is not an own column
  groupPick(sw);
  expectTypeOf(sw.gt(3)).toEqualTypeOf<WhereExpr>();
});

test("5. opacity rides the derived ref", () => {
  const rank = r.data.rank();
  type Built = ReturnType<typeof rank.gt>;
  expectTypeOf<BuildOpaqueN<Built>>().toEqualTypeOf<Scope.OpaqueN>();
  const w = r.data.at("weight", null! as typeof import("../../src/model/Column.js").default.Int32);
  expectTypeOf<BuildOpaqueN<ReturnType<typeof w.gt>>>().toEqualTypeOf<{}>();
  orderPick(rank);
});

test("6. no any leaks; outputs carry only their own family's operators", () => {
  const w = r.data.at("weight", null! as typeof import("../../src/model/Column.js").default.Int32);
  expectTypeOf(w).not.toBeAny();
  expectTypeOf(r.data).not.toBeAny();
  expectTypeOf(s).not.toBeAny();
  // a numeric output has abs but not at/part
  w.abs();
  // @ts-expect-error
  w.at("x", null! as Schema.Top);
  // @ts-expect-error
  w.part("month");
  // the derived marker is present and required
  expectTypeOf<(typeof w)[typeof derivedSym]>().toEqualTypeOf<true>();
  // own refs do not carry it
  expectTypeOf<typeof r.id>().not.toHaveProperty(derivedSym);
  // comparison value type follows the output: a string output refuses a number
  const str = r.data.at("name", null! as typeof import("../../src/model/Column.js").default.String);
  str.like("a%");
  // @ts-expect-error
  str.gt(3);
});
