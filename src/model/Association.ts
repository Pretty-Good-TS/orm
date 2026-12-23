import { Effect } from "effect";
import type Class from "./Class.js";
import type * as Brand from "effect/Brand";
import type Orm from "../Orm.js";
import type Column from "./Column.js";
import type Query from "../query/Query.js";
import type { relTypes } from "./Relation.js";
import { recordRelation, recordingOf, relState, type RecordedCall } from "./RelationState.js";
import { isSelf } from "./Self.js";

// Associations are declared as class member initializers. Classes are the one
// construct whose member NAMES exist at bind time while member types resolve
// lazily and independently — that is what lets inline inverse selectors
// reference sibling models (any topology, including mutual) without the
// TS7022 circular-inference errors that killed every const-based encoding.
// See docs/implemented/inverse-associations.md for the design record and invariants.
namespace Association {
  export type Kind =
    | "hasMany"
    | "hasOne"
    | "belongsTo"
    | "polymorphicBelongsTo"
    | "hasManyThrough"
    | "hasOneThrough";

  // Runtime marker distinguishing association descriptors from column values
  // during reflection/materialization; type-level it keeps a JSON column from
  // structurally colliding with a descriptor shape.
  export const brand = Symbol("orm.association");

  declare const inverseKey: unique symbol;
  export type InverseTag<K extends PropertyKey> = {
    readonly [inverseKey]: K;
  };

  // Inverse-selector projection of a class instance. The KEYS resolve at
  // bind time (homomorphic, no `as` remap — required both to avoid eagerly
  // resolving sibling member types and to keep the language service linking
  // `(d) => d.author` to the member declaration for rename). Each VALUE is
  // a conditional over that one member's type, evaluated only when the
  // selector accesses it, so picking a column/method/wrong-kind member
  // errors right at the definition. Inverses are declarable on the HAS side
  // only (amended 2026-10-22): the selector lands on a belongsTo or
  // polymorphic belongsTo on the child, which has no selector of its own
  // (its initializer is a bare target reference, or a picker reading
  // `this`), so resolution terminates in one hop and kind-correct code can
  // never re-enter an in-flight inference. A has side with no inverse is
  // refused at the definition and at reflection: nothing is guessed.
  export type InverseNames<O, K extends Kind> = {
    [P in keyof O]: O[P] extends { kind: K }
      ? InverseTag<P>
      : { invalidInverse: P; expectedKind: K };
  };
  /** The has side's inverse selector: the belongsTo or polymorphic
   * belongsTo on the target that points back at this model. */
  export type InverseSelector<T extends Class, Inv extends PropertyKey> = (
    child: InverseNames<InstanceType<T>, "belongsTo" | "polymorphicBelongsTo">,
  ) => InverseTag<Inv>;

  // A "door" of a through hop: a plain belongsTo member on the hop's model,
  // tagged with the class it targets so the path checker can verify the
  // chain. Selector projection with the same bind-time key resolution as
  // InverseNames; each picked member is a belongsTo (whose own type resolves
  // in one hop), so resolution terminates without re-entering an in-flight
  // inference.
  declare const doorTarget: unique symbol;
  export type Door<C extends Class> = { readonly [doorTarget]: C };
  export type DoorNames<J> = {
    [P in keyof J]: J[P] extends {
      kind: "belongsTo";
      target: () => infer C extends Class;
    }
      ? Door<C>
      : { invalidDoor: P; expectedPlainBelongsTo: true };
  };

  /**
   * One hop of a through path — `Association.via(Membership, (m) => [m.user,
   * m.organization])`: the hop's model (a real model class over the join
   * table) and its two doors, IN WALKING ORDER — first the belongsTo facing
   * the previous node (the owner, for the first hop), then the belongsTo
   * facing the next node (the target, for the last hop). Foreign keys derive
   * from the picked members (their own `foreignKey` overrides apply), so the
   * declaration holds no raw column strings and every token renames.
   */
  declare const viaTypes: unique symbol;
  export type Via<
    J extends Class = Class,
    In extends Class = Class,
    Out extends Class = Class,
  > = {
    readonly model: () => J;
    /** Entry-door member name on the hop's model. */
    readonly in: string;
    /** Exit-door member name on the hop's model. */
    readonly out: string;
    readonly [viaTypes]?: { in: In; out: Out };
  };

  export const via = <J extends Class, In extends Class, Out extends Class>(
    model: J,
    doors: (join: DoorNames<InstanceType<J>>) => readonly [Door<In>, Door<Out>],
  ): Via<J, In, Out> => {
    const [enter, exit] = doors(keyEcho) as unknown as readonly [string, string];
    return { model: normalizeTarget(model) as () => J, in: enter, out: exit };
  };

