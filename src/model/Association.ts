import type Class from "./Class.js";

// Associations are declared as class member initializers. Classes are the one
// construct whose member NAMES exist at bind time while member types resolve
// lazily and independently — that is what lets inline inverse selectors
// reference sibling models (any topology, including mutual) without the
// TS7022 circular-inference errors that killed every const-based encoding.
// See docs/inverse-associations.md for the design record and invariants.
namespace Association {
  export type Kind = "hasMany" | "hasOne" | "belongsTo";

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

  export type Options = {
    /**
     * Foreign-key column override (database column name). Defaults:
     * belongsTo — snake_cased `<memberName>Id` on the own table;
     * hasMany/hasOne — the inverse belongsTo's foreign key when declared,
     * otherwise the snake_cased owner model name + `_id` on the target table.
     */
    readonly foreignKey?: string;
  };

  export type HasMany<T extends Class, Inv extends PropertyKey = never> = {
    readonly [brand]: true;
    readonly kind: "hasMany";
    readonly target: () => T;
    readonly inverse: Inv;
    readonly foreignKey: string | undefined;
  };
  export type HasOne<T extends Class, Inv extends PropertyKey = never> = {
    readonly [brand]: true;
    readonly kind: "hasOne";
    readonly target: () => T;
    readonly inverse: Inv;
    readonly foreignKey: string | undefined;
  };
  export type BelongsTo<T extends Class, Inv extends PropertyKey = never> = {
    readonly [brand]: true;
    readonly kind: "belongsTo";
    readonly target: () => T;
    readonly inverse: Inv;
    readonly foreignKey: string | undefined;
  };

  export type Any = HasMany<Class> | HasOne<Class> | BelongsTo<Class>;

  // Runtime: the selector is executed against a proxy that echoes the
  // accessed key, so the inverse's name is available as a value as well.
  const keyEcho: any = new Proxy({}, { get: (_target, key) => key });
  const resolveInverse = (options?: { inverse?: (other: any) => any }) =>
    (options?.inverse ? options.inverse(keyEcho) : undefined) as never;

  export const hasMany = <T extends Class>(
    target: () => T,
    options?: Options,
  ): HasMany<T> => ({
    [brand]: true,
    kind: "hasMany",
    target,
    inverse: undefined as never,
    foreignKey: options?.foreignKey,
  });

  export const hasOne = <T extends Class>(
    target: () => T,
    options?: Options,
  ): HasOne<T> => ({
    [brand]: true,
    kind: "hasOne",
    target,
    inverse: undefined as never,
    foreignKey: options?.foreignKey,
  });

  export const belongsTo = <T extends Class, Inv extends PropertyKey = never>(
    target: () => T,
    options?: Options & {
      inverse?: (
        other: InverseNames<InstanceType<T>, "hasMany" | "hasOne">,
      ) => InverseTag<Inv>;
    },
  ): BelongsTo<T, Inv> => ({
    [brand]: true,
    kind: "belongsTo",
    target,
    inverse: resolveInverse(options),
    foreignKey: options?.foreignKey,
  });

  export const is = (value: unknown): value is Any =>
    typeof value === "object" && value !== null && brand in value;

  export type Target<V> = V extends {
    readonly [brand]: true;
    readonly target: () => infer T extends Class;
  }
    ? InstanceType<T>
    : never;

  // The authored thunk type is always the synchronous `() => T`; the babel
  // code-splitting transform rewrites it to
  // `() => import("./X.js").then((m) => m.default)` at build time, so the
  // runtime must accept `T | Promise<T> | Promise<{ default: T }>`. Memoized
  // per descriptor so a dynamic import happens once.
  const resolved = new WeakMap<Any, Promise<Class>>();
  const settled = new WeakMap<Any, Class>();
  export const resolveTarget = (association: Any): Promise<Class> => {
    let promise = resolved.get(association);
    if (!promise) {
      promise = Promise.resolve(association.target() as unknown).then(
        (value: any) => {
          const cls = typeof value === "function" ? value : value.default;
          settled.set(association, cls);
          return cls;
        },
      );
      resolved.set(association, promise);
    }
    return promise;
  };

  /**
   * The target class if it is already available synchronously — either the
   * thunk is static, or its dynamic import has settled. Kicks off resolution
   * when it isn't, so a later call can succeed.
   */
  export const syncTarget = (association: Any): Class | undefined => {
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
}

export default Association;
