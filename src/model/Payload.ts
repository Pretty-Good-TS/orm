import type { Effect } from "effect";
import type * as Brand from "effect/Brand";
import type Orm from "../Orm.js";
import Association from "./Association.js";
import type Class from "./Class.js";
import type Column from "./Column.js";
import type { HooksOf, IsAssociationKey, PolyIs, RecordType, Refuse, RefuseValue } from "./Record.js";
import type { ArraysRefused, CanUseArrays, ColumnValues, IsArray, ValidTags } from "./Relation.js";

// The type level of writes (writes.md §3): the payload a write takes,
// derived from the model's columns block through the write-side brands
// Column.ts declares, the association slots, the drafts and hook contexts
// (§6), and the E and R readers the terminals thread. Every type here is a
// homomorphic mapped type over the instance, so a payload key renames with
// its column (the rename invariant), and every value position is
// `Column.Untagged`, the ColumnValues rule: identity tags are checked at
// the door (ValidTags).
namespace Payload {
  /** The column keys of the instance: what `ColumnValues` keys (columns
   * only, no association members, no methods, no single-column
   * polymorphic reference). */
  type ColumnKey<Inst> = Exclude<keyof ColumnValues<Inst>, "~orm.typeError">;

  /** A column `create` may leave out: nullable, database-generated,
   * app-generated, defaulted, or the lock version (zero when absent). */
  type OptionalOnCreate<V> = null extends V
    ? true
    : Column.IsGenerated<V> extends true
      ? true
      : Column.IsGenerate<V> extends true
        ? true
        : Column.IsDefaulted<V> extends true
          ? true
          : Column.IsLockVersion<V> extends true
            ? true
            : false;

  /** A column `update` never takes: database-generated, immutable, or the
   * lock version (the write manages it). */
  type AbsentOnUpdate<V> = Column.IsGenerated<V> extends true
    ? true
    : Column.IsImmutable<V> extends true
      ? true
      : Column.IsLockVersion<V> extends true
        ? true
        : false;

  /** What `create` takes: every column, required unless nullable,
   * database-generated, app-generated, defaulted or the lock version
   * (a relation's narrowing `N` makes its columns optional too, typed as
   * the narrowed value: the relation's equalities fill them at runtime),
   * plus the association slots (writes.md §3): a record of the target, an
   * inline insert, `Target.values(...)`; a required hasOne is a required
   * member, every other slot optional. */
  export type Values<Inst, N = {}> = ColumnValuesOf<Inst, N, true> & {
    [M in keyof Inst as M extends AssocKey<Inst>
      ? IsThrough<Inst[M]> extends true
        ? never
        : RequiredSlot<Inst, M> extends true
          ? never
          : M
      : never]?: CreateSlot<Inst, M>;
  } & {
    [M in keyof Inst as M extends AssocKey<Inst>
      ? RequiredSlot<Inst, M> extends true
        ? M
        : never
      : never]: CreateSlot<Inst, M>;
  };
  /** What a payload takes for one column: its plain value, or the refusal
   * for an array column where the registered adapter has no arrays. */
  type Written<V> = CanUseArrays extends true
    ? Column.Untagged<V>
    : IsArray<V> extends true
      ? ArraysRefused
      : Column.Untagged<V>;
  /** The columns-only payload of the slot-less doors (`insertAll`,
   * `upsert`, `upsertAll`, `findOrCreateBy`, writes.md §2): the same
   * column rules as `Values`, with no association slots and so no member
   * standing in for a reference key, which stays a plain required column. */
  export type RowValues<Inst, N = {}> = ColumnValuesOf<Inst, N, false>;
  /** `Slots` says whether a reference key column may be left out for the
   * member (the slot-carrying `Values`) or not (`RowValues`). */
  type ColumnValuesOf<Inst, N, Slots extends boolean> = {
    [K in keyof Inst as Refuse<
      Inst,
      K extends ColumnKey<Inst>
        ? K extends SuppliedByN<N>
          ? never
          : OptionalOnCreate<Inst[K]> extends true
            ? never
            : Slots extends true
              ? K extends ReferenceKeys<Inst>
                ? never
                : K
              : K
        : never
    >]: RefuseValue<Inst, Written<Inst[K]>>;
  } & {
    [K in keyof Inst as K extends ColumnKey<Inst>
      ? K extends SuppliedByN<N>
        ? never
        : OptionalOnCreate<Inst[K]> extends true
          ? K
          : Slots extends true
            ? K extends ReferenceKeys<Inst>
              ? K
              : never
            : never
      : never]?: Written<Inst[K]>;
  } & {
    [K in keyof Inst as K extends ColumnKey<Inst> ? (K extends SuppliedByN<N> ? K : never) : never]?: K extends keyof N
      ? N[K]
      : never;
  };
  /** The keys of `N` an equality can fill: narrowed to ONE value. An
   * in-list of several values narrows the type to their union, which no
   * default can supply, so such a column stays required. */
  type SuppliedByN<N> = { [K in keyof N]: IsUnion<N[K]> extends true ? never : K }[keyof N];
  /** The key columns of the belongsTo and polymorphic members: optional
   * on create, since the member may be supplied instead
   * (`RequiredReferences` holds the exactly-one-of rule at the door). */
  type ReferenceKeys<Inst> = {
    [M in keyof Inst]-?: Inst[M] extends { readonly kind: "belongsTo" | "polymorphicBelongsTo" }
      ? ReferenceKeyColumns<Inst, M>
      : never;
  }[keyof Inst];
  type IsUnion<T, U = T> = [T] extends [never]
    ? false
    : T extends unknown
      ? [U] extends [T]
        ? false
        : true
      : never;

  /** The keys a payload definitely supplies: present with a type that
   * excludes `undefined` (the runtime strips an undefined value, so a
   * possibly-undefined key is no supply). */
  export type SuppliedKeys<C> = {
    [K in keyof C]-?: undefined extends C[K] ? never : K;
  }[keyof C];

  /** The excess-key refusal at a slot-less write door (`insertAll`,
   * `upsert`, `upsertAll`, `findOrCreateBy`, the bulk verbs): a payload key
   * that names no column is refused by name (an inferred payload type
   * would otherwise absorb it, since a generic intersection is not
   * excess-property checked). The nesting doors use `Only<C, keyof
   * Values<...>>` instead, which admits the slots. */
  export type OnlyColumns<Inst, C> = {
    readonly [K in Exclude<keyof C, ColumnKey<Inst>>]: never;
  };

  /** `insertAll`'s options: insert-or-skip (`ON CONFLICT DO NOTHING`);
   * insert-or-update is `upsertAll` (writes.md §2). */
  export type InsertAllOptions = { readonly onConflict?: "skip" };

  /** The narrowing of a write's result (writes.md §1): for a column the
   * payload names, the payload's literal type (an explicit `undefined`
   * counts as unnamed); for the rest, the narrowing `N` the receiver or
   * relation carried; folded per column with the before-hook's patch type
   * `Patch`: a column the patch always sets takes the patch's type, one
   * it may set (a `void` arm, or an optional key) takes the payload or
   * kept narrowing unioned with the patch's type, and an untyped patch
   * (`any`) may set anything, so no narrowing survives. A polymorphic
   * member the payload names writes its reference columns, so what `N` said
   * about them is dropped. */
  export type Narrowed<Inst, C, N, Patch = never> = IsAny<Patch> extends true
    ? {}
    : {
        [K in keyof Inst as K extends ColumnKey<Inst>
          ? K extends keyof C | Exclude<keyof N, WrittenByMember<Inst, C>> | PatchKeys<Patch>
            ? K
            : never
          : never]: AlwaysSets<Patch, K> extends true
          ? PatchValue<Patch, K>
          : K extends PatchKeys<Patch>
            ? BaseNarrowing<C, N, K, WrittenByMember<Inst, C>> | PatchValue<Patch, K>
            : BaseNarrowing<C, N, K>;
      };
  /** The reference columns of the polymorphic members a payload names. Over
   * the payload's keys, not the instance's, as `NoDoubleReference` is. */
  type WrittenByMember<Inst, C> = {
    [M in keyof C]: M extends AssocKey<Inst>
      ? M extends keyof Inst
        ? Inst[M] extends { readonly kind: "polymorphicBelongsTo" }
          ? ReferenceKeyColumns<Inst, M>
          : never
        : never
      : never;
  }[keyof C];
  type BaseNarrowing<C, N, K, Dropped = never> = K extends Dropped
    ? unknown
    : K extends keyof C
    ? [Exclude<C[K], undefined>] extends [never]
      ? K extends keyof N
        ? N[K]
        : unknown
      : Exclude<C[K], undefined>
    : K extends keyof N
      ? N[K]
      : unknown;
  type IsAny<T> = 0 extends 1 & T ? true : false;
  /** The object arms of a patch type (the `void`/`undefined` arm dropped). */
  type PatchObjects<Patch> = Exclude<Patch, void | undefined>;
  type PatchKeys<Patch> = PatchObjects<Patch> extends infer O ? (O extends unknown ? keyof O : never) : never;
  type PatchValue<Patch, K> = PatchObjects<Patch> extends infer O
    ? O extends unknown
      ? K extends keyof O
        ? Exclude<O[K], undefined>
        : never
      : never
    : never;
  /** A column every outcome of the patch sets: no `void` arm, and the key
   * required in every object arm. */
  type AlwaysSets<Patch, K> = [Patch] extends [never]
    ? false
    : [Extract<Patch, void | undefined>] extends [never]
      ? false extends RequiredIn<PatchObjects<Patch>, K>
        ? false
        : true
      : false;
  type RequiredIn<O, K> = O extends unknown
    ? K extends keyof O
      ? {} extends Pick<O, K>
        ? false
        : true
      : false
    : never;