  // The path checker: consecutive hops must agree on the class BOTH their
  // facing doors target (the shared node the semi-join compares through —
  // its table is never itself queried), and the last hop's exit door must
  // target the association's target. Positions a mis-ordered array right at
  // the declaration; what no machinery can catch is swapping the two doors
  // of a SELF-JOIN hop (both target the same class — only the walking order
  // carries the intent).
  type InOf<V> = V extends Via<Class, infer In, Class> ? In : never;
  type OutOf<V> = V extends Via<Class, Class, infer Out> ? Out : never;
  type SameClass<A, B> = [A] extends [B]
    ? [B] extends [A]
      ? true
      : false
    : false;
  type ValidChain<Vias extends readonly unknown[], T extends Class> =
    Vias extends readonly [infer V, infer Next, ...infer Rest]
      ? SameClass<OutOf<V>, InOf<Next>> extends true
        ? ValidChain<readonly [Next, ...Rest], T>
        : {
            "this hop's exit door and the next hop's entry door target different classes": {
              exit: OutOf<V>;
              nextEntry: InOf<Next>;
            };
          }
      : Vias extends readonly [infer Last]
        ? OutOf<Last> extends T
          ? unknown
          : {
              "the last hop's exit door must target the association's target": {
                exit: OutOf<Last>;
                target: T;
              };
            }
        : { "through needs at least one Association.via(...) hop": Vias };
  export type ValidPath<P, T extends Class> = ValidChain<
    P extends readonly unknown[] ? P : readonly [P],
    T
  >;

  // The foreign-key picker (renamable-references.md "foreignKey is a
  // picker"), on the belongsTo only: the key has one home. The holder is
  // the class being defined, which no parameter can be typed as from
  // inside its own field initializer; `this` can, so the picker reads
  // `() => this.userId`, and reflection runs it against an instance whose
  // column properties echo their names. The check is on the picked VALUE
  // type: it must carry a kind brand (a column) and the target's id tag
  // (`Column.foreignKey(() => Target)`), which is also what stamps it with
  // its name for the payload types (`Column.Named`).
  // A column picker over a model's instance keys (the upsert conflict and
  // update pickers, `Payload.Picks`): a keys-echo projection with the same
  // bind-time key resolution as InverseNames, each value a conditional
  // over that one member so a non-column pick errors at the declaration.
  declare const columnKey: unique symbol;
  export type ColumnTag<K extends PropertyKey> = { readonly [columnKey]: K };
  export type ColumnNames<O> = {
    [P in keyof O]: O[P] extends { readonly [brand]: true }
      ? { notAColumn: P }
      : O[P] extends (...args: never[]) => unknown
        ? { notAColumn: P }
        : ColumnTag<P>;
  };
  type ModelName<T> = T extends { readonly modelName: infer N extends string } ? N : never;
  export type OwnForeignKey<FK, T> = [Column.KindOf<NonNullable<FK>>] extends [never]
    ? { "foreignKey must read one of this model's columns, () => this.someId": FK }
    : [Column.TagOf<NonNullable<FK>>] extends [never]
      ? {
          "the picked column must carry the target's identity tag, Column.foreignKey(() => Target), so the payload types can name it": FK;
        }
      : [Extract<Column.TagOf<NonNullable<FK>>, `${ModelName<T>}.id`>] extends [never]
        ? {
            "the picked column carries another model's identity tag": {
              tag: Column.TagOf<NonNullable<FK>>;
              target: ModelName<T>;
            };
          }
        : unknown;

