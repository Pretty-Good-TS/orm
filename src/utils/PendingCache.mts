import { RecordTuple } from "record-tuple";

import UObject from "./UObject.mts";
import UProxy from "./UProxy.mts";

class PendingCache<Key = unknown, Value = unknown> {
  static cacheHit = Symbol("PendingCache.cacheHit");

  private cache = new Map<Key, Promise<Value>>();

  use(key: Key, create: () => Promise<Value>) {
    if (this.cache.has(key))
      return Object.assign(Promise.resolve(this.cache.get(key)!), {
        [PendingCache.cacheHit]: true,
      });

    const result = create();

    if (!(result instanceof Promise)) return result;

    this.cache.set(key, result);
    result.finally(() => {
      this.cache.delete(key);
    });

    return result;
  }

  wrap<T extends UObject.Any>(namespace: string, obj: T) {
    return UProxy.deepShim(
      obj,
      (action, path) =>
        (...args) =>
          this.use(PendingCache.generateKey(namespace, path, args) as Key, () =>
            action(...args),
          ),
    );
  }
}

namespace PendingCache {
  export let generateKey = (
    namespace: string,
    path: UObject.Key[],
    args: any[],
  ) => {
    return RecordTuple.deep([
      namespace,
      path,
      // Avoid getters to attempt to prevent circular references
      args.map((arg) =>
        UObject.transform.deep(arg, ([key], next, obj) =>
          Object.getOwnPropertyDescriptor(obj, key)?.get
            ? undefined
            : [key, next()],
        ),
      ),
    ]);
  };
}

export default PendingCache;