  // ---- hooks (writes.md §6) ----

  export type HookName = (typeof hookNames)[number];
  /** The eight hook names, in the order a write meets them; the one list
   * the chain's refusal and reflection's collection both read. */
  export const hookNames = [
    "validate",
    "beforeCreate",
    "beforeUpdate",
    "beforeDelete",
    "afterCreate",
    "afterUpdate",
    "afterDelete",
    "afterCommit",
  ] as const;

  // The hook-facing types are read through the polymorphic `this` of a
  // class body (`this: Model.Draft<this>`), where every conditional over
  // `this[K]` stays deferred and a key-remapped mapped type over `this`
  // is opaque to property access (probed 2026-10-22). So the base class
  // carries a PHANTOM computed at define time, where the columns are
  // concrete, and the hook-facing types index into it: `this[key]["draft"]`
  // resolves through the constraint to the concrete shape, exact. The
  // patch shapes are homomorphic over the concrete columns too.

  /** What a before-hook on create may patch: every column except the
   * database-generated ones and the lock version (immutable ones may be
   * set here, the row does not exist yet). */
  export type CreatePatch<Inst> = {
    readonly [K in keyof Inst as K extends ColumnKey<Inst> ? K : never]?: Column.IsGenerated<Inst[K]> extends true
      ? never
      : Column.IsLockVersion<Inst[K]> extends true
        ? never
        : Written<Inst[K]>;
  };
  type NoExcessPatch<P, Inst> = { readonly [K in keyof P as K extends keyof CreatePatch<Inst> ? never : K]: never };
  /** What a before-hook on update may patch, and what the update-side
   * contexts carry as `changes`: the `Changes` shape. */
  export type UpdatePatch<Inst> = {
    readonly [K in keyof Inst as K extends ColumnKey<Inst> ? K : never]?: AbsentOnUpdate<Inst[K]> extends true
      ? never
      : Written<Inst[K]>;
  };

  export const hookTypesKey = Symbol("orm.hooks.types");
  /** The shape of the define-time phantom (the constraint the hook-facing
   * aliases index through). Branded like an association so no column
   * door counts it; never set at runtime. */
  export type WithPhantom = {
    readonly [hookTypesKey]: {
      readonly [Association.brand]: true;
      readonly draft: unknown;
      readonly patch: unknown;
      readonly createPatch: unknown;
      readonly updatePatch: unknown;
      readonly previous: unknown;
    };
  };
  type Phantom<Inst extends WithPhantom> = Inst[typeof hookTypesKey];

  declare const draftKey: unique symbol;
  /** The would-be row as an instance of the class (writes.md §6): the
   * columns (those `create` may leave out possibly undefined), the
   * class's methods and descriptors as the class has them, and `patch`, a
   * const identity over the patch shape that keeps literals. No adapter
   * and no handles: `Model.record` refuses it. */
  export type Draft<Inst extends WithPhantom> = Phantom<Inst>["draft"] &
    Omit<Inst, keyof Phantom<Inst>["draft"] | typeof hookTypesKey> & {
      readonly patch: Phantom<Inst>["patch"];
      readonly [draftKey]: true;
    };
  /** `Model.record`'s door, intersected onto the argument: a draft
   * carries the draft mark and is refused; a record carries none. */
  export type NotDraft = { readonly [draftKey]?: never };
  /** The receiver as the update-side hooks see it: the columns exactly
   * (through the phantom), the rest of the record as `RecordType` types
   * it (exact when the class is named, `Model.Update<Ticket>`). */
  export type Previous<Inst extends WithPhantom> = Phantom<Inst>["previous"] &
    Omit<RecordType<Inst, {}, {}, "atLeast">, keyof Phantom<Inst>["previous"]>;

  export namespace Hook {
    /** On every hook: the transaction adapter. */
    export type Context<Inst> = { readonly tx: Orm.DefaultAdapter };
    /** `afterCommit`'s context (traits.md "Hooks: a chain step"): after
     * the write's transaction committed, so no `tx`; the update pair on
     * update, neither on create and delete. */
    export type AfterCommit<Inst extends WithPhantom> =
      | { readonly previous: Previous<Inst>; readonly changes: Phantom<Inst>["updatePatch"] }
      | { readonly previous?: undefined; readonly changes?: undefined };
    /** `validate`'s context: `previous` and `changes` present together on
     * update, both absent on create. */
    export type Validate<Inst extends WithPhantom> = Context<Inst> &
      (
        | { readonly previous: Previous<Inst>; readonly changes: Phantom<Inst>["updatePatch"] }
        | { readonly previous?: undefined; readonly changes?: undefined }
      );
  }
  /** The update-side hooks' context: the receiver as it was, and the
   * RESOLVED change set (the request merged with generation and with the
   * patches as they come to exist; in `afterUpdate`, exactly what was
   * written). */
  export type Update<Inst extends WithPhantom> = Hook.Context<Inst> & {
    readonly previous: Previous<Inst>;
    readonly changes: Phantom<Inst>["updatePatch"];
  };

  /** What a hook may return: the patch (or nothing), plainly, as an
   * Effect with any E and R, or as a promise. */
  export type HookOutcome<P> = P | void | undefined | Effect.Effect<P | void, any, any> | PromiseLike<P | void>;

  /** The base class's instance phantom for hooks: the define-time draft,
   * patch and context shapes over the chain's instance, read by `Draft`,
   * `Update` and the hook-facing aliases. Branded like an association so
   * no column door counts it; never set at runtime. (The hooks themselves
   * are chain blocks, traits.md "Hooks: a chain step".) */
  export interface HookTypes<Inst> {
    readonly [hookTypesKey]: {
      readonly [Association.brand]: true;
      readonly draft: DraftColumns<Inst>;
      // the patch type rides the argument too, so the literal's keys are
      // contextually linked to the columns for rename (the `where` door)
      // a key outside the patch shape is refused by name too: a trait's
      // phantom joins the host's as a later overload, and a column-less
      // trait's `{}` patch shape would accept any literal otherwise
      readonly patch: <const P extends CreatePatch<Inst>>(patch: P & CreatePatch<Inst> & NoExcessPatch<P, Inst>) => P;
      readonly createPatch: CreatePatch<Inst>;
      readonly updatePatch: UpdatePatch<Inst>;
      readonly previous: { readonly [K in keyof Inst as K extends ColumnKey<Inst> ? K : never]: Inst[K] };
    };
  }

  // ---- the .hooks chain step (traits.md "Hooks: a chain step") ----

