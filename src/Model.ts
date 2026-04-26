import Chainable from "./utils/Chainable.mjs";
import UFunction from "./utils/UFunction.mjs";
import UObject from "./utils/UObject.mjs";

namespace Model {
  export type Query<M extends Model<string>> = (
    model: M
  ) => UFunction.Maybe<any[], M>;

  namespace Define {
    export type Context<Table extends string> = {
      staticMethods: Record<string, UFunction.Any>;
      instanceProperties: Record<string, any>;
    };
    export namespace Context {
      export type Empty = { staticMethods: {}; instanceProperties: {} };
    }
  }

  // If methods return this, we need to mark them to ensure the finalized return
  // value includes the full context.
  declare const isThis: unique symbol;
  type This<T> = T & { [isThis]: true };

  type Define<
    Table extends string,
    Ctx extends Define.Context<Table> = Define.Context.Empty
  > = {
    scope: <ScopeDef extends Record<string, Query<This<Model<Table, Ctx>>>>>(
      scopeDef: ScopeDef
    ) => Define<
      Table,
      Ctx & {
        staticMethods: {
          [Scope in keyof ScopeDef]: ReturnType<ScopeDef[Scope]>;
        };
      }
    >;
    belongsTo: <RelatedModel extends Model<string>>(
      relatedModel: RelatedModel
    ) => Define<Table, Ctx & { belongsTo: RelatedModel }>;
    hasOne: <RelatedModel extends Model<string>>(
      relatedModel: RelatedModel
    ) => Define<Table, Ctx & { hasOne: RelatedModel }>;
    staticMethods: <StaticMethods extends Record<string, UFunction.Any> = {}>(
      staticMethods: StaticMethods &
        ThisType<This<Model<Table, Ctx> & StaticMethods>>
    ) => Define<Table, Ctx & { staticMethods: StaticMethods }>;
    methods: <Methods extends Record<string, UFunction.Any>>(
      methods: Methods & ThisType<Model<Table, Ctx> & Methods>
    ) => Define<Table, Ctx & { methods: Methods }>;
    build: () => Model<Table, Ctx>;
  };

  namespace Model {
    export type Context<Table extends string> = {
      staticMethods: Record<string, UFunction.Any>;
    };
    export namespace Context {
      export type Empty = { staticMethods: {} };
    }
  }

  type Model<
    Table extends string,
    DefineCtx extends Define.Context<Table> = Define.Context.Empty,
    ModelCtx extends Model.Context<Table> = Model.Context.Empty
  > = {
    where: (
      predicate: (query: Model<Table, DefineCtx, ModelCtx>) => boolean
    ) => Model<Table, DefineCtx, ModelCtx>;
  } & ReturnType<typeof build> & {
      [K in keyof DefineCtx["staticMethods"]]: ResolveModelThis<
        DefineCtx["staticMethods"][K],
        Model<Table, DefineCtx, ModelCtx>
      >;
    };

  type ResolveModelThis<T, _This> = T extends This<{}>
    ? _This
    : (T extends (...args: infer Args) => infer R
        ? (...args: Args) => ResolveModelThis<R, _This>
        : T) & {
        [K in keyof T]: ResolveModelThis<T[K], _This>;
      };

  export const define = <Table extends string>(table: Table) =>
    Chainable.create(
      Chainable.wrapFactory(
        ({ staticMethods = {} as Record<string, Query<Model<Table>>> }) => ({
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
          (options) => (scopeDef: Record<string, Query<Model<Table>>>) => ({
            ...options,
            staticMethods: { ...options.staticMethods, ...scopeDef },
          }),
      }
    ) as unknown as Define<Table>;

  const build = ({}) => ({
    find: (...ids: number[]) => ({}),
    findBy: (fields: Record<string, any>) => ({}),
    first: (count?: number) => ({}),
    last: (count?: number) => ({}),
    all: () => ({}),
    count: () => ({}),
    exists: () => ({}),
    updateAll: (fields: Record<string, any>) => ({}),
    deleteAll: () => ({}),
  });
}

export default Model;

const User = Model.define("users")
  .scope({ scope1: (model) => model })
  .hasOne({ profile: () => Profile }, { inverse: (profile) => profile.user })
  .staticMethods({
    test() {
      return this;
    },
    test2(a: string) {
      return this.test();
    },
  })
  .build();

const Profile = Model.define("profiles")
  .scope({ scope1: (model) => model })
  .belongsTo({ user: () => User }, { inverse: (user) => user.profile })
  .staticMethods({
    test() {
      return this;
    },
    test2(a: string) {
      return this.test();
    },
  })
  .build();

User.test().scope1.scope1.test().test2("a").scope1;
User.test().test().scope1.test();
User.scope1.test().scope1.test();