  /** `Inv` is the member on the target the has side named as its
   * inverse (the belongsTo or polymorphic belongsTo that points back);
   * the has side routes by that member's key, and the write types read
   * which of the child's columns the parent injects off it (writes.md
   * §3). The runtime holds the name as a string. */
  export type HasMany<T extends Class, Inv extends PropertyKey = PropertyKey, Narrow = {}> = {
    readonly [brand]: true;
    readonly kind: "hasMany";
    readonly target: () => T;
    readonly inverse: Inv;
    /** Whether the target was given as a relation (run time only;
     * ordered-has-many.md): its conditions say which rows belong to the
     * member, its order is the order of the member's array. */
    readonly relation: boolean;
    /** A relation target's narrowing (type level only): what its
     * plain-value conditions pin, which a write through the member fills. */
    readonly narrows?: Narrow;
  };
  export type HasOne<
    T extends Class,
    Inv extends PropertyKey = PropertyKey,
    Required extends boolean = boolean,
    First extends boolean = boolean,
    Narrow = {},
  > = {
    readonly [brand]: true;
    readonly kind: "hasOne";
    readonly target: () => T;
    readonly inverse: Inv;
    /** Declared presence (writes.md §7): `Association.hasOne.required`
     * sets it; the database cannot express "a child must exist", so the
     * default is optional. */
    readonly required: Required;
    /** Whether the member is the FIRST row of an ordered relation
     * (`Association.hasOne(Branch.order((b) => b.id), ...)`,
     * has-one-relation-target.md): true when the target is a relation on
     * which `order` was called. Such a member takes no writes and has no
     * native anchor. False for a model class and for a relation with no
     * order, which is an ordinary hasOne (with the relation's conditions).
     * Known at the declaration, before a split import settles. */
    readonly first: First;
    /** Whether the target was given as a relation (run time only). */
    readonly relation: boolean;
    /** A relation target's narrowing (type level only): what its
     * plain-value conditions pin, which a write through the member fills
     * and so need not supply, as `Model.where({...}).create(...)` does. */
    readonly narrows?: Narrow;
  };
  /** A relation as a `hasOne` target: matched by the phantom every
   * relation carries, so `T` infers as the model class the relation was
   * built from and the inverse selector is typed as for a bare class.
   * `O` is whether `order` was called. `I` is the relation's include
   * tree, which must be empty: what loads beneath a member is the
   * caller's choice, made in the include tree. */
  export type RelationTarget<T extends Class, I, O extends boolean, N = {}> = {
    readonly [relTypes]?: { readonly cls: T; readonly i: I; readonly ordered: O; readonly n: N };
  } & ([keyof I] extends [never]
    ? unknown
    : {
        "a hasOne target takes scope calls, where and order; includes and annotate belong in the include tree that loads the member": I;
      });
  /** What a relation target contributes once it is known: the relation's
   * state, as built. `Reflect_.relationTarget` checks it and derives the
   * member's conditions and order from it. */
  export type TargetRelation = {
    readonly model: unknown;
    readonly adapter: unknown;
    readonly conditions: readonly Query.Condition[];
    readonly order: readonly Query.OrderEntry[];
    readonly limit: number | undefined;
    readonly offset: number | undefined;
    readonly lock: Query.RowLock | undefined;
    readonly includes: object;
  };
  /** `Key` is the value type of the own foreign-key column when a picker
   * named it (stamped with the column's name by `define`, see
   * `Column.Named`), `never` for the default `<member>Id`; the record and
   * payload types read presence and the key's name off it (writes.md §7,
   * §3). Type-level only. A belongsTo takes no inverse: the has side
   * names it. */
  export type BelongsTo<T extends Class, Key = never> = {
    readonly [brand]: true;
    readonly kind: "belongsTo";
    readonly target: () => T;
    readonly foreignKey: ((refs: unknown) => unknown) | undefined;
    readonly key?: Key;
  };
  /** `Association.belongsTo.polymorphic([Post, Photo])`: the member's row
   * names its class and id, in a layout the COLUMNS declare
   * (Column.PolymorphicRef): the `subjectType`/`subjectId` pair or the
   * single `subjectRef` by convention, or the columns the pickers name.
   * Targets are enumerated classes (the type needs the union; the babel
   * transform splits each), never an open set. No inverse option: the has
   * side names this member as its `inverse`, so nothing ever needs to
   * resolve backwards. */
  export type PolymorphicBelongsTo<Ts extends readonly Class[], Key = never, TypeKey = never> = {
    readonly [brand]: true;
    readonly kind: "polymorphicBelongsTo";
    readonly targets: { readonly [K in keyof Ts]: () => Ts[K] };
    /** The columns-layout pickers (`{ type, id }`), when declared. */
    readonly columns: { readonly type: () => unknown; readonly id: () => unknown } | undefined;
    /** The single-column picker (`{ ref }`), when declared. */
    readonly ref: (() => unknown) | undefined;
    /** The picked reference column's value type (the id column of the
     * columns layout, the ref column otherwise), `never` by convention;
     * presence reads off it (writes.md §7) and the payload types read its
     * stamped name (`Column.NameOf`). Type-level only. */
    readonly key?: Key;
    /** The picked type column's value type (`{ type }` of the columns
     * layout), `never` otherwise; the payload types read its stamped name.
     * Type-level only. */
    readonly typeKey?: TypeKey;
  };

  /** The stored reference a polymorphic member's unloaded handle reads
   * off the row (`note.subject.ref`, polymorphic-tags design point 4):
   * one `{ type, id }` arm per declared target, so `ref.type === "User"`
   * narrows the arm, each arm's id that target's id. Every layout agrees:
   * under the pair layout the id is decoded through the owner's id
   * column, whose value type equals every target's id type (the
   * value-type rule of `Column.foreignKey`, 2026-10-24), under a
   * single-column layout it is restored through the matched target's id
   * kind. Read with no statement; `undefined` when the reference is null. */
  export type Reference<T extends Class> = T extends {
    readonly modelName: infer N extends string;
  }
    ? { readonly type: N; readonly id: InstanceType<T>["id" & keyof InstanceType<T>] }
    : never;

  /** `Association.hasMany(Organization, { through: Association.via(Membership, (m) =>
   * [m.user, m.organization]) })` — a collection reached through a PATH of
   * join-table hops (one `Association.via` per hop; an array chains them for
   * multi-hop, consecutive hops meeting at a shared class). Every hop model
   * is a REAL model class — there is no model-less
   * `has_and_belongs_to_many` form (the IR names a model on every node so
   * remote adapters can decode; a three-line join model is the price). The
   * path is always explicit: both doors are spelled, so nothing is inferred
   * from the join model's shape and a second belongsTo to the same class
   * can never silently reroute the association. Through collections are
   * DISTINCT by target id: loads go `id IN (nested hop subqueries)`, which
   * returns each target once, and preloads agree — duplicate join rows
   * never duplicate targets. */
  export type HasManyThrough<T extends Class> = {
    readonly [brand]: true;
    readonly kind: "hasManyThrough";
    readonly target: () => T;
    /** The hop list, owner side first (a single via normalizes to one hop). */
    readonly path: readonly Via[];
  };
  /** The singular form: the first target reached through the path
   * (`hasOne :through`). Which one is unspecified when several join rows
   * match — the same no-order caveat as a plain hasOne. */
  export type HasOneThrough<T extends Class, Required extends boolean = boolean> = {
    readonly [brand]: true;
    readonly kind: "hasOneThrough";
    readonly target: () => T;
    readonly path: readonly Via[];
    readonly required: Required;
  };