  /** What a hook of each name receives first: the draft for the three
   * draft hooks, the record over the transaction for the rest. */
  export type HookSubject<Inst extends WithPhantom, K extends HookName> = K extends
    | "validate"
    | "beforeCreate"
    | "beforeUpdate"
    ? Draft<Inst>
    : RecordType<Inst, {}, {}, "atLeast">;
  /** Its context object: the update pair where there is one. */
  export type HookContext<Inst extends WithPhantom, K extends HookName> = K extends "validate"
    ? Hook.Validate<Inst>
    : K extends "beforeUpdate" | "afterUpdate"
      ? Update<Inst>
      : K extends "afterCommit"
        ? Hook.AfterCommit<Inst>
        : Hook.Context<Inst>;
  /** What it may produce: a patch on the two before-hooks, nothing else. */
  export type HookResult<Inst extends WithPhantom, K extends HookName> = K extends "beforeCreate"
    ? Phantom<Inst>["createPatch"]
    : K extends "beforeUpdate"
      ? Phantom<Inst>["updatePatch"]
      : void;
  /** One hook function. `P` is a trait's parameters, its trailing argument;
   * `never` on a model's chain, where the argument is absent. */
  export type HookFn<Inst extends WithPhantom, K extends HookName, P = never> = [P] extends [never]
    ? (subject: HookSubject<Inst, K>, context: HookContext<Inst, K>) => HookOutcome<HookResult<Inst, K>>
    : (subject: HookSubject<Inst, K>, context: HookContext<Inst, K>, params: P) => HookOutcome<HookResult<Inst, K>>;
  /** A `.hooks` block: optional members named by hook name. */
  export type HookBlock<Inst extends WithPhantom, P = never> = {
    readonly [K in HookName]?: HookFn<Inst, K, P>;
  };
  /** A key that is not a hook name is refused by name: a misspelling is a
   * type error, not an inert member. */
  export type NoExcessHooks<B> = { readonly [K in Exclude<keyof B, HookName>]: never };

  /** The return types of the named hook across the chain's blocks, read
   * off the tuple the instance carries (`Record_.HooksOf`), through the
   * optional modifier a block typed as `HookBlock<T>` carries. */
  type BlocksReturn<Inst, K extends HookName> = HooksOf<Inst>[number] extends infer B
    ? B extends unknown
      ? K extends keyof B
        ? NonNullable<B[K]> extends (...args: never[]) => infer R
          ? R
          : never
        : never
      : never
    : never;
  type EffectArm<R> = Extract<R, Effect.Effect<any, any, any>>;
  /** The union of the named hooks' E across the blocks (Effect hooks
   * only; a promise hook contributes nothing, and so does a block typed
   * as `Model.HookBlock<T>`, whose declared outcome reads as `any`). The
   * tuple guard: `infer` from `never` would read `unknown`. */
  export type HookFailure<Inst, K extends HookName> = [EffectArm<BlocksReturn<Inst, K>>] extends [never]
    ? never
    : EffectArm<BlocksReturn<Inst, K>> extends Effect.Effect<any, infer E, any>
      ? IsAny<E> extends true
        ? never
        : E
      : never;
  export type HookRequirements<Inst, K extends HookName> = [EffectArm<BlocksReturn<Inst, K>>] extends [never]
    ? never
    : EffectArm<BlocksReturn<Inst, K>> extends Effect.Effect<any, any, infer R>
      ? IsAny<R> extends true
        ? never
        : Exclude<R, Orm.Adapter>
      : never;
  /** The before-hooks' patch type across the blocks: each return unwrapped
   * from Effect, promise and void, unioned (a column one block always
   * sets reads as may-set when another block exists, which is sound: the
   * fold never claims more than every block guarantees); `any` for an
   * untyped promise hook; `never` when no block declares the hook. */
  export type PatchOf<Inst, Mode extends "create" | "update"> = Unwrap<
    BlocksReturn<Inst, Mode extends "create" ? "beforeCreate" : "beforeUpdate">
  >;
  type Unwrap<R> = IsAny<R> extends true
    ? any
    : R extends Effect.Effect<infer A, any, any>
      ? A
      : R extends PromiseLike<infer A>
        ? A
        : R;

  type CreateHooks = "validate" | "beforeCreate" | "afterCreate" | "afterCommit";
  type UpdateHooks = "validate" | "beforeUpdate" | "afterUpdate" | "afterCommit";
  type DeleteHooks = "beforeDelete" | "afterDelete" | "afterCommit";

  /** The association members whose routing columns a change set touches
   * (writes.md §1): a belongsTo or polymorphic member one of whose key
   * columns is in the changes (`ReferenceKeyColumns`: the picked column(s)
   * by their stamped names, else the convention columns; every picked key
   * is stamped, since `Association.OwnForeignKey` refuses an untagged
   * pick). Has-side members route through the child and are never
   * dropped. */
  export type RoutedMembers<Inst, CK extends PropertyKey, Keys extends PropertyKey = keyof Inst> = {
    [M in keyof Inst]-?: M extends Keys
      ? Inst[M] extends { readonly kind: "belongsTo" | "polymorphicBelongsTo" }
        ? [Extract<ReferenceKeyColumns<Inst, M>, CK>] extends [never]
          ? never
          : M
        : never
      : never;
  }[keyof Inst];

  /** The include tree `update` keeps: every loaded branch except those
   * routed through a changed column. Only the LOADED branches are read
   * (`Keys = keyof I`), so a record with nothing loaded reads no member
   * type, which is what lets a child's chain body update its parent. */
  export type KeptIncludes<Inst, I, C> = Omit<I, RoutedMembers<Inst, keyof C, keyof I>>;
  /** The include tree of the record `update` returns: what the receiver
   * kept plus what the change's slots built. One alias on purpose: two
   * record types over structurally equal include literals compare their
   * `update` members by this alias's arguments, where a bare intersection
   * of the two parts is not provably identical (the Strict-is-what-a-
   * query-returns pin). */
  export type UpdatedIncludes<Inst, I, C> = KeptIncludes<Inst, I, C> & IncludesOf<Inst, C>;

  /** The columns a bulk update cannot generate: `.generate` entries with
   * `onUpdate`, which need the row. */
  type RowUpdateColumns<Inst> = {
    [K in keyof Inst]-?: K extends ColumnKey<Inst>
      ? Column.IsRowUpdateGenerated<Inst[K]> extends true
        ? K
        : never
      : never;
  }[keyof Inst];
  /** The bulk-update door (writes.md §2): refused by name when a
   * row-aware `onUpdate` generator's column is not supplied. */
  export type BulkGenerators<Inst, C> = [Exclude<RowUpdateColumns<Inst>, SuppliedKeys<C>>] extends [never]
    ? unknown
    : Orm.TypeError<`a bulk update cannot run the row-aware generator of "${Exclude<RowUpdateColumns<Inst>, SuppliedKeys<C>> & string}"; supply the column or update records one by one`>;

  // ---- upserts and find-or-create (writes.md §2) ----

  /** Whether the registered adapter's dialect names an insert's conflict
   * target (`ON CONFLICT (cols)`), read program-wide off
   * `Orm.DefaultAdapter` like `CanOrderDurations`. */
  export type HasConflictTargets = Orm.DefaultAdapter extends {
    readonly capabilities: { readonly conflictTargets: true };
  }
    ? true
    : false;

  /** "No pick": the type a picker's keys default to when the option is
   * absent, so absence and an inferred key set are told apart. */
  declare const noPick: unique symbol;
  export type NoPick = typeof noPick;

  /** A column pick: `(c) => [c.email, c.name]` over the keys-echo of the
   * instance (the has-side foreign-key picker's shape). The picked keys
   * are inferred from the picker's RETURN, which is what lets the options
   * object stay context-sensitive without fixing a type parameter early
   * (probed 2026-10-21: an options type parameter inferred from the whole
   * object was fixed to its constraint the moment the arrow needed a
   * contextual type). */
  type ColumnPicker<Inst, R> = (c: Association.ColumnNames<Inst>) => R;
  /** What a picker may return: a list of column tags. The type
   * parameters carry the RETURN type (not the keys), so an empty pick
   * (`() => []`, `never[]`) is told apart from an absent option
   * (`NoPick`): inferring keys alone yields no candidate for either. */
  export type Picks = readonly Association.ColumnTag<PropertyKey>[];
  type PickedKeys<R> = [R] extends [NoPick]
    ? NoPick
    : R extends readonly never[]
      ? never // an empty pick: inferring the key off `never` would yield the constraint
      : R extends readonly Association.ColumnTag<infer K>[]
        ? K
        : never;

