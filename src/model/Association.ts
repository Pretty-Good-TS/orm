import type Class from "./Class.js";

// Associations are declared as class member initializers. Classes are the one
// construct whose member NAMES exist at bind time while member types resolve
// lazily and independently — that is what lets inline inverse selectors
// reference sibling models (any topology, including mutual) without the
// TS7022 circular-inference errors that killed every const-based encoding.
// See docs/inverse-associations.md for the design record and invariants.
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

  // Selector projection picking the SOURCE member on a through association's
  // join model — the belongsTo that reaches the declared target. Same
  // bind-time key resolution as InverseNames; the selector lands on a
  // belongsTo member (whose own type resolves in one hop), so resolution
  // terminates without re-entering an in-flight inference. Kind AND target
  // are both checked: on a join model with several belongsTo members, picking
  // one that points elsewhere errors right at the definition.
  export type SourceNames<J, T extends Class> = {
    [P in keyof J]: J[P] extends { kind: "belongsTo"; target: () => T }
      ? InverseTag<P>
      : { invalidSource: P; expectedBelongsToTargeting: T };
  };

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
  /** `Model.belongsTo([() => Post, () => Photo])` — the member's row names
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

  /** `Model.hasMany(Organization, { through: Membership })` — a collection
   * reached in two hops: owner → join table → target (the many-to-many
   * shape, and AR's more general `has_many :through`). The join model is a
   * REAL model class over the join table — there is no model-less
   * `has_and_belongs_to_many` form (the IR names a model on every node so
   * remote adapters can decode; a three-line join model is the price).
   * Through collections are DISTINCT by target id: lazy loads go
   * `id IN (join fks)`, which returns each target once, and preloads must
   * agree — duplicate join rows never duplicate targets. */
  export type HasManyThrough<T extends Class, J extends Class> = {
    readonly [brand]: true;
    readonly kind: "hasManyThrough";
    readonly target: () => T;
    readonly through: () => J;
    readonly source: string | undefined;
    readonly foreignKey: string | undefined;
  };
  /** The singular form: the first target reached through the join table
   * (`hasOne :through`). Which one is unspecified when several join rows
   * match — the same no-order caveat as a plain hasOne. */
  export type HasOneThrough<T extends Class, J extends Class> = {
    readonly [brand]: true;
    readonly kind: "hasOneThrough";
    readonly target: () => T;
    readonly through: () => J;
    readonly source: string | undefined;
    readonly foreignKey: string | undefined;
  };

  export type ThroughOptions<T extends Class, J extends Class> = {
    /** The join model (a model class whose table holds the two foreign
     * keys). Its belongsTo declarations are what the hops resolve through. */
    readonly through: J;
    /** Which belongsTo on the join model reaches the target. Default: the
     * unique belongsTo targeting the target class; two candidates (a
     * self-referential join like friendships) make this option mandatory. */
    readonly source?: (
      member: SourceNames<InstanceType<J>, T>,
    ) => InverseTag<PropertyKey>;
    /** Foreign-key column on the JOIN table pointing at the OWNER. Default:
     * the unique belongsTo on the join model targeting the owner, else the
     * snake_cased owner model name + `_id`. */
    readonly foreignKey?: string;
  };

  export type Any =
    | HasMany<Class>
    | HasOne<Class>
    | BelongsTo<Class>
    | PolymorphicBelongsTo<Class[]>
    | HasManyThrough<Class, Class>
    | HasOneThrough<Class, Class>;

  /** The associations that have exactly one target thunk. */
  export type Targeted = Exclude<Any, { kind: "polymorphicBelongsTo" }>;

  /** The associations that route through a join model. */
  export type Through = HasManyThrough<Class, Class> | HasOneThrough<Class, Class>;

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
  // `prototype` — every class has one, arrow functions never do.
  const normalizeTarget = (value: any): (() => Class) =>
    typeof value === "function" && value.prototype !== undefined
      ? () => value
      : value;

  const resolveSource = (options?: {
    source?: (member: any) => any;
  }): string | undefined =>
    options?.source ? (options.source(keyEcho) as string) : undefined;

  const through = (
    kind: "hasManyThrough" | "hasOneThrough",
    target: any,
    options: { through: any; source?: (member: any) => any; foreignKey?: string },
  ) => ({
    [brand]: true,
    kind,
    target: normalizeTarget(target),
    through: normalizeTarget(options.through),
    source: resolveSource(options),
    foreignKey: options.foreignKey,
  });

  export function hasMany<T extends Class, J extends Class>(
    target: T,
    options: ThroughOptions<T, J>,
  ): HasManyThrough<T, J>;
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
    options?: Options & { as?: (member: any) => any; through?: Class },
  ): any {
    if (options?.through !== undefined)
      return through("hasManyThrough", target, options as any);
    return {
      [brand]: true,
      kind: "hasMany",
      target: normalizeTarget(target),
      inverse: undefined as never,
      foreignKey: options?.foreignKey,
      as: resolveAs(options),
    };
  }

  export function hasOne<T extends Class, J extends Class>(
    target: T,
    options: ThroughOptions<T, J>,
  ): HasOneThrough<T, J>;
  export function hasOne<T extends Class>(
    target: T,
    options?: Options & {
      as?: (member: PolymorphicNames<InstanceType<T>>) => InverseTag<PropertyKey>;
    },
  ): HasOne<T>;
  export function hasOne(
    target: Class,
    options?: Options & { as?: (member: any) => any; through?: Class },
  ): any {
    if (options?.through !== undefined)
      return through("hasOneThrough", target, options as any);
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

  // The join-model thunk of a through association, memoized like targets.
  const resolvedThrough = new WeakMap<Through, Promise<Class>>();
  const settledThrough = new WeakMap<Through, Class>();
  export const resolveThrough = (association: Through): Promise<Class> => {
    let promise = resolvedThrough.get(association);
    if (!promise) {
      promise = resolveThunk(association.through).then((cls) => {
        settledThrough.set(association, cls);
        return cls;
      });
      resolvedThrough.set(association, promise);
    }
    return promise;
  };

  /** The join model if synchronously available — `syncTarget`'s twin. */
  export const syncThrough = (association: Through): Class | undefined => {
    const known = settledThrough.get(association);
    if (known) return known;
    const value = association.through() as unknown;
    if (typeof value === "function") {
      settledThrough.set(association, value as Class);
      return value as Class;
    }
    void resolveThrough(association);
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
