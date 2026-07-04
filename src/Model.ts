import { Schema } from "effect";
import Class from "./utils/Class.mjs";

// Models are class declarations whose heritage clause carries the fluent
// definition chain (columns, scopes) and whose members carry associations.
// Classes are the one construct whose member NAMES exist at bind time while
// member types resolve lazily and independently — that is what lets inline
// inverse selectors reference sibling models (any topology, including mutual)
// without the TS7022 circular-inference errors that killed every const-based
// encoding. Rename propagation additionally requires every mapped type in
// this plumbing to stay homomorphic and `include`-style arguments to keep the
// concrete contextual intersection. See docs/inverse-associations.md for the
// full design record and the invariants that must be preserved.
namespace Model {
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
  export type InverseNames<O, Kind extends AssocKind> = {
    [P in keyof O]: O[P] extends { kind: Kind }
      ? InverseTag<P>
      : { invalidInverse: P; expectedKind: Kind };
  };

  export type HasMany<T extends Class, Inv extends PropertyKey = never> = {
    readonly kind: "hasMany";
    readonly target: () => T;
    readonly inverse: Inv;
  };
  export type HasOne<T extends Class, Inv extends PropertyKey = never> = {
    readonly kind: "hasOne";
    readonly target: () => T;
    readonly inverse: Inv;
  };
  export type BelongsTo<T extends Class, Inv extends PropertyKey = never> = {
    readonly kind: "belongsTo";
    readonly target: () => T;
    readonly inverse: Inv;
  };

  // Runtime: the selector is executed against a proxy that echoes the
  // accessed key, so the inverse's name is available as a value as well.
  const keyEcho: any = new Proxy({}, { get: (_target, key) => key });
  const resolveInverse = (options?: { inverse: (other: any) => any }) =>
    (options ? options.inverse(keyEcho) : undefined) as never;

  export const hasMany = <T extends Class>(target: () => T): HasMany<T> => ({
    kind: "hasMany",
    target,
    inverse: undefined as never,
  });

  export const hasOne = <T extends Class>(target: () => T): HasOne<T> => ({
    kind: "hasOne",
    target,
    inverse: undefined as never,
  });

  export const belongsTo = <T extends Class, Inv extends PropertyKey = never>(
    target: () => T,
    options?: {
      inverse: (
        other: InverseNames<InstanceType<T>, "hasMany" | "hasOne">
      ) => InverseTag<Inv>;
    }
  ): BelongsTo<T, Inv> => ({
    kind: "belongsTo",
    target,
    inverse: resolveInverse(options),
  });

  type AssocKind = "hasMany" | "hasOne" | "belongsTo";
  type AssocTarget<V> = V extends {
    kind: AssocKind;
    target: () => infer T extends Class;
  }
    ? InstanceType<T>
    : never;

  export type InverseOf<Inst, K extends keyof Inst> = Inst[K] extends {
    kind: AssocKind;
    inverse: infer Inv extends PropertyKey;
  }
    ? Inv
    : never;

  // The record shape a query resolves to: columns and methods pass through,
  // association members become (promises of) related records.
  export type RecordType<Inst> = {
    [K in keyof Inst]: Inst[K] extends {
      kind: "hasMany";
      target: () => infer T extends Class;
    }
      ? Promise<RecordType<InstanceType<T>>[]>
      : Inst[K] extends {
          kind: "hasOne" | "belongsTo";
          target: () => infer T extends Class;
        }
      ? Promise<RecordType<InstanceType<T>>>
      : Inst[K];
  } & {
    // `I & Includes<Inst>` (not bare `I`) is what carries the concrete
    // contextual type into the object literal so association keys rename.
    include<I extends Includes<Inst> = {}>(
      includes: I & Includes<Inst>
    ): RecordType<Inst>;
  };

  // Filtering-only `as` remap: association keys survive unchanged, everything
  // else is dropped. Filtering remaps keep rename/navigation on TS >= 5;
  // key-RENAMING remaps would sever it.
  export type Includes<Inst> = {
    [K in keyof Inst as [AssocTarget<Inst[K]>] extends [never]
      ? never
      : K]?: Includes<AssocTarget<Inst[K]>>;
  };

  type ColumnProps<Columns> = {
    [K in keyof Columns]: Schema.Schema.Type<Columns[K]>;
  };

  type AnyScopes = Record<string, (relation: any) => any>;

  export type Query<Rel> = (relation: Rel) => Rel | ((...args: any[]) => Rel);

  // A scope defined as `(q) => q` takes no arguments; one defined as
  // `(q) => (n: number) => ...` surfaces as a scope method taking (n: number).
  type ScopeParams<Def> = Def extends (relation: any) => infer R
    ? R extends (...args: infer Args) => any
      ? Args
      : []
    : never;