  /** The upsert options with a conflict target (writes.md §2): `conflict`
   * picks the target columns where the dialect names targets and is
   * refused where it does not; `update` picks which supplied columns the
   * conflict branch writes. `T` and `U` are the picked keys, `NoPick`
   * when `update` is absent. The update-only form is `UpdateOnlyOptions`:
   * two shapes, two overloads, so no check has to mention the payload
   * and the picked keys together (probed 2026-10-21: such a check fixed
   * the keys before the picker was typed). */
  export type ConflictOptions<Inst, T, U> = HasConflictTargets extends true
    ? { readonly conflict: ColumnPicker<Inst, T>; readonly update?: ColumnPicker<Inst, U> }
    : {
        readonly conflict: Orm.TypeError<"the registered dialect names no conflict target (MySQL resolves ON DUPLICATE KEY UPDATE against any unique key); drop the conflict option">;
        readonly update?: ColumnPicker<Inst, U>;
      };
  /** The options without a target: the primary key is the target where
   * the dialect names one, any unique key where it does not. */
  export type UpdateOnlyOptions<Inst, U> = {
    readonly conflict?: never;
    readonly update: ColumnPicker<Inst, U>;
  };

  /** The target keys: the picked ones, else the primary key where the
   * dialect names targets, else none (any unique key). `T` is the
   * conflict picker's return type. */
  type TargetKeys<Inst, T> = [T] extends [NoPick]
    ? HasConflictTargets extends true
      ? "id" & ColumnKey<Inst>
      : never
    : PickedKeys<T>;
  /** The refusal the picks earn, or `never`: a nullable target column
   * (NULLs are distinct, the row could never conflict); an update pick
   * that is empty, names a column the payload did not supply, or names a
   * target column. Read on the RETURN type (`UpsertResult`), the
   * type-level refusal pattern (effect.md): a check on the options
   * parameter itself would fix the picked keys before the picker is
   * typed (probed 2026-10-21). */
  export type UpsertRefusal<Inst, C, T, U> = [
    Extract<TargetKeys<Inst, T>, NullableKey<Inst>>,
  ] extends [never]
    ? [U] extends [NoPick]
      ? never
      : [PickedKeys<U>] extends [never]
        ? Orm.TypeError<"an empty update pick writes nothing on the conflict branch; pick a column, or use insertAll with onConflict skip">
        : [Exclude<PickedKeys<U>, keyof C>] extends [never]
          ? [Extract<PickedKeys<U>, TargetKeys<Inst, T>>] extends [never]
            ? never
            : Orm.TypeError<`the conflict target "${Extract<PickedKeys<U>, TargetKeys<Inst, T>> & string}" is never written on the conflict branch`>
          : Orm.TypeError<`"${Exclude<PickedKeys<U>, keyof C> & string}" is not supplied by the payload, so the conflict branch cannot write it`>
    : Orm.TypeError<`"${Extract<TargetKeys<Inst, T>, NullableKey<Inst>> & string}" is nullable and cannot be a conflict target: a unique index treats NULLs as distinct`>;

  /** The narrowing an upsert's record carries (writes.md §2): the columns
   * written on BOTH branches. The conflict target is the literal on the
   * insert branch and what the existing row matched on otherwise, so it
   * holds the literal either way; the update set is written either way.
   * A supplied column outside them keeps the existing row's value on the
   * conflict branch and reads as declared. With no target (a dialect
   * without `conflictTargets`, where any unique key may have matched)
   * only the update set narrows. The default update set mirrors the
   * runtime's: every supplied column (the relation's single-valued
   * equalities included) except database-generated, immutable,
   * lock-version and app-generated ones; an app-generated column with
   * `onUpdate` IS written when supplied, but the column form's flag is
   * runtime-only, so the type keeps those declared (a `.generate` block's
   * `onUpdate` rides the phantom and counts). */
  export type UpsertNarrowed<Inst, C, N, T, U> = Narrowed<
    Inst,
    Pick<C, UpsertWritten<Inst, C, N, T, U> & keyof C>,
    Pick<N, UpsertWritten<Inst, C, N, T, U> & keyof N>
  >;
  type UpsertWritten<Inst, C, N, T, U> =
    | TargetKeys<Inst, T>
    | ([U] extends [NoPick] ? DefaultUpdateSet<Inst, SuppliedKeys<C> | SuppliedByN<N>> : PickedKeys<U>);
  type DefaultUpdateSet<Inst, Supplied extends PropertyKey> = {
    [K in keyof Inst]-?: K extends Supplied & ColumnKey<Inst>
      ? Column.IsGenerated<Inst[K]> extends true
        ? never
        : Column.IsImmutable<Inst[K]> extends true
          ? never
          : Column.IsLockVersion<Inst[K]> extends true
            ? never
            : Column.IsGenerate<Inst[K]> extends true
              ? Column.IsRowUpdateGenerated<Inst[K]> extends true
                ? K
                : Column.IsUpdateGenerated<Inst[K]> extends true
                  ? K
                  : never
              : K
      : never;
  }[keyof Inst];

  /** An upsert's terminal: the record (or count) when the picks pass,
   * else the refusal in E (`EffectPromise<never, TypeError<...>>`). */
  export type UpsertResult<Inst, C, T, U, A, E, R> = [UpsertRefusal<Inst, C, T, U>] extends [never]
    ? Orm.EffectPromise<A, E, R>
    : Orm.EffectPromise<never, UpsertRefusal<Inst, C, T, U>, never>;
  type NullableKey<Inst> = {
    [K in keyof Inst]-?: K extends ColumnKey<Inst> ? (null extends Inst[K] ? K : never) : never;
  }[keyof Inst];

  /** The payload check of the forms without a conflict target: where the
   * dialect names targets the primary key is the target, so `id` must be
   * supplied (a row with nothing to conflict on is a plain insert). */
  export type IdRequired<C> = HasConflictTargets extends true
    ? "id" extends SuppliedKeys<C>
      ? unknown
      : Orm.TypeError<"without a conflict option the primary key is the conflict target, so the payload must carry the id">
    : unknown;

  /** `findOrCreateBy`'s criteria: equalities on columns with `null`
   * removed from every value (writes.md §2): a unique index treats NULLs
   * as distinct, so a null criterion could never conflict and the
   * insert-skip would duplicate on every call. */
  export type FindCriteria<Inst> = {
    [K in keyof Inst as Refuse<Inst, K extends ColumnKey<Inst> ? K : never>]?: RefuseValue<
      Inst,
      Exclude<Written<Inst[K]>, null>
    >;
  };
  type RequiredKeys<T> = { [K in keyof T]-?: {} extends Pick<T, K> ? never : K }[keyof T];
  /** Criteria and extra together must cover the required columns of
   * `Values`. */
  export type Covers<Inst, N, K, X> = [
    Exclude<RequiredKeys<RowValues<Inst, N>>, keyof K | keyof X>,
  ] extends [never]
    ? unknown
    : Orm.TypeError<`findOrCreateBy: "${Exclude<RequiredKeys<RowValues<Inst, N>>, keyof K | keyof X> & string}" is required and neither the criteria nor the extra supplies it`>;

  // ---- what each verb fails with and needs (writes.md §6, §8) ----
  /** No hooks: `upsert`, `upsertAll`, `insertAll`. */
  export type UpsertError<Inst> = Orm.Failure | Orm.DecodeFailed | Orm.ValidationFailed | GeneratorFailure<Inst>;
  export type UpsertRequirements<Inst> = Orm.Adapter | GeneratorRequirements<Inst>;
  export type CreateError<Inst> = UpsertError<Inst> | HookFailure<Inst, CreateHooks>;
  export type UpdateError<Inst> =
    | Orm.Failure
    | Orm.DecodeFailed
    | Orm.ValidationFailed
    | Orm.StaleRecord
    | GeneratorFailure<Inst>
    | HookFailure<Inst, UpdateHooks>;
  export type DeleteError<Inst> = Orm.Failure | Orm.StaleRecord | HookFailure<Inst, DeleteHooks>;
  export type BulkError<Inst> = Orm.Failure | Orm.ValidationFailed | GeneratorFailure<Inst>;
  export type CreateRequirements<Inst> =
    | Orm.Adapter
    | GeneratorRequirements<Inst>
    | HookRequirements<Inst, CreateHooks>;
  /** Record verbs: the record captured its adapter, so only the
   * generators' and hooks' services remain. */
  export type UpdateRequirements<Inst> = GeneratorRequirements<Inst> | HookRequirements<Inst, UpdateHooks>;
  export type DeleteRequirements<Inst> = HookRequirements<Inst, DeleteHooks>;

