class Query<T extends typeof Model> {
  constructor(private model: T) {}
  where(predicate: (this: T) => boolean): this {
    predicate.call(this.model);
    return this;
  }
}

type QueryClient<T extends typeof Model> = {
  where: (predicate: (query: QueryClient<T>) => boolean) => QueryClient<T>;
} & {
  [K in keyof T as T[K] extends (...args: any[]) => QueryClient<T>
    ? never
    : K]: T[K];
};

const query = <T extends typeof Model>(model: T): QueryClient<T> => {
  const res = {
    where(predicate: (this: T) => QueryClient<T>): QueryClient<T> {
      predicate.call(model);
      return query(model);
    },
  };
  return res;
};

class Model {
  static scope<T extends typeof Model>(
    this: T,
    fn: (query: QueryClient<T>) => any,
  ): QueryClient<T> {
    return this.query();
  }
  static query<T extends typeof Model>(this: T): QueryClient<T> {
    return new Query(this);
  }
}

class Test extends Model {
  static scope1 = this.scope((query) => {
    return query.where((query) => query);
  });
}

Test.query().where((query) => query.scope1);