  /** Whether a singular member must find a row (writes.md §7): a
   * belongsTo from its key column's nullability (the picked column, else
   * the default `<member>Id` looked up on the instance), a polymorphic
   * member from its reference columns' (the picked id or ref column, else
   * the convention pair's id or the convention ref), a hasOne from its
   * declaration. Every plural member is never required. Non-distributing. */
  export type IsRequired<Member, Inst, K extends PropertyKey> = [Member] extends [
    { readonly kind: "belongsTo"; readonly key?: infer Key },
  ]
    ? [PickedKey<Key>] extends [never]
      ? ConventionRequired<Inst, `${K & string}Id`>
      : null extends PickedKey<Key>
        ? false
        : true
    : [Member] extends [{ readonly kind: "polymorphicBelongsTo"; readonly key?: infer Key }]
      ? [PickedKey<Key>] extends [never]
        ? `${K & string}Id` extends keyof Inst
          ? ConventionRequired<Inst, `${K & string}Id`>
          : ConventionRequired<Inst, `${K & string}Ref`>
        : null extends PickedKey<Key>
          ? false
          : true
      : [Member] extends [{ readonly kind: "hasOne" | "hasOneThrough"; readonly required: infer R }]
        ? [R] extends [true]
          ? true
          : false
        : false;
  // The phantom is an optional property, so inferring it adds `undefined`;
  // a column's value type never carries `undefined` (null is nullability).
  type PickedKey<Key> = Exclude<Key, undefined>;
  type ConventionRequired<Inst, P extends string> = P extends keyof Inst
    ? null extends Inst[P]
      ? false
      : true
    : true;

  /** The narrowing a member's relation target carries; `{}` otherwise. */
  export type NarrowsOf<A> = A extends { readonly narrows?: infer N } ? ([unknown] extends [N] ? {} : NonNullable<N>) : {};

  export type Any =
    | HasMany<Class>
    | HasOne<Class>
    | BelongsTo<Class>
    | PolymorphicBelongsTo<Class[]>
    | HasManyThrough<Class>
    | HasOneThrough<Class>;

  /** The associations that have exactly one target thunk. */
  export type Targeted = Exclude<Any, { kind: "polymorphicBelongsTo" }>;

  /** The associations that route through a path of join-model hops. */
  export type Through = HasManyThrough<Class> | HasOneThrough<Class>;

  // Runtime: the selector is executed against a proxy that echoes the
  // accessed key, so the inverse's name is available as a value as well.
  // An untyped call with no selector leaves it undefined; reflection
  // refuses that by name (a has side never guesses its inverse).
  const keyEcho: any = new Proxy({}, { get: (_target, key) => key });
  const resolveInverse = (options?: { inverse?: (other: any) => any }) =>
    (typeof options?.inverse === "function" ? options.inverse(keyEcho) : undefined) as never;

  // The TYPED surface takes the class itself — field initializers only run
  // at (lazy) instantiation, so direct references are safe in every mutual /
  // forward-declaration topology. Descriptors normalize to a thunk because
  // the RUNTIME also accepts one deferred form: the babel transform's
  // emission, `() => import("./X.js").then((m) => m.default)`. Thunks are
  // never hand-written. Classes are distinguished from the emitted arrows by
  // `prototype` — every class has one, arrow functions never do. The
  // normalized thunk carries its class under a symbol so `peekTarget` can
  // answer without calling a thunk (calling a babel thunk starts the
  // import, a side effect reflection-time checks must not have).
  const staticTarget = Symbol("orm.association.staticTarget");
  const targetRecipe = Symbol("orm.association.targetRecipe");
  const stateOfRelation = (value: any): TargetRelation | undefined =>
    value !== null && (typeof value === "object" || typeof value === "function")
      ? (value[relState] as TargetRelation | undefined)
      : undefined;
  /** The babel transform's emission for a relation target:
   * `{ target: () => import("./X.js").then((m) => m.default), relation: (X) => X.order(...) }`,
   * the model's import and the chain as a function of the model. */
  const isSplitRelation = (
    value: any,
  ): value is { readonly target: () => unknown; readonly relation: (model: unknown) => unknown } =>
    value !== null &&
    typeof value === "object" &&
    stateOfRelation(value) === undefined &&
    recordingOf(value) === undefined &&
    typeof value.target === "function" &&
    typeof value.relation === "function";
  /** Any of the forms a relation target arrives in. */
  const isRelation = (value: any): boolean =>
    stateOfRelation(value) !== undefined || recordingOf(value) !== undefined || isSplitRelation(value);
  const normalizeTarget = (value: any): (() => Class) => {
    if (isRelation(value))
      throw new Error(
        "A relation as an association target is the form of Association.hasOne and Association.hasMany " +
          "(Association.hasMany(Target.order(...), { inverse })); belongsTo and " +
          "Association.via take the model class.",
      );
    return typeof value === "function" && value.prototype !== undefined
      ? Object.assign(() => value, { [staticTarget]: value })
      : value;
  };
  const builtRelation = (built: unknown): TargetRelation => {
    const state = stateOfRelation(built);
    if (state === undefined)
      throw new Error("A relation given as an association target did not build a relation.");
    return state;
  };
  const callsOrder = (calls: readonly RecordedCall[]): boolean => calls.some(([name]) => name === "order");
  /** `hasOne`'s target: a class or the split thunk as `normalizeTarget`
   * takes them, or a relation (has-one-relation-target.md). The thunk
   * always hands back the model CLASS, so everything that resolves a
   * target is unchanged, and it carries a RECIPE that builds the
   * relation: the recorded chain replayed (a relation written in the
   * step), the chain function applied to the imported model (the
   * transform's wrapper), or the relation itself (one built elsewhere and
   * passed in). The recipe runs at each use of the member, never at the
   * declaration, so a scope body in the target is evaluated as often as
   * the same scope called on a relation. Whether the relation is ordered
   * is read off the chain's method names, with nothing built or imported:
   * scope bodies are conditions only, so an order is an `order` call. */
  const normalizeRelationTarget = (
    value: any,
  ): { readonly target: () => Class; readonly relation: boolean; readonly first: boolean } => {
    const recording = recordingOf(value);
    if (recording !== undefined) {
      const model = recording.model as Class;
      return {
        target: Object.assign(() => model, {
          [staticTarget]: model,
          [targetRecipe]: () => builtRelation(recording.build()),
        }),
        relation: true,
        first: callsOrder(recording.calls),
      };
    }
    const relation = stateOfRelation(value);
    if (relation !== undefined) {
      const model = relation.model as Class;
      return {
        target: Object.assign(() => model, { [staticTarget]: model, [targetRecipe]: () => relation }),
        relation: true,
        first: relation.order.length > 0,
      };
    }
    if (isSplitRelation(value)) {
      let pending: Promise<Class> | undefined;
      const thunk: (() => Class) & { [targetRecipe]?: () => TargetRelation } = () =>
        (pending ??= Promise.resolve(value.target()).then((model) => {
          thunk[targetRecipe] = () => builtRelation(value.relation(model));
          return model as Class;
        })) as unknown as Class;
      // the chain run against a recorder that only notes method names
      const noted = recordingOf(value.relation(recordRelation(undefined, () => undefined, [])));
      return { target: thunk, relation: true, first: noted !== undefined && callsOrder(noted.calls) };
    }
    return { target: normalizeTarget(value), relation: false, first: false };
  };
  /** A relation-target member's relation state, BUILT NOW from its recipe,
   * once the target is known (at once for a relation written in place,
   * after the import for a split one); undefined for a member whose
   * target is a model class, and while a split import is pending. */
  export const relationOf = (association: Any): TargetRelation | undefined =>
    (association.kind === "hasOne" || association.kind === "hasMany") && association.relation
      ? (association.target as { [targetRecipe]?: () => TargetRelation })[targetRecipe]?.()
      : undefined;