  /** What `update` takes: every column optional, except database-generated,
   * immutable and lock-version columns, which are absent; plus the
   * singular association slots (writes.md §3): a record, an inline insert,
   * `Target.changes(...)`, or `null` on a nullable key. Plural and through
   * members have no slot. */
  export type Changes<Inst> = {
    [K in keyof Inst as Refuse<
      Inst,
      K extends ColumnKey<Inst> ? (AbsentOnUpdate<Inst[K]> extends true ? never : K) : never
    >]?: RefuseValue<Inst, Written<Inst[K]>>;
  } & {
    // keyed by name, the kind test in the value: a plural or through
    // member's slot is `never`
    [M in keyof Inst as M extends AssocKey<Inst> ? M : never]?: Inst[M] extends {
      readonly kind: "belongsTo" | "polymorphicBelongsTo" | "hasOne";
    }
      ? UpdateSlot<Inst, M>
      : never;
  };

  // ---- association slots (writes.md §3, §4) ----

  /** The runtime brand of `Target.values(...)` and `Target.changes(...)`:
   * a symbol-keyed property naming the kind and the class, invisible to
   * `Object.keys`, so the object otherwise reads as the plain payload. */
  export const payloadMark = Symbol("orm.payload");
  export type PayloadKind = "values" | "changes";
  export type Marked<T extends Class, Kind extends PayloadKind> = {
    readonly [payloadMark]: { readonly kind: Kind; readonly target: T };
  };
  /** `Target.values({...})`: the inline insert that names its class (the
   * polymorphic slot's spelling; optional elsewhere). */
  export type ValuesOf<T extends Class> = Values<InstanceType<T>> & Marked<T, "values">;
  /** `Target.changes({...})`: patch the one row the member reaches. */
  export type ChangesOf<T extends Class> = Changes<InstanceType<T>> & Marked<T, "changes">;
  type ValuesOfEach<T> = T extends Class ? ValuesOf<T> : never;
  type ChangesOfEach<T> = T extends Class ? ChangesOf<T> : never;

  /** The phantom every record type carries (optional, never set): the
   * instance, include tree and narrowing it was typed with, so a record
   * passed into a payload slot can be read back and re-typed. A record is
   * recognized by its members (`include`, `toJSON`), which no payload
   * object has (both are reserved column names). */
  export const recordMark = Symbol("orm.record.types");
  /** The instance type only: the include tree and narrowing must NOT ride
   * here, since a loaded branch is assignable to a scoped demand through
   * the serves-phantom, never by subtyping of the trees themselves. */
  export type RecordMark<Inst> = {
    readonly [recordMark]?: { readonly inst: Inst };
  };
  /** Any record of the target class (in any loaded state). */
  export type RecordOf<T extends Class> = {
    readonly include: unknown;
    toJSON(): unknown;
    readonly [recordMark]?: { readonly inst: InstanceType<T> };
  };
  type IsRecord<V> = V extends { readonly include: unknown; toJSON(): unknown } ? true : false;
  type RecordInst<R> = R extends { readonly [recordMark]?: infer M }
    ? NonNullable<M> extends { readonly inst: infer Inst }
      ? Inst
      : never
    : never;

  /** The association members of the instance (the hook phantom is
   * branded but has no kind). */
  export type AssocKey<Inst> = { [K in keyof Inst]-?: IsAssociationKey<Inst, K> extends true ? K : never }[keyof Inst];
  type TargetOf<V> = V extends { readonly target: () => infer T extends Class } ? T : never;
  /** A through member has no join row to write: never a slot. The key
   * filters read the KIND, never the slot type, so a model whose slots
   * reach back to it (User.profile, Profile.user) does not make the key
   * set depend on itself. */
  type IsThrough<V> = V extends { readonly kind: "hasManyThrough" | "hasOneThrough" } ? true : false;
  type TargetsOf<V> = V extends { readonly targets: readonly (() => infer T extends Class)[] } ? T : never;
  type Nullable<Inst, M extends keyof Inst> = IsRequiredMember<Inst, M> extends true ? never : null;
  type IsRequiredMember<Inst, M extends keyof Inst> = Association.IsRequired<Inst[M], Inst, M>;

  /** The child's columns the parent write injects through the has-side
   * association `A` (writes.md §3), mirroring the runtime's routing: a
   * lookup, never a scan. `A["inverse"]` names the member on the child
   * that points back, and the injected keys are that member's key
   * column(s): the belongsTo's convention or stamped picked key, or the
   * polymorphic member's convention columns. A column the parent does not
   * inject stays the child's own, required or not as declared. */
  export type InjectedKeys<CI, A> = A extends { readonly inverse: infer M }
    ? M extends keyof CI
      ? ReferenceKeyColumns<CI, M>
      : never
    : never;
  /** A has-side child's inline insert: `Values` with the injected columns
   * optional. */
  export type ChildValues<T extends Class, N = {}, A = never> = Omit<
    Values<InstanceType<T>, N>,
    InjectedKeys<InstanceType<T>, A>
  > &
    Partial<Pick<Values<InstanceType<T>, N>, InjectedKeys<InstanceType<T>, A> & keyof Values<InstanceType<T>, N>>>;

  /** The slot a member takes on create (writes.md §3's table). */
  type CreateSlot<Inst, M extends keyof Inst> = Inst[M] extends FirstRow
    ? never
    : Inst[M] extends { readonly kind: "belongsTo" }
    ?
        | RecordOf<TargetOf<Inst[M]>>
        | Values<InstanceType<TargetOf<Inst[M]>>>
        | ValuesOf<TargetOf<Inst[M]>>
        | Nullable<Inst, M>
    : Inst[M] extends { readonly kind: "polymorphicBelongsTo" }
      ? RecordOf<TargetsOf<Inst[M]>> | ValuesOfEach<TargetsOf<Inst[M]>> | Nullable<Inst, M>
      : Inst[M] extends { readonly kind: "hasOne" }
        ?
            | RecordOf<TargetOf<Inst[M]>>
            | ChildValues<TargetOf<Inst[M]>, Association.NarrowsOf<Inst[M]>, Inst[M]>
            | ValuesOf<TargetOf<Inst[M]>>
        : Inst[M] extends { readonly kind: "hasMany" }
          ? readonly (
              | RecordOf<TargetOf<Inst[M]>>
              | ChildValues<TargetOf<Inst[M]>, Association.NarrowsOf<Inst[M]>, Inst[M]>
              | ValuesOf<TargetOf<Inst[M]>>
            )[]
          : never;
  type RequiredSlot<Inst, M extends keyof Inst> = Inst[M] extends FirstRow
    ? false
    : Inst[M] extends { readonly kind: "hasOne" }
      ? IsRequiredMember<Inst, M>
      : false;
  /** A hasOne that is the first row of an ordered relation
   * (has-one-relation-target.md): it takes no writes, so its create and
   * update slots are `never` and a required one is not a required slot. */
  type FirstRow = { readonly kind: "hasOne"; readonly first: true };
  /** The slot a member takes on update: singular members only. */
  type UpdateSlot<Inst, M extends keyof Inst> = Inst[M] extends FirstRow
    ? never
    : Inst[M] extends { readonly kind: "belongsTo" }
    ?
        | RecordOf<TargetOf<Inst[M]>>
        | Values<InstanceType<TargetOf<Inst[M]>>>
        | ValuesOf<TargetOf<Inst[M]>>
        | ChangesOf<TargetOf<Inst[M]>>
        | Nullable<Inst, M>
    : Inst[M] extends { readonly kind: "polymorphicBelongsTo" }
      ?
          | RecordOf<TargetsOf<Inst[M]>>
          | ValuesOfEach<TargetsOf<Inst[M]>>
          | ChangesOfEach<TargetsOf<Inst[M]>>
          | Nullable<Inst, M>
      : Inst[M] extends { readonly kind: "hasOne" }
        ?
            | RecordOf<TargetOf<Inst[M]>>
            | ChildValues<TargetOf<Inst[M]>, Association.NarrowsOf<Inst[M]>, Inst[M]>
            | ValuesOf<TargetOf<Inst[M]>>
            | ChangesOf<TargetOf<Inst[M]>>
        : never;

