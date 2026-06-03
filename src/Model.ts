import Chainable from "./utils/Chainable.mjs";
import UFunction from "./utils/UFunction.mjs";
import UObject from "./utils/UObject.mjs";
import { Schema } from "effect";

namespace Model {
  export type Query<M extends Model.Any> = (
    model: M
  ) => UFunction.Maybe<any[], M>;

  namespace Define {
    export type Context<Table extends string> = {
      staticMethods: Record<string, UFunction.Any>;
      instanceProperties: Record<string, any>;
      methods: Record<string, UFunction.Any>;
      belongsTo: Record<string, () => any>;
      hasOne: Record<string, () => any>;
      hasMany: Record<string, () => any>;
    };
    export namespace Context {
      export type Empty = {
        staticMethods: {};
        instanceProperties: {};
        belongsTo: {};
        hasOne: {};
        hasMany: {};
        methods: {};
      };
    }
  }

  // If methods return this, we need to mark them to ensure the finalized return
  // value includes the full context.
  declare const isThis: unique symbol;
  type This<T> = T & { [isThis]: true };

  // The `inverse` callback receives the associated model's record. The associated
  // model is referenced via a thunk, so it may be defined later in the file. This
  // option only type-checks (without a circular-reference error) when the
  // associated model is already defined at this point — i.e. declare `inverse` on
  // the side whose target already exists (by convention, the `belongsTo` side).
  type OtherRecord<Assoc> = Assoc[keyof Assoc] extends () => infer M
    ? M extends Model.Any
      ? RecordType<M>
      : never
    : never;

  type Define<
    Table extends string,
    Columns extends Record<string, any>,
    Ctx extends Define.Context<Table> = Define.Context.Empty
  > = {
    scope: <
      ScopeDef extends Record<string, Query<This<Model<Table, Columns, Ctx>>>>
    >(
      scopeDef: ScopeDef
    ) => Define<
      Table,
      Columns,
      Ctx & {
        staticMethods: {
          [Scope in keyof ScopeDef]: ReturnType<ScopeDef[Scope]>;
        };
      }
    >;
    belongsTo: <Assoc extends Record<string, () => any>>(
      assoc: Assoc,
      options?: { inverse: (other: OtherRecord<Assoc>) => any }
    ) => Define<
      Table,
      Columns,
      Ctx & {
        belongsTo: (Ctx extends { belongsTo: infer A } ? A : {}) & Assoc;
      }
    >;
    hasOne: <Assoc extends Record<string, () => any>>(
      assoc: Assoc
    ) => Define<
      Table,
      Columns,
      Ctx & {
        hasOne: (Ctx extends { hasOne: infer A } ? A : {}) & Assoc;
      }
    >;
    hasMany: <Assoc extends Record<string, () => any>>(
      assoc: Assoc
    ) => Define<
      Table,
      Columns,
      Ctx & {
        hasMany: (Ctx extends { hasMany: infer A } ? A : {}) & Assoc;
      }
    >;
    staticMethods: <StaticMethods extends Record<string, UFunction.Any> = {}>(
      staticMethods: StaticMethods &
        ThisType<This<Model<Table, Columns, Ctx> & StaticMethods>>
    ) => Define<Table, Columns, Ctx & { staticMethods: StaticMethods }>;
    methods: <Methods extends Record<string, UFunction.Any> = {}>(
      methods: Methods &
        ThisType<RecordType<Model<Table, Columns, Ctx>> & Methods>
    ) => Define<Table, Columns, Ctx & { methods: Methods }>;
    build: () => Model<Table, Columns, Ctx>;
  };

  declare const internal: unique symbol;

  namespace Model {
    // Structural bound rather than `Model<string, any, ...>`: the full Model type
    // references Define.Context (which references Model.Any), so a nominal
    // definition is self-referential. A concrete model also doesn't structurally
    // satisfy the fully-parameterized form. RecordType/OtherRecord only need the
    // `internal` payload, so we bound on that shape directly.
    export type Any = {
      [internal]: { columns: any; defineCtx: any; modelCtx: any };
    };
    export type Context<Table extends string> = {
      staticMethods: Record<string, UFunction.Any>;
    };
    export namespace Context {
      export type Empty = { staticMethods: {} };
    }
  }