  type Relation<Inst, Scopes extends AnyScopes> = {
    [K in keyof Scopes]: (
      ...args: ScopeParams<Scopes[K]>
    ) => Relation<Inst, Scopes>;
  } & {
    where(
      predicate: (record: RecordType<Inst>) => boolean
    ): Relation<Inst, Scopes>;
    find(id: number): Promise<RecordType<Inst> | undefined>;
    find(...ids: number[]): Promise<RecordType<Inst>[]>;
    findBy<Fields extends Record<string, any>>(
      fields: Fields
    ): Promise<RecordType<Inst> | undefined>;
    first(): Promise<RecordType<Inst> | undefined>;
    first(count: number): Promise<RecordType<Inst>[]>;
    last(): Promise<RecordType<Inst> | undefined>;
    last(count: number): Promise<RecordType<Inst>[]>;
    all(): Promise<RecordType<Inst>[]>;
    count(): Promise<number>;
    exists(): Promise<boolean>;
    updateAll(fields: Record<string, any>): Promise<number>;
    deleteAll(): Promise<number>;
  };

  // Statics see the DERIVED class (associations, methods) only through a
  // polymorphic `this` parameter, so query entry points are methods; that is
  // also why scopes are calls (`User.scope1()`) rather than properties.
  type ModelStatics<Table extends string, Scopes extends AnyScopes> = {
    readonly table: Table;
    relation<This extends Class>(
      this: This
    ): Relation<InstanceType<This>, Scopes>;
    where<This extends Class>(
      this: This,
      predicate: (record: RecordType<InstanceType<This>>) => boolean
    ): Relation<InstanceType<This>, Scopes>;
    find<This extends Class>(
      this: This,
      id: number
    ): Promise<RecordType<InstanceType<This>> | undefined>;
    find<This extends Class>(
      this: This,
      ...ids: number[]
    ): Promise<RecordType<InstanceType<This>>[]>;
    findBy<This extends Class, Fields extends Record<string, any>>(
      this: This,
      fields: Fields
    ): Promise<RecordType<InstanceType<This>> | undefined>;
    first<This extends Class>(
      this: This
    ): Promise<RecordType<InstanceType<This>> | undefined>;
    first<This extends Class>(
      this: This,
      count: number
    ): Promise<RecordType<InstanceType<This>>[]>;
    last<This extends Class>(
      this: This
    ): Promise<RecordType<InstanceType<This>> | undefined>;
    last<This extends Class>(
      this: This,
      count: number
    ): Promise<RecordType<InstanceType<This>>[]>;
    all<This extends Class>(
      this: This
    ): Promise<RecordType<InstanceType<This>>[]>;
    count(): Promise<number>;
    exists(): Promise<boolean>;
    updateAll(fields: Record<string, any>): Promise<number>;
    deleteAll(): Promise<number>;
  } & {
    [K in keyof Scopes]: <This extends Class>(
      this: This,
      ...args: ScopeParams<Scopes[K]>
    ) => Relation<InstanceType<This>, Scopes>;
  };

  type ModelClass<
    Table extends string,
    Columns extends Record<string, any>,
    Scopes extends AnyScopes
  > = (new () => ColumnProps<Columns>) & ModelStatics<Table, Scopes>;

  type Define<
    Table extends string,
    Columns extends Record<string, any>,
    Scopes extends AnyScopes
  > = {
    scope<
      S extends Record<string, Query<Relation<ColumnProps<Columns>, Scopes>>>
    >(
      scopes: S
    ): Define<Table, Columns, Scopes & S>;
    base(): ModelClass<Table, Columns, Scopes>;
  };

  const relationStub = (scopes: AnyScopes): any => {
    const relation: any = {
      where: () => relation,
      find: () => Promise.resolve(undefined),
      findBy: () => Promise.resolve(undefined),
      first: () => Promise.resolve(undefined),
      last: () => Promise.resolve(undefined),
      all: () => Promise.resolve([]),
      count: () => Promise.resolve(0),
      exists: () => Promise.resolve(false),
      updateAll: () => Promise.resolve(0),
      deleteAll: () => Promise.resolve(0),
    };
    for (const key of Object.keys(scopes)) relation[key] = () => relation;
    return relation;
  };

  const defineChain = (table: string, scopes: AnyScopes): any => ({
    scope: (next: AnyScopes) => defineChain(table, { ...scopes, ...next }),
    base: () => {
      class Base {}
      Object.assign(Base, {
        table,
        relation: () => relationStub(scopes),
        ...relationStub(scopes),
      });
      return Base;
    },
  });

  export const define = <
    Name extends string,
    Table extends string,
    Columns extends Record<string, any>
  >(
    name: Name,
    table: Table,
    columns: Columns
  ) => defineChain(table, {}) as Define<Table, Columns, {}>;

  export const Number = Schema.Number;
  export const String = Schema.String;
}

export default Model;