  /** The excess-key refusal at a door: every key of C must be in
   * `Allowed`. */
  export type Only<C, Allowed extends PropertyKey> = {
    readonly [K in Exclude<keyof C, Allowed>]: never;
  };

  /** A required reference must be supplied (writes.md §3): a belongsTo
   * over a non-nullable key, or a required polymorphic member, as the
   * member OR as its key column(s) (`ReferenceKeyColumns`: the picked
   * columns by their stamped names, else the convention ones). This is the
   * "neither" half of the rule, on `create` only; "both" is
   * `NoDoubleReference`, on every door. The failing member becomes a
   * required key typed as the refusal, so the error names it. */
  export type RequiredReferences<Inst, C> = {
    readonly [M in keyof Inst as M extends AssocKey<Inst>
      ? Inst[M] extends { readonly kind: "belongsTo" | "polymorphicBelongsTo" }
        ? IsRequiredMember<Inst, M> extends true
          ? ReferenceMissing<Inst, C, M> extends true
            ? M
            : never
          : never
        : never
      : never]: Orm.TypeError<`supply the member "${M & string}" or its key column(s); the reference is required`>;
  };
  /** Both the member and any of its key column(s) in one payload is
   * refused, for every belongsTo and polymorphic member, required or
   * optional, on every door that takes a member slot (polymorphic-tags
   * design point 6): a reference has one source of truth. The elements of
   * a nested slot are checked by `NestedReferences`, which folds both
   * rules over them; the runtime's `Write.disagreement` keeps the
   * typed-around case. */
  // Ranges over the PAYLOAD's member keys, not the instance's: only a
  // member the payload names can be doubled, and reading every member's
  // kind would cycle over a parent updated from its child's chain body.
  export type NoDoubleReference<Inst, C> = {
    readonly [M in keyof C as M extends AssocKey<Inst>
      ? M extends keyof Inst
        ? Inst[M] extends { readonly kind: "belongsTo" | "polymorphicBelongsTo" }
          ? ReferenceDoubled<Inst, C, M> extends true
            ? M
            : never
          : never
        : never
      : never]: Orm.TypeError<`"${M & string}" is supplied beside its key column(s); a reference has one source of truth, so supply the member or the key, not both`>;
  };
  /** The key column(s) of a reference member as the type knows them: a
   * belongsTo's picked column by its stamped name (`Column.NameOf`, the
   * key-name stamp `define` applies) when the descriptor's `key` phantom
   * carries one, else its convention column (`<member>Id`); a polymorphic
   * member's picked columns by their stamped names (the type and id
   * columns, or the ref column; a picked column is a preset, so it is
   * always stamped), else its convention columns. Mirrors the runtime's
   * lookup, which reads the picker itself; nothing here guesses from
   * column tags. A single-column reference is never a payload key
   * (`ColumnValues` drops it), so it is kept here as a reference column
   * (`RefColumnKey`) and only the member can stand for it: a required ref
   * member is demanded. A stamped name is a column's by construction. */
  export type ReferenceKeyColumns<Inst, M extends keyof Inst> = Inst[M] extends {
    readonly kind: "belongsTo";
    readonly key?: infer Key;
  }
    ? [Column.NameOf<Exclude<Key, undefined>>] extends [never]
      ? `${M & string}Id` & ColumnKey<Inst>
      : Column.NameOf<Exclude<Key, undefined>> & ColumnKey<Inst>
    : Inst[M] extends {
          readonly kind: "polymorphicBelongsTo";
          readonly key?: infer Key;
          readonly typeKey?: infer TypeKey;
        }
      ? [Exclude<Key, undefined>] extends [never]
        ? ((`${M & string}Type` | `${M & string}Id`) & ColumnKey<Inst>) | (`${M & string}Ref` & RefColumnKey<Inst>)
        : (Column.NameOf<Exclude<Key, undefined>> | Column.NameOf<Exclude<TypeKey, undefined>>) & keyof Inst
      : never;
  /** The single-column polymorphic reference columns (the presets), which
   * `ColumnValues` leaves out. */
  type RefColumnKey<Inst> = {
    [K in keyof Inst]-?: Column.IsPolymorphicRef<Inst[K]> extends true ? K : never;
  }[keyof Inst];
  /** Neither the member nor all of its key columns are supplied. */
  type ReferenceMissing<Inst, C, M extends keyof Inst> = [ReferenceKeyColumns<Inst, M>] extends [never]
    ? false
    : M extends SuppliedKeys<C>
      ? false
      : [Exclude<ReferenceKeyColumns<Inst, M>, SuppliedKeys<C>>] extends [never]
        ? false
        : true;
  /** The member and at least one of its key columns are both supplied. */
  type ReferenceDoubled<Inst, C, M extends keyof Inst> = M extends SuppliedKeys<C>
    ? [Extract<ReferenceKeyColumns<Inst, M>, SuppliedKeys<C>>] extends [never]
      ? false
      : true
    : false;

  /** The two reference rules folded over the ELEMENTS of a nested slot
   * (writes.md §3, §15): every inline insert a payload carries (a plain
   * object or `Target.values`, singular or an element of a tuple) is
   * checked as a payload of its target, with the columns the owner injects
   * through a has-side slot counted as supplied for the "neither" rule
   * (`InjectedKeys`, the `HandleCreate` precedent; a belongsTo or
   * polymorphic slot injects nothing), and the fold recurses through the
   * element's own slots. A record, `Target.changes` and `null` contribute
   * `unknown`. Built as `NestedError` is: non-distributive, over a TUPLE's
   * elements only, `unknown` at a union or a non-tuple array (the slot's
   * constraint, what a signature comparison substitutes), so the fold
   * never walks the model graph and never `Omit`s over a record type. The
   * refusal lands at the element, under the slot's key, as the member
   * typed as the `Orm.TypeError`. */
  export type NestedReferences<Inst, C> = {
    readonly [M in keyof C as M extends AssocKey<Inst> ? M : never]: M extends keyof Inst
      ? SlotReferences<Inst, M, C[M]>
      : unknown;
  };
  // A tuple's elements are keyed by their index as a plain object, never
  // as a tuple: intersecting the payload's tuple with a second tuple
  // compares the array methods too, and the fresh literal then fails the
  // excess-property check against the check's element type alone.
  type SlotReferences<Inst, M extends keyof Inst, V> = [V] extends [readonly unknown[]]
    ? IsTuple<V> extends true
      ? { readonly [I in Extract<keyof V, `${number}`>]: ElementReferences<Inst, M, V[I]> }
      : unknown
    : ElementReferences<Inst, M, V>;
  type ElementReferences<Inst, M extends keyof Inst, V> = [V] extends [null]
    ? unknown
    : IsUnion<V> extends true
      ? unknown
      : IsRecord<V> extends true
        ? unknown
        : [V] extends [Marked<any, "changes">]
          ? unknown
          : InsertedClass<Inst, M, V> extends infer T extends Class
            ? [T] extends [never]
              ? unknown
              : InsertReferences<InstanceType<T>, V, InjectedKeys<InstanceType<T>, Inst[M]>>
            : unknown;
  type InsertReferences<TI, V, Injected extends PropertyKey> = RequiredReferences<
    TI,
    V & { readonly [K in Injected]: true }
  > &
    NoDoubleReference<TI, V> &
    NestedReferences<TI, V>;

  // ---- what the payload built (writes.md §3) ----

  /** Markers the record type reads from an include value a WRITE built: a
   * record slot (the member is that record type itself), and a plural
   * slot (the member is the array of what each element became). */
  declare const recordSlot: unique symbol;
  declare const elementsSlot: unique symbol;
  export type RecordSlot<R> = { readonly [recordSlot]: R };
  export type ElementsSlot<E> = { readonly [elementsSlot]: E };
  /** The record a write serves as member `M`: the record itself, and on a
   * polymorphic member `is(Target)` as well, as a loaded one has. What
   * `is` returns is the accepting form: the passed record may have
   * branches loaded that only the member itself is typed with. */
  type BuiltMember<Inst, M extends keyof Inst, R> = Inst[M] extends { readonly kind: "polymorphicBelongsTo" }
    ? R & PolyIs<Association.PolyTargetClass<Inst[M]>, {}, "atLeast">
    : R;
  export type RecordSlotOf<V> = V extends RecordSlot<infer R> ? R : never;
  /** The record member an include value yields: the slot's content for a
   * value a write built, else the plain member (`any`, an include tree
   * compared under its constraint, is the plain member too). */
  export type SlotMember<V, Member> = [V] extends [never]
    ? Member // an unloaded member (its key is not in the tree)
    : 0 extends 1 & V
    ? Member
    : NonNullable<V> extends RecordSlot<unknown>
      ? RecordSlotOf<NonNullable<V>>
      : NonNullable<V> extends ElementsSlot<unknown>
        ? readonly ElementsSlotOf<NonNullable<V>>[]
        : Member;
  export type ElementsSlotOf<V> = V extends ElementsSlot<infer E> ? E : never;