  type Model<
    TableName extends string,
    Columns extends Record<string, any>,
    DefineCtx extends Define.Context<TableName> = Define.Context.Empty,
    ModelCtx extends Model.Context<TableName> = Model.Context.Empty
  > = {
    [internal]: {
      columns: Columns;
      defineCtx: DefineCtx;
      modelCtx: ModelCtx;
    };
    where: (
      predicate: (
        query: Model<TableName, Columns, DefineCtx, ModelCtx>
      ) => boolean
    ) => Model<TableName, Columns, DefineCtx, ModelCtx>;
  } & {
    [K in keyof DefineCtx["staticMethods"]]: ResolveModelThis<
      DefineCtx["staticMethods"][K],
      Model<TableName, Columns, DefineCtx, ModelCtx>
    >;
  } & (DefineCtx extends {
      [_ in "belongsTo" | "hasOne" | "hasMany"]: infer R;
    }
      ? { [K in keyof R]: R[K] extends () => infer M ? M : never }
      : {}) & {
      find(
        id: number
      ): Promise<
        RecordType<Model<TableName, Columns, DefineCtx, ModelCtx>> | undefined
      >;
      find(
        ...ids: number[]
      ): Promise<RecordType<Model<TableName, Columns, DefineCtx, ModelCtx>>[]>;
      findBy<Fields extends Record<string, any>>(
        fields: Fields
      ): Promise<
        RecordType<Model<TableName, Columns, DefineCtx, ModelCtx>> | undefined
      >;
      first(): Promise<
        RecordType<Model<TableName, Columns, DefineCtx, ModelCtx>> | undefined
      >;
      first(
        count: number
      ): Promise<RecordType<Model<TableName, Columns, DefineCtx, ModelCtx>>[]>;
      last(): Promise<
        RecordType<Model<TableName, Columns, DefineCtx, ModelCtx>> | undefined
      >;
      last(
        count: number
      ): Promise<RecordType<Model<TableName, Columns, DefineCtx, ModelCtx>>[]>;
      all(): Promise<
        RecordType<Model<TableName, Columns, DefineCtx, ModelCtx>>[]
      >;
      count(): Promise<number>;
      exists(): Promise<boolean>;
      updateAll(fields: Record<string, any>): Promise<number>;
      deleteAll(): Promise<number>;
    };

  type ResolveModelThis<T, _This> = T extends This<{}>
    ? _This
    : (T extends (...args: infer Args) => infer R
        ? (...args: Args) => ResolveModelThis<R, _This>
        : T) & {
        [K in keyof T]: ResolveModelThis<T[K], _This>;
      };

  export const define = <
    Name extends string,
    Table extends string,
    Columns extends Record<string, any>
  >(
    name: Name,
    table: Table,
    columns: Columns
  ) =>
    Chainable.create(
      Chainable.wrapFactory(
        ({
          staticMethods = {} as Record<string, Query<Model<Table, Columns>>>,
        }) => ({
          build: () =>
            Chainable.create(
              build,
              UObject.transform(staticMethods, ([key, value]) => [
                key,
                () => ({}),
              ])
            ),
        })
      ),
      {
        scope:
          (options) =>
          (scopeDef: Record<string, Query<Model<Table, Columns>>>) => ({
            ...options,
            staticMethods: { ...options.staticMethods, ...scopeDef },
          }),
      }
    ) as unknown as Define<Table, Columns>;

  export type RecordType<M extends Model.Any> = {
    [Column in keyof M[typeof internal]["columns"]]: Schema.Schema.Type<
      M[typeof internal]["columns"][Column]
    >;
  } & {
    [K in keyof M[typeof internal]["defineCtx"]["belongsTo"]]: Promise<
      RecordType<ReturnType<M[typeof internal]["defineCtx"]["belongsTo"][K]>>
    >;
  } & {
    [K in keyof M[typeof internal]["defineCtx"]["hasOne"]]: Promise<
      RecordType<ReturnType<M[typeof internal]["defineCtx"]["hasOne"][K]>>
    >;
  } & {
    [K in keyof M[typeof internal]["defineCtx"]["hasMany"]]: Promise<
      RecordType<ReturnType<M[typeof internal]["defineCtx"]["hasMany"][K]>>[]
    >;
  } & M[typeof internal]["defineCtx"]["methods"];

  const build = ({}) => ({
    find: (id: number) => ({}),
    findBy: (fields: Record<string, any>) => ({}),
    first: (count?: number) => ({}),
    last: (count?: number) => ({}),
    all: () => ({}),
    count: () => ({}),
    exists: () => ({}),
    updateAll: (fields: Record<string, any>) => ({}),
    deleteAll: () => ({}),
  });

  export const Number = Schema.Number;
  export const String = Schema.String;
}

export default Model;

const User = Model.define("User", "users", {
  id: Model.Number,
  email: Model.String,
  passwordDigest: Model.String,
})
  .scope({ scope1: (model) => model })
  .hasOne({ profile: () => CustomerProfile })
  .hasMany({ paymentMethods: () => PaymentMethod })
  .staticMethods({
    test() {
      return this;
    },
    test2(a: string) {
      return this.test();
    },
  })
  .methods({
    test3() {
      return this;
    },
  })
  .build();

const PaymentMethod = Model.define("PaymentMethod", "payment_methods", {})
  .belongsTo({ user: () => User }, { inverse: (other) => other.paymentMethods })
  .build();

const CustomerProfile = Model.define("CustomerProfile", "customer_profiles", {})
  .scope({ scope1: (model) => model })
  .belongsTo({ user: () => User }, { inverse: (other) => other.profile })
  .staticMethods({
    test() {
      return this;
    },
    test2(a: string) {
      return this.test();
    },
  })
  .build();

User.test()
  .scope1.scope1.test()
  .test2("a")
  .scope1.first()
  .then((user) => user?.paymentMethods);
User.test().test().scope1.test();
User.scope1.test().scope1.test();