  // Normalizes a declared through path to a hop list; the value shape is
  // checked here so an untyped caller passing the retired forms (a bare join
  // class, `source:`/`foreignKey:` options) gets told the current one.
  const throughPath = (through: unknown): Via[] => {
    const hops = (Array.isArray(through) ? through : [through]).map(
      (hop: any) => {
        if (
          typeof hop?.model === "function" &&
          typeof hop?.in === "string" &&
          typeof hop?.out === "string"
        )
          return hop as Via;
        throw new Error(
          "through takes Association.via(JoinModel, (j) => [j.entryDoor, " +
            "j.exitDoor]) — one hop, or an array of hops for a multi-hop path.",
        );
      },
    );
    if (hops.length === 0)
      throw new Error("through needs at least one Association.via(...) hop.");
    return hops;
  };

  const through = (
    kind: "hasManyThrough" | "hasOneThrough",
    target: any,
    options: { through: unknown },
  ) => ({
    [brand]: true,
    kind,
    target: normalizeTarget(target),
    path: throughPath(options.through),
  });

  export function hasMany<T extends Class, const P extends Via | readonly Via[]>(
    target: T,
    options: { readonly through: P & ValidPath<P, T> },
  ): HasManyThrough<T>;
  export function hasMany<T extends Class, Inv extends PropertyKey>(
    target: T,
    options: {
      /** The member on the target that points back here, a belongsTo
       * (`{ inverse: (c) => c.user }`) or a polymorphic belongsTo
       * (`{ inverse: (n) => n.subject }`, which also filters by the
       * owner's model name). Required: the has side routes by that
       * member's key and never guesses it. */
      readonly inverse: InverseSelector<T, Inv>;
    },
  ): HasMany<T, Inv>;
  /** The target as a relation (ordered-has-many.md). Its scope calls and
   * `where` say which of the parent's rows belong to the member; its
   * `order` is the order of the member's array, wherever the array comes
   * from (an include, a lazy load, a write's result), with `id` ascending
   * as the final tie-break. A write through the member fills the
   * relation's plain-value conditions into the new rows. */
  export function hasMany<T extends Class, Inv extends PropertyKey, I, O extends boolean, N>(
    target: RelationTarget<T, I, O, N>,
    options: { readonly inverse: InverseSelector<T, Inv> },
  ): HasMany<T, Inv, N>;
  export function hasMany(
    target: any,
    options?: { inverse?: (child: any) => any; through?: unknown },
  ): any {
    if (options?.through !== undefined) {
      if (isRelation(target))
        throw new Error(
          "Association.hasMany: a relation target cannot be combined with through; " +
            "a through member takes the model class.",
        );
      return through("hasManyThrough", target, options as { through: unknown });
    }
    const normalized = normalizeRelationTarget(target);
    return {
      [brand]: true,
      kind: "hasMany",
      target: normalized.target,
      inverse: resolveInverse(options),
      relation: normalized.relation,
    };
  }