  /** A has-side child the write built carries its parent (writes.md
   * §3): the members routed through the injected columns (the named
   * inverse, belongsTo or polymorphic) are served from the parent's own row, as
   * a bare exact record of the owner class, never lazy. The write holds
   * that row on every path: the parent being created, the receiver being
   * updated, or the receiver a child already pointed at. Expressed as
   * record slots in the child's include tree (the mechanism every
   * write-built branch uses), never as an `Omit` over the record type:
   * an `Omit` over a record carrying the generic payload resolves with
   * the payload's constraint while a hook's return type is inferred,
   * which walks into the owner's hook types and is circular. */
  /** The parent as the child's payload would have spelled it: the served
   * parent (`Served`) in every member routed through the injected columns
   * (the named inverse, belongsTo or polymorphic). Intersected with the
   * payload, so a record the payload passed there is still marked served
   * and `Outcome` yields the bare parent, as the runtime does. */
  type InversePayload<Inst, Owner, A> = {
    readonly [K in RoutedMembers<Inst, InjectedKeys<Inst, A>>]: Served<Owner>;
  };
  /** The mark of a member the write serves from the parent (writes.md
   * section 15: a bare exact record of the owner class, whatever the
   * payload spelled there). */
  declare const served: unique symbol;
  type Served<Owner> = { readonly [served]: Owner };
  /** The include tree a has-side child the write built carries: what its
   * own payload built plus the parent as its inverse, folded as
   * `IncludesOf` over the payload WITH the inverse members as record
   * slots (so `Outcome` yields the record slot itself). The parent is
   * served there whatever the payload spelled (a record passed as the
   * inverse is marked served by the intersection and `Outcome` yields the
   * bare parent, as the runtime does). The tree stays the one mapped type
   * over `keyof` of the payload: any other shape (`IncludesOf<...> &
   * {...}`, a mapped type over a widened key set, a homomorphic rewrite of
   * the payload) is resolved through the payload's constraint while a
   * hook's return type is being inferred, which walks the nested error
   * fold into the owner's hook types and is circular (probed 2026-10-22,
   * the rewrite 2026-10-23). */
  export type BuiltIncludes<Inst, C, Owner, A> = IncludesOf<Inst, C & InversePayload<Inst, Owner, A>>;
  /** A has-side record after the write took it: a NEW record over the
   * child's row (re-parented through its update pipeline when its key
   * moved, unwritten when it already pointed at the receiver), with the
   * passed record's loaded tree, the injected columns re-typed as
   * declared (their narrowing is gone), the columns a relation target's
   * plain-value conditions fill typed as those values, and the parent
   * served as the inverse. */
  export type Reparented<R, Owner, A> = Omit<R, InjectedOf<R, A> | RoutedThrough<R, A> | FilledOf<R, A>> & {
    readonly [K in InjectedOf<R, A> & keyof RecordInst<R>]: RecordInst<R>[K];
  } & {
    // a relation target's plain-value conditions are written onto the
    // record too, and typed as written (has-one-relation-target.md)
    readonly [K in FilledOf<R, A>]: RecordInst<R>[K] & Association.NarrowsOf<A>[K & keyof Association.NarrowsOf<A>];
  } & {
    readonly [K in RoutedThrough<R, A> & keyof RecordInst<R>]: BuiltMember<
      RecordInst<R>,
      K,
      RecordType<Owner, {}, {}, "exact">
    >;
  };
  type InjectedOf<R, A> = InjectedKeys<RecordInst<R>, A>;
  /** The columns a relation target's narrowing pins, the injected ones
   * aside. */
  type FilledOf<R, A> = Exclude<keyof Association.NarrowsOf<A> & keyof RecordInst<R>, InjectedOf<R, A>>;
  type RoutedThrough<R, A> = RoutedMembers<RecordInst<R>, InjectedOf<R, A>>;

  /** The include tree a write's payload built: each association key of
   * `C` mapped to what its value became. */
  export type IncludesOf<Inst, C> = {
    [M in keyof C as M extends AssocKey<Inst> ? M : never]: M extends keyof Inst ? Outcome<Inst, M, C[M]> : never;
  };
  // Every fold below is NON-distributive and stops at a union value: a
  // concrete payload's slot is one object (or a tuple of them), while the
  // slot's CONSTRAINT is the union of every form, which is what TypeScript
  // substitutes when it compares two signatures. Recursing into that
  // union would walk the model graph forever (User.profile reaches
  // Profile.user reaches User.profile); the wide arm is what a signature
  // comparison sees instead.
  type Outcome<Inst, M extends keyof Inst, V> = [V] extends [null]
    ? {}
    : [V] extends [Served<infer Owner>]
      ? // the inverse of a has-side child: the parent served bare, a
        // record the payload passed there set aside
        RecordSlot<BuiltMember<Inst, M, RecordType<Owner, {}, {}, "exact">>>
      : IsUnion<V> extends true
      ? {}
      : IsRecord<V> extends true
        ? Inst[M] extends { readonly kind: "hasOne" }
          ? RecordSlot<Reparented<V, Inst, Inst[M]>>
          : RecordSlot<BuiltMember<Inst, M, V>>
        : [V] extends [Marked<any, "changes">]
          ? {}
          : [V] extends [readonly (infer E)[]]
            ? ElementsSlot<ElementOutcome<Inst, M, E>>
            : // an inline insert: the row exists, so the member is the new
              // record itself (loaded as far as ITS payload built, plus the
              // parent as its inverse on a has side), never the optional
              // handle a load would give
              RecordSlot<BuiltMember<Inst, M, Inserted<Inst, M, V>>>;
  type Inserted<Inst, M extends keyof Inst, V> = InsertedClass<Inst, M, V> extends infer T extends Class
    ? Inst[M] extends { readonly kind: "hasOne" | "hasMany" }
      ? RecordType<InstanceType<T>, BuiltIncludes<InstanceType<T>, V, Inst, Inst[M]>, {}, "exact">
      : RecordType<InstanceType<T>, IncludesOf<InstanceType<T>, V>, {}, "exact">
    : never;
  type InsertedClass<Inst, M extends keyof Inst, V> = [V] extends [Marked<infer T, "values">] ? T : TargetOf<Inst[M]>;
  type ElementOutcome<Inst, M extends keyof Inst, E> = IsRecord<E> extends true
    ? Reparented<E, Inst, Inst[M]>
    : Inserted<Inst, M, E>;

