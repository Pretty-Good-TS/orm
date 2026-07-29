import type Class from "./Class.js";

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
  // `(u) => u.customerProfiles` to the member declaration for rename). Each
  // VALUE is a conditional over that one member's type, evaluated only when
  // the selector accesses it, so picking a column/method/wrong-kind member
  // errors right at the definition. Inverses are declarable on the belongsTo
  // side ONLY: the selector then lands on a has-side member whose initializer
  // is a bare thunk, so resolution terminates in one hop and kind-correct
  // code can never re-enter an in-flight inference (mutual has-side inverses
  // were the one topology that produced TS7022 here).
  export type InverseNames<O, K extends Kind> = {
    [P in keyof O]: O[P] extends { kind: K }
      ? InverseTag<P>
      : { invalidInverse: P; expectedKind: K };
  };

  // Selector projection picking a POLYMORPHIC belongsTo member on the target
  // — the has-side `as` option (`{ as: (n) => n.subject }`). Same bind-time
  // key resolution as InverseNames; the selector lands on a member whose
  // initializer is a bare targets array (polymorphic belongsTo takes no
  // selector options), so resolution terminates in one hop.
  export type PolymorphicNames<O> = {
    [P in keyof O]: O[P] extends { kind: "polymorphicBelongsTo" }
      ? InverseTag<P>
      : { notAPolymorphicBelongsTo: P };
  };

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

  export type Options = {
    /**
     * Foreign-key column override (database column name). Defaults:
     * belongsTo — snake_cased `<memberName>Id` on the own table;
     * hasMany/hasOne — the inverse belongsTo's foreign key when declared,
     * otherwise the snake_cased owner model name + `_id` on the target table;
     * with `as` — the polymorphic member's id column on the target table.
     */
    readonly foreignKey?: string;
  };

  /** Storage layout for the (type, id) reference — see Query.PolymorphicRef.
   * Omitting `layout` inherits the global default
   * (`Orm.configure({ polymorphic: { layout } })`, built-in "columns");
   * column overrides require naming the layout they belong to. */
  export type PolymorphicOptions =
    | { readonly layout?: undefined }
    | {
        readonly layout: "columns";
        /** Type-discriminator column; default `<member>_type`. Values are
         * always target model names. */
        readonly typeColumn?: string;
        /** Id column; default `<member>_id`. */
        readonly foreignKey?: string;
      }
    | {
        readonly layout: "delimited";
        /** The single ref column; default `<member>_ref`. */
        readonly column?: string;
        /** Separator between type and id (split on its FIRST occurrence);
         * default ":" (globally configurable). */
        readonly delimiter?: string;
      }
    | {
        readonly layout: "json";
        /** The single ref column (`{"type": ..., "id": ...}`); default
         * `<member>_ref`. */
        readonly column?: string;
      };

  export type HasMany<T extends Class, Inv extends PropertyKey = never> = {
    readonly [brand]: true;
    readonly kind: "hasMany";
    readonly target: () => T;
    readonly inverse: Inv;
    readonly foreignKey: string | undefined;
    readonly as: string | undefined;
  };
  export type HasOne<T extends Class, Inv extends PropertyKey = never> = {
    readonly [brand]: true;
    readonly kind: "hasOne";
    readonly target: () => T;
    readonly inverse: Inv;
    readonly foreignKey: string | undefined;
    readonly as: string | undefined;
  };
  export type BelongsTo<T extends Class, Inv extends PropertyKey = never> = {
    readonly [brand]: true;
    readonly kind: "belongsTo";
    readonly target: () => T;
    readonly inverse: Inv;
    readonly foreignKey: string | undefined;
  };
  /** `Association.belongsTo([() => Post, () => Photo])` — the member's row names
   * its class and id, in one of three storage layouts (PolymorphicOptions).
   * Targets are enumerated thunks (the type needs the union; the babel
   * transform splits each), never an open set. No inverse option: the has
   * side points here with `as`, so nothing ever needs to resolve backwards. */
  export type PolymorphicBelongsTo<Ts extends readonly Class[]> = {
    readonly [brand]: true;
    readonly kind: "polymorphicBelongsTo";
    readonly targets: { readonly [K in keyof Ts]: () => Ts[K] };
    readonly layout: "columns" | "delimited" | "json" | undefined;
    readonly foreignKey: string | undefined;
    readonly typeColumn: string | undefined;
    readonly column: string | undefined;
    readonly delimiter: string | undefined;
  };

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
  export type HasOneThrough<T extends Class> = {
    readonly [brand]: true;
    readonly kind: "hasOneThrough";
    readonly target: () => T;
    readonly path: readonly Via[];
  };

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
  const keyEcho: any = new Proxy({}, { get: (_target, key) => key });
  const resolveInverse = (options?: { inverse?: (other: any) => any }) =>
    (options?.inverse ? options.inverse(keyEcho) : undefined) as never;
  const resolveAs = (options?: { as?: (member: any) => any }): string | undefined =>
    options?.as ? (options.as(keyEcho) as string) : undefined;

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
  const normalizeTarget = (value: any): (() => Class) =>
    typeof value === "function" && value.prototype !== undefined
      ? Object.assign(() => value, { [staticTarget]: value })
      : value;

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
  export function hasMany<T extends Class>(
    target: T,
    options?: Options & {
      /** This collection rides through a polymorphic belongsTo on the target:
       * `{ as: (n) => n.subject }` filters by `subject_type` = the owner's
       * model name and joins on `subject_id`. */
      as?: (member: PolymorphicNames<InstanceType<T>>) => InverseTag<PropertyKey>;
    },
  ): HasMany<T>;
  export function hasMany(
    target: Class,
    options?: Options & { as?: (member: any) => any; through?: unknown },
  ): any {
    if (options?.through !== undefined)
      return through("hasManyThrough", target, options as { through: unknown });
    return {
      [brand]: true,
      kind: "hasMany",
      target: normalizeTarget(target),
      inverse: undefined as never,
      foreignKey: options?.foreignKey,
      as: resolveAs(options),
    };
  }

  export function hasOne<T extends Class, const P extends Via | readonly Via[]>(
    target: T,
    options: { readonly through: P & ValidPath<P, T> },
  ): HasOneThrough<T>;
  export function hasOne<T extends Class>(
    target: T,
    options?: Options & {
      as?: (member: PolymorphicNames<InstanceType<T>>) => InverseTag<PropertyKey>;
    },
  ): HasOne<T>;
  export function hasOne(
    target: Class,
    options?: Options & { as?: (member: any) => any; through?: unknown },
  ): any {
    if (options?.through !== undefined)
      return through("hasOneThrough", target, options as { through: unknown });
    return {
      [brand]: true,
      kind: "hasOne",
      target: normalizeTarget(target),
      inverse: undefined as never,
      foreignKey: options?.foreignKey,
      as: resolveAs(options),
    };
  }

  export function belongsTo<T extends Class, Inv extends PropertyKey = never>(
    target: T,
    options?: Options & {
      inverse?: (
        other: InverseNames<InstanceType<T>, "hasMany" | "hasOne">,
      ) => InverseTag<Inv>;
    },
  ): BelongsTo<T, Inv>;
  export function belongsTo<const Ts extends readonly Class[]>(
    targets: Ts,
    options?: PolymorphicOptions,
  ): PolymorphicBelongsTo<[...Ts]>;
  export function belongsTo(
    target: Class | readonly Class[],
    options?: Options & { inverse?: (other: any) => any } & {
      layout?: "columns" | "delimited" | "json";
      typeColumn?: string;
      column?: string;
      delimiter?: string;
    },
  ): any {
    if (Array.isArray(target))
      return {
        [brand]: true,
        kind: "polymorphicBelongsTo",
        targets: target.map(normalizeTarget),
        layout: options?.layout,
        foreignKey: options?.foreignKey,
        typeColumn: options?.typeColumn,
        column: options?.column,
        delimiter: options?.delimiter,
      };
    return {
      [brand]: true,
      kind: "belongsTo",
      target: normalizeTarget(target),
      inverse: resolveInverse(options),
      foreignKey: options?.foreignKey,
    };
  }

  export const is = (value: unknown): value is Any =>
    typeof value === "object" && value !== null && brand in value;

  export type Target<V> = V extends {
    readonly [brand]: true;
    readonly target: () => infer T extends Class;
  }
    ? InstanceType<T>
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
  export const resolvePolymorphicTargets = (
    association: PolymorphicBelongsTo<Class[]>,
  ): Promise<readonly Class[]> => {
    let promise = polyResolved.get(association);
    if (!promise) {
      promise = Promise.all(association.targets.map(resolveThunk));
      polyResolved.set(association, promise);
    }
    return promise;
  };
}

export default Association;