  export function hasOne<T extends Class, const P extends Via | readonly Via[]>(
    target: T,
    options: { readonly through: P & ValidPath<P, T> },
  ): HasOneThrough<T, false>;
  export function hasOne<T extends Class, Inv extends PropertyKey>(
    target: T,
    options: { readonly inverse: InverseSelector<T, Inv> },
  ): HasOne<T, Inv, false, false>;
  /** The target as a relation (has-one-relation-target.md). Its scope
   * calls and `where` say which of the parent's rows belong to the
   * member. With an `order` the member is the FIRST of those rows, `id`
   * ascending the final tie-break; it loads, filters and orders like any
   * hasOne and takes no writes. With no `order` it is an ordinary hasOne
   * over those rows. */
  export function hasOne<T extends Class, Inv extends PropertyKey, I, O extends boolean, N>(
    target: RelationTarget<T, I, O, N>,
    options: { readonly inverse: InverseSelector<T, Inv> },
  ): HasOne<T, Inv, false, O, N>;
  export function hasOne(
    target: any,
    options?: { inverse?: (child: any) => any; through?: unknown },
  ): any {
    if (options?.through !== undefined) {
      if (isRelation(target))
        throw new Error(
          "Association.hasOne: a relation target cannot be combined with through; " +
            "a through member takes the model class.",
        );
      return { ...through("hasOneThrough", target, options as { through: unknown }), required: false };
    }
    const normalized = normalizeRelationTarget(target);
    return {
      [brand]: true,
      kind: "hasOne",
      target: normalized.target,
      inverse: resolveInverse(options),
      required: false,
      first: normalized.first,
      relation: normalized.relation,
    };
  }

  export namespace hasOne {
    /** `Association.hasOne.required(Profile)`: the member must find a row;
     * the loaded handle and the lazy value are the record itself, never
     * `undefined`, `Model.Values` requires the member on create, and a
     * load that finds no child fails as decode drift
     * (`DecodeFailed.MissingRequiredAssociation`). Same options as
     * `hasOne`. */
    export function required<T extends Class, const P extends Via | readonly Via[]>(
      target: T,
      options: { readonly through: P & ValidPath<P, T> },
    ): HasOneThrough<T, true>;
    export function required<T extends Class, Inv extends PropertyKey>(
      target: T,
      options: { readonly inverse: InverseSelector<T, Inv> },
    ): HasOne<T, Inv, true, false>;
    export function required<T extends Class, Inv extends PropertyKey, I, O extends boolean, N>(
      target: RelationTarget<T, I, O, N>,
      options: { readonly inverse: InverseSelector<T, Inv> },
    ): HasOne<T, Inv, true, O, N>;
    export function required(target: any, options?: unknown): any {
      return { ...(hasOne as any)(target, options), required: true };
    }
  }

  export function belongsTo<T extends Class, FK = never>(
    target: T,
    options?: {
      /** The own column holding the key: `{ foreignKey: () => this.userId }`.
       * Default `<member>Id`, which must be a declared column. */
      readonly foreignKey?: () => FK & OwnForeignKey<FK, T>;
    },
  ): BelongsTo<T, FK>;
  export function belongsTo(target: Class, options?: { foreignKey?: unknown }): any {
    if (Array.isArray(target))
      throw new Error(
        "Association.belongsTo takes one target class; a polymorphic member is " +
          "Association.belongsTo.polymorphic([A, B]).",
      );
    return {
      [brand]: true,
      kind: "belongsTo",
      target: normalizeTarget(target),
      foreignKey: options?.foreignKey as ((refs: unknown) => unknown) | undefined,
    };
  }

  // The polymorphic door's option checks, on the picked VALUE types (the
  // own model is `this`, as for foreignKey): the polymorphic columns must
  // be the presets (foreign-key-list decision 4): the type column a
  // `Column.PolymorphicRef.discriminator` whose names equal the targets',
  // the id column id-kinded and tagged with every target (the list form of
  // `Column.foreignKey`), the ref column one carrying the preset brand.
  // The same is checked at reflection and at resolution for the runtime.
  type TargetNames<Ts extends readonly Class[]> = ModelName<Ts[number]>;
  type NamesMismatch<T, Ts extends readonly Class[]> = {
    "the discriminator's targets must equal the member's targets": {
      column: Column.Untagged<NonNullable<T>>;
      targets: TargetNames<Ts>;
    };
  };
  export type DiscriminatorFor<T, Ts extends readonly Class[]> = Column.IsDiscriminator<T> extends true
    ? [Column.Untagged<NonNullable<T>>] extends [TargetNames<Ts>]
      ? [TargetNames<Ts>] extends [Column.Untagged<NonNullable<T>>]
        ? unknown
        : NamesMismatch<T, Ts>
      : NamesMismatch<T, Ts>
    : {
        "the type column must be a Column.PolymorphicRef.discriminator (or the columns spread's type column)": T;
      };
  /** The id column must carry every target's identity tag: the list form,
   * `Column.foreignKey(() => [A, B])` over the member's targets (or the
   * columns spread's id column). */
  export type IdTagsFor<I, Ts extends readonly Class[]> = [
    Exclude<`${TargetNames<Ts>}.id`, Column.TagOf<NonNullable<I>>>,
  ] extends [never]
    ? unknown
    : {
        "the id column must carry every target's identity tag, Column.foreignKey(() => [A, B]) (or the columns spread's id column)": {
          column: Column.TagOf<NonNullable<I>>;
          targets: `${TargetNames<Ts>}.id`;
        };
      };
  /** The kinds an id column can be: the integer kinds and text (a uuid).
   * A float, boolean, json, or temporal column is not an identity. */
  export type IdKind = "int16" | "int32" | "int64" | "text";
  export type IdColumn<I> = [Column.KindOf<NonNullable<I>>] extends [IdKind]
    ? [Column.KindOf<NonNullable<I>>] extends [never]
      ? { "id must read an id-kinded column (an integer or text column)": I }
      : unknown
    : { "id must read an id-kinded column (an integer or text column)": I };
  export type PolymorphicRefColumn<R> = [NonNullable<R>] extends [
    Brand.Brand<"orm/polymorphicRef">,
  ]
    ? unknown
    : { "ref must read a Column.PolymorphicRef column": R };