  /** The nested models' failures a payload can raise (writes.md §6):
   * inserts contribute the target's create errors (recursively), changes
   * and re-parented records the target's update errors, a belongsTo
   * record nothing. */
  export type NestedError<Inst, C> = {
    [M in keyof C]-?: M extends AssocKey<Inst> & keyof Inst ? SlotError<Inst, M, C[M]> : never;
  }[keyof C];
  type SlotError<Inst, M extends keyof Inst, V> = [V] extends [readonly unknown[]]
    ? IsTuple<V> extends true
      ? { [I in keyof V]: SlotError<Inst, M, V[I]> }[number]
      : WideSlotError<Inst, M>
    : [V] extends [null]
      ? never
      : IsUnion<V> extends true
        ? WideSlotError<Inst, M>
        : IsRecord<V> extends true
          ? Inst[M] extends { readonly kind: "hasOne" | "hasMany" }
            ? UpdateError<InstanceType<TargetOf<Inst[M]>>>
            : never
          : [V] extends [Marked<infer T, "changes">]
            ? UpdateError<InstanceType<T>>
            : [V] extends [Marked<infer T, "values">]
              ? CreateError<InstanceType<T>> | NestedError<InstanceType<T>, V>
              : CreateError<InstanceType<TargetOf<Inst[M]>>> | NestedError<InstanceType<TargetOf<Inst[M]>>, V>;
  /** Every failure any form of the slot can raise, one level deep. */
  type WideSlotError<Inst, M extends keyof Inst> = SlotTargets<Inst[M]> extends infer T extends Class
    ? T extends Class
      ? CreateError<InstanceType<T>> | UpdateError<InstanceType<T>>
      : never
    : never;
  type SlotTargets<V> = V extends { readonly kind: "polymorphicBelongsTo" } ? TargetsOf<V> : TargetOf<V>;
  type IsTuple<V> = V extends readonly unknown[] ? (number extends V["length"] ? false : true) : false;
  export type NestedRequirements<Inst, C> = {
    [M in keyof C]-?: M extends AssocKey<Inst> & keyof Inst ? SlotRequirements<Inst, M, C[M]> : never;
  }[keyof C];
  type SlotRequirements<Inst, M extends keyof Inst, V> = [V] extends [readonly unknown[]]
    ? IsTuple<V> extends true
      ? { [I in keyof V]: SlotRequirements<Inst, M, V[I]> }[number]
      : WideSlotRequirements<Inst, M>
    : [V] extends [null]
      ? never
      : IsUnion<V> extends true
        ? WideSlotRequirements<Inst, M>
        : IsRecord<V> extends true
          ? Inst[M] extends { readonly kind: "hasOne" | "hasMany" }
            ? UpdateRequirements<InstanceType<TargetOf<Inst[M]>>>
            : never
          : [V] extends [Marked<infer T, "changes">]
            ? UpdateRequirements<InstanceType<T>>
            : [V] extends [Marked<infer T, "values">]
              ? Exclude<CreateRequirements<InstanceType<T>>, Orm.Adapter> | NestedRequirements<InstanceType<T>, V>
              :
                  | Exclude<CreateRequirements<InstanceType<TargetOf<Inst[M]>>>, Orm.Adapter>
                  | NestedRequirements<InstanceType<TargetOf<Inst[M]>>, V>;
  type WideSlotRequirements<Inst, M extends keyof Inst> = SlotTargets<Inst[M]> extends infer T extends Class
    ? T extends Class
      ? Exclude<CreateRequirements<InstanceType<T>>, Orm.Adapter> | UpdateRequirements<InstanceType<T>>
      : never
    : never;

  /** `create` on a hasMany handle or an unloaded hasOne handle (writes.md
   * §2): the child's values with the routing columns injected, the
   * record back over the receiver's adapter. */
  /** One verb on a handle, written as a mapped type over the TARGET's
   * instance (every key remapped to the one name) rather than as a type
   * literal, so the object's recursion identity is the target model's and
   * not this declaration's. TypeScript counts same-identity entries along
   * a nested comparison and settles for "related" at three; a literal
   * shared by every handle level reaches three on any three-level include
   * chain (User, PaymentMethod, Charge) and a shallow record would then
   * pass for a deep demand. A record's own members are homomorphic over
   * their model and never collide across a chain of distinct models; this
   * follows them. */
  type Verb<T extends Class, Name extends string, Fn> = {
    -readonly [K in keyof InstanceType<T> as Name]-?: Fn;
  };
  export type HandleCreate<T extends Class, Owner, N = {}, A = never> = [Owner] extends [never]
    ? unknown // a through handle: no owner reaches it, no join row to write
    : Verb<
        T,
        "create",
        <const C extends ChildValues<T, N & Association.NarrowsOf<A>, A>>(
          values: C &
            ChildValues<T, N & Association.NarrowsOf<A>, A> &
            ValidTags<InstanceType<T>, C> &
            Only<C, keyof ChildValues<T, N & Association.NarrowsOf<A>, A>> &
            // the "neither" rule for the child's OTHER references (the
            // injected columns count as supplied), and "both" for the
            // child's own references as the payload spells them
            RequiredReferences<InstanceType<T>, C & { readonly [I in InjectedKeys<InstanceType<T>, A>]: true }> &
            NoDoubleReference<InstanceType<T>, C> &
            NestedReferences<InstanceType<T>, C>,
        ) => Orm.EffectPromise<
          RecordType<
            InstanceType<T>,
            BuiltIncludes<InstanceType<T>, C, Owner, A>,
            Narrowed<InstanceType<T>, C, N, PatchOf<InstanceType<T>, "create">>,
            "exact"
          >,
          CreateError<InstanceType<T>> | NestedError<InstanceType<T>, C>,
          Exclude<CreateRequirements<InstanceType<T>>, Orm.Adapter> | NestedRequirements<InstanceType<T>, C>
        >
      >;
  /** A has-side child's bulk insert row: `RowValues` with the injected
   * columns optional. */
  export type ChildRows<T extends Class, N = {}, A = never> = Omit<
    RowValues<InstanceType<T>, N>,
    InjectedKeys<InstanceType<T>, A>
  > &
    Partial<Pick<RowValues<InstanceType<T>, N>, InjectedKeys<InstanceType<T>, A> & keyof RowValues<InstanceType<T>, N>>>;
  /** The bulk verbs on a plural handle (writes.md §2: `updateAll`,
   * `deleteAll` and `insertAll` live on handles too): the handle's routing
   * and chain are the relation's conditions, over the receiver's adapter
   * (so `Orm.Adapter` is out of R). A through handle updates and deletes
   * through the join subquery and has no join row to insert. */
  export type HandleBulk<T extends Class, Owner, N = {}, A = never> = Verb<
    T,
    "updateAll",
    <const C extends Changes<InstanceType<T>>>(
      changes: C &
        Changes<InstanceType<T>> &
        ValidTags<InstanceType<T>, C> &
        BulkGenerators<InstanceType<T>, C> &
        OnlyColumns<InstanceType<T>, C>,
    ) => Orm.EffectPromise<number, BulkError<InstanceType<T>>, Exclude<UpsertRequirements<InstanceType<T>>, Orm.Adapter>>
  > &
    Verb<T, "deleteAll", () => Orm.EffectPromise<number, Orm.Failure, never>> &
    ([Owner] extends [never]
      ? unknown
      : Verb<
          T,
          "insertAll",
          <const C extends ChildRows<T, N & Association.NarrowsOf<A>, A>>(
            rows: readonly (C &
              ChildRows<T, N & Association.NarrowsOf<A>, A> &
              ValidTags<InstanceType<T>, C> &
              Only<C, keyof ChildRows<T, N & Association.NarrowsOf<A>, A>>)[],
            options?: InsertAllOptions,
          ) => Orm.EffectPromise<number, BulkError<InstanceType<T>>, Exclude<UpsertRequirements<InstanceType<T>>, Orm.Adapter>>
        >);

  /** The would-be row's columns as a `.generate` block sees them
   * (writes.md §5): every column, the ones `create` may leave out
   * possibly `undefined`. Over the instance's columns, so a key renames
   * with its column. */
  export type DraftColumns<Inst> = {
    readonly [K in keyof Inst as Refuse<Inst, K extends ColumnKey<Inst> ? K : never>]: RefuseValue<
      Inst,
      OptionalOnCreate<Inst[K]> extends true ? Inst[K] | undefined : Inst[K]
    >;
  };

  // Every index-mapped union below strips optionality (`-?`): the hook
  // methods are optional members of the instance type, and an optional
  // key would add `undefined` to the union. Each tests the key's NAME
  // before reading its value: a union reading every member's type reads
  // the association members too, which cycles over a parent read from
  // its child's chain body.
  /** The union of every generator's E on the model: what a write's E
   * gains from its generators (`Column.generate` and `.generate` blocks
   * alike, both carrying the phantom). */
  export type GeneratorFailure<Inst> = {
    [K in keyof Inst]-?: K extends ColumnKey<Inst> ? Column.GeneratorOf<Inst[K]>["e"] : never;
  }[keyof Inst];

  /** The union of every generator's R on the model, less the adapter
   * service: a query-backed generator's relation reads as needing
   * `Orm.Adapter`, which the write provides from its own adapter. */
  export type GeneratorRequirements<Inst> = Exclude<
    { [K in keyof Inst]-?: K extends ColumnKey<Inst> ? Column.GeneratorOf<Inst[K]>["r"] : never }[keyof Inst],
    Orm.Adapter
  >;
}

export default Payload;