  export namespace belongsTo {
    export function polymorphic<const Ts extends readonly Class[]>(
      targets: Ts,
    ): PolymorphicBelongsTo<[...Ts]>;
    export function polymorphic<const Ts extends readonly Class[], T, I>(
      targets: Ts,
      options: {
        /** The discriminator column: `{ type: () => this.subjectType }`. */
        readonly type: () => T & DiscriminatorFor<T, Ts>;
        /** The id column: `{ id: () => this.subjectId }`. */
        readonly id: () => I & IdColumn<I> & IdTagsFor<I, Ts>;
      },
    ): PolymorphicBelongsTo<[...Ts], I, T>;
    export function polymorphic<const Ts extends readonly Class[], R>(
      targets: Ts,
      options: {
        /** The single reference column: `{ ref: () => this.subjectRef }`. */
        readonly ref: () => R & PolymorphicRefColumn<R>;
      },
    ): PolymorphicBelongsTo<[...Ts], R>;
    export function polymorphic(
      targets: readonly Class[],
      options?: { type?: () => unknown; id?: () => unknown; ref?: () => unknown },
    ): any {
      if (!Array.isArray(targets))
        throw new Error("Association.belongsTo.polymorphic takes an array of target classes.");
      if ((options?.type !== undefined) !== (options?.id !== undefined))
        throw new Error(
          "Association.belongsTo.polymorphic: the columns layout takes both type and id pickers " +
            "({ type: () => this.subjectType, id: () => this.subjectId }); the single-column " +
            "layouts take { ref }.",
        );
      return {
        [brand]: true,
        kind: "polymorphicBelongsTo",
        targets: targets.map(normalizeTarget),
        columns:
          options?.type !== undefined || options?.id !== undefined
            ? { type: options.type!, id: options.id! }
            : undefined,
        ref: options?.ref,
      };
    }
  }

  export const is = (value: unknown): value is Any =>
    typeof value === "object" && value !== null && brand in value;

  export type Target<V> = V extends {
    readonly [brand]: true;
    readonly target: () => infer T extends Class;
  }
    ? InstanceType<T>
    : never;

  /** Union of a polymorphic belongsTo member's target CLASSES: what the
   * member's `is(Target)` takes. */
  export type PolyTargetClass<V> = V extends {
    readonly [brand]: true;
    readonly targets: readonly (() => infer T extends Class)[];
  }
    ? T
    : never;

  /** Union of a polymorphic belongsTo member's target instances. */
  export type PolyTarget<V> = V extends {
    readonly [brand]: true;
    readonly targets: readonly (() => infer T extends Class)[];
  }
    ? InstanceType<T>
    : never;

  // Descriptors always hold a thunk (normalizeTarget). Authored code passes
  // the class; the babel code-splitting transform rewrites that to
  // `() => import("./X.js").then((m) => m.default)` at build time, so a
  // thunk resolves to `T | Promise<T>` — the transform's emission is the
  // ONLY deferred form (thunks are never hand-written). Memoized per
  // descriptor so a dynamic import happens once.
  const resolveThunk = (thunk: () => Class): Promise<Class> =>
    Promise.resolve(thunk() as unknown as Class);

  const resolved = new WeakMap<Any, Promise<Class>>();
  const settled = new WeakMap<Any, Class>();
  export const resolveTarget = (association: Targeted): Promise<Class> => {
    let promise = resolved.get(association);
    if (!promise) {
      promise = resolveThunk(association.target).then((cls) => {
        // The one deferred form of a relation target is the transform's
        // `{ target, relation }` wrapper, which hands back the model; a thunk that
        // resolves to a relation is not a form the runtime takes.
        if (stateOfRelation(cls) !== undefined)
          throw new Error(
            "An association target resolved to a relation. A relation target is written in place " +
              "(Association.hasOne(Target.order(...), { inverse })); the code-splitting transform " +
              "emits its deferred form.",
          );
        settled.set(association, cls);
        return cls;
      });
      resolved.set(association, promise);
    }
    return promise;
  };

  /**
   * The target class only if knowing it costs nothing: a static (declared
   * by class reference) thunk, or a dynamic import that has already
   * settled. Never triggers resolution: `syncTarget`'s side-effect-free
   * sibling, for reflection-time checks that must leave code-split imports
   * un-started.
   */
  export const peekTarget = (association: Targeted): Class | undefined =>
    settled.get(association) ??
    (association.target as { [staticTarget]?: Class })[staticTarget];

  /**
   * The target class if it is already available synchronously — either the
   * thunk is static, or its dynamic import has settled. Kicks off resolution
   * when it isn't, so a later call can succeed.
   */
  export const syncTarget = (association: Targeted): Class | undefined => {
    const known = settled.get(association);
    if (known) return known;
    const value = association.target() as unknown;
    if (typeof value === "function") {
      settled.set(association, value as Class);
      return value as Class;
    }
    void resolveTarget(association);
    return undefined;
  };

  // The hop-model thunks of a through path, memoized like targets.
  const resolvedHops = new WeakMap<Through, Promise<readonly Class[]>>();
  const settledHops = new WeakMap<Through, readonly Class[]>();
  export const resolveHops = (
    association: Through,
  ): Promise<readonly Class[]> => {
    let promise = resolvedHops.get(association);
    if (!promise) {
      promise = Promise.all(
        association.path.map((hop) => resolveThunk(hop.model)),
      ).then((classes) => {
        settledHops.set(association, classes);
        return classes;
      });
      resolvedHops.set(association, promise);
    }
    return promise;
  };

  /** The hop models if ALL are synchronously available — `syncTarget`'s
   * twin, over the whole path. */
  export const syncHops = (
    association: Through,
  ): readonly Class[] | undefined => {
    const known = settledHops.get(association);
    if (known) return known;
    const values = association.path.map((hop) => hop.model() as unknown);
    if (values.every((value) => typeof value === "function")) {
      const classes = values as Class[];
      settledHops.set(association, classes);
      return classes;
    }
    void resolveHops(association);
    return undefined;
  };

  const polyResolved = new WeakMap<
    PolymorphicBelongsTo<Class[]>,
    Promise<readonly Class[]>
  >();
  /** A column's declared targets, resolved once per thunk: the thunk is
   * called once (the babel emission returns fresh `import()` promises on
   * every call, so a second call could never be matched to the first),
   * its imports settle into the entry, and both readers below share it.
   * A failed import drops the entry so the next read retries. */
  type DeclaredEntry = {
    readonly values: readonly unknown[];
    classes?: readonly Class[];
    readonly promise: Promise<readonly Class[]>;
  };
  const declaredTargets = new WeakMap<() => readonly unknown[], DeclaredEntry>();
  const declaredEntry = (declared: () => readonly unknown[], owner: Class): DeclaredEntry => {
    let entry = declaredTargets.get(declared);
    if (entry === undefined) {
      const values = declared();
      const settled: DeclaredEntry = {
        values,
        promise: Promise.all(
          values.map((value) =>
            isSelf(value) ? Promise.resolve(owner) : Promise.resolve(value as Class | Promise<Class>),
          ),
        ).then((classes) => {
          settled.classes = classes;
          return classes;
        }),
      };
      settled.promise.catch(() => declaredTargets.delete(declared));
      entry = settled;
      declaredTargets.set(declared, entry);
    }
    return entry;
  };
  /** A discriminator's declared targets (`Column.PolymorphicRef.columns`'s
   * thunk) resolved against the owner: `Model.self` is the owner class, a
   * class is itself, a dynamic import (the babel emission) settles. */
  export const resolveDeclaredTargets = (
    declared: () => readonly unknown[],
    owner: Class,
  ): Promise<readonly Class[]> => declaredEntry(declared, owner).promise;
  /** `resolveDeclaredTargets` without waiting: the classes when the thunk
   * has settled, or when every element is a class or `Model.self`;
   * undefined while an import is pending (the first read starts it, as
   * the first read of a column's tags does, and a later read finds it
   * settled). */
  export const peekDeclaredTargets = (
    declared: () => readonly unknown[],
    owner: Class,
  ): readonly Class[] | undefined => {
    const entry = declaredEntry(declared, owner);
    if (entry.classes !== undefined) return entry.classes;
    return entry.values.every((value) => isSelf(value) || typeof value === "function")
      ? entry.values.map((value) => (isSelf(value) ? owner : (value as Class)))
      : undefined;
  };

  /** The member's target classes when every one is known without
   * starting an import (a class reference, or a split import that has
   * settled); undefined when any is still pending. */
  export const peekPolymorphicTargets = (
    association: PolymorphicBelongsTo<Class[]>,
  ): readonly Class[] | undefined => {
    const known = polySettled.get(association);
    if (known !== undefined) return known;
    const classes: Class[] = [];
    for (const target of association.targets) {
      const cls = (target as { [staticTarget]?: Class })[staticTarget];
      if (cls === undefined) return undefined;
      classes.push(cls);
    }
    return classes;
  };
  const polySettled = new WeakMap<PolymorphicBelongsTo<Class[]>, readonly Class[]>();

  export const resolvePolymorphicTargets = (
    association: PolymorphicBelongsTo<Class[]>,
  ): Promise<readonly Class[]> => {
    let promise = polyResolved.get(association);
    if (!promise) {
      promise = Promise.all(association.targets.map(resolveThunk)).then((classes) => {
        polySettled.set(association, classes);
        return classes;
      });
      polyResolved.set(association, promise);
    }
    return promise;
  };
  /** Lifts a maybe-loaded association or aggregate value for `yield*`
   * (effect.md §3): a loaded value succeeds, a lazy handle runs. For the
   * accepting record form (`Preload.Resolved`), whose unserved members
   * are the union; an exact query result's members yield directly.
   * Returns a plain Effect, never an EffectPromise; promise code just
   * awaits. */
  export const load = <T, E = never, R = never>(
    value: T | Orm.EffectPromise<T, E, R>,
  ): Effect.Effect<T, E, R> =>
    Effect.isEffect(value) ? (value as Orm.EffectPromise<T, E, R>) : Effect.succeed(value as T);
}

export default Association;
