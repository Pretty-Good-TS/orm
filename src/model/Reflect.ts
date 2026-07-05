import { Schema } from "effect";
import type Adapter from "../query/Adapter.js";
import Association from "./Association.js";
import type Column from "./Column.js";
import Scope from "./Scope.js";

// Runtime model metadata. `define(...).base()` stashes its definition under a
// symbol static; associations only exist on instances, so the model is
// instantiated once, lazily, and the result cached — safe because member
// initializers only capture thunks.
namespace Reflect_ {
  export const defMeta = Symbol("orm.model.definition");

  export type Definition = {
    readonly name: string;
    readonly table: string;
    readonly columns: { readonly [prop: string]: Column.Any };
    readonly scopeDefs: Scope.AnyScopes;
  };

  export type Meta = {
    readonly name: string;
    readonly table: string;
    readonly columns: { readonly [prop: string]: Column.Any };
    readonly scopeDefs: Scope.AnyScopes;
    readonly associations: ReadonlyMap<string, Association.Any>;
    /** property name → database column name */
    readonly columnNames: ReadonlyMap<string, string>;
    /** Decodes a raw adapter row (snake_case keys) into property values. */
    readonly decode: (row: Adapter.Row) => { readonly [prop: string]: unknown };
    /** A record's column values keyed by database column name (matcher input). */
    readonly rowOf: (record: any) => { [column: string]: unknown };
  };

  /** Database column name for a model property. */
  export const snakeCase = (name: string): string =>
    name
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
      .toLowerCase();

  const cache = new WeakMap<object, Meta>();

  export const of = (cls: any): Meta => {
    const cached = cache.get(cls);
    if (cached) return cached;
    const definition: Definition | undefined = cls?.[defMeta];
    if (!definition)
      throw new Error(
        `${cls?.name ?? String(cls)} is not a model class (it has no Model.define(...) metadata).`,
      );
    const associations = new Map<string, Association.Any>();
    const instance = new cls();
    for (const [key, value] of Object.entries(instance))
      if (Association.is(value)) associations.set(key, value);
    const columnNames = new Map(
      Object.keys(definition.columns).map((prop) => [prop, snakeCase(prop)]),
    );
    const struct = Schema.Struct(definition.columns as any);
    const decodeStruct = Schema.decodeUnknownSync(struct as any);
    const meta: Meta = {
      name: definition.name,
      table: definition.table,
      columns: definition.columns,
      scopeDefs: definition.scopeDefs,
      associations,
      columnNames,
      decode: (row) => {
        const input: { [prop: string]: unknown } = {};
        for (const [prop, column] of columnNames) input[prop] = row[column];
        return decodeStruct(input) as { readonly [prop: string]: unknown };
      },
      rowOf: (record) => {
        const out: { [column: string]: unknown } = {};
        for (const [prop, column] of columnNames) out[column] = record[prop];
        return out;
      },
    };
    cache.set(cls, meta);
    return meta;
  };

  export const scopeDefs = (cls: any): Scope.AnyScopes => of(cls).scopeDefs;

  // ------------------------- foreign keys --------------------------------

  export const belongsToForeignKey = (
    key: string,
    association: Association.Any,
  ): string => association.foreignKey ?? `${snakeCase(key)}_id`;

  /** Foreign-key column on the target table for a hasMany/hasOne: the inverse
   * belongsTo's foreign key when declared, else the owner-name convention.
   * An inverse only counts if its belongsTo actually points back at the OWNER
   * class — inverse member names alone are ambiguous (two models can both
   * declare `comments` and Comment a belongsTo per each). A candidate whose
   * target class isn't synchronously known yet (code-split import in flight)
   * is used only when it is the sole name match. */
  export const hasForeignKey = (
    ownerCls: any,
    key: string,
    association: Association.Any,
    targetCls: any,
  ): string => {
    if (association.foreignKey) return association.foreignKey;
    const unverified: [string, Association.Any][] = [];
    for (const [targetKey, targetAssoc] of of(targetCls).associations) {
      if (targetAssoc.kind !== "belongsTo" || targetAssoc.inverse !== key)
        continue;
      const pointsAt = Association.syncTarget(targetAssoc);
      if (pointsAt === ownerCls)
        return belongsToForeignKey(targetKey, targetAssoc);
      if (pointsAt === undefined) unverified.push([targetKey, targetAssoc]);
    }
    if (unverified.length === 1)
      return belongsToForeignKey(unverified[0]![0], unverified[0]![1]);
    return `${snakeCase(of(ownerCls).name)}_id`;
  };

  // ------------------------- scope enumeration ---------------------------

  export type ScopeInfo = {
    readonly name: string;
    readonly params: number;
    readonly meta: Scope.Meta | undefined;
  };

  // Counts a scope's parameters by applying its body to an echo relation:
  // `(q) => q.where(...)` returns the echo (0 params); `(q) => (a, b) => ...`
  // returns the inner function, whose arity is the answer.
  const echoMark = Symbol("orm.relationEcho");
  const relationEcho: any = new Proxy(() => relationEcho, {
    get: (_target, key) =>
      key === echoMark ? true : (..._args: unknown[]) => relationEcho,
    apply: () => relationEcho,
  });

  export const scopes = (cls: any): ScopeInfo[] =>
    Object.entries(of(cls).scopeDefs).map(([name, def]) => {
      let params = 0;
      try {
        const applied = (def as any)(relationEcho);
        if (typeof applied === "function" && !(applied as any)[echoMark])
          params = applied.length;
      } catch {
        params = 0;
      }
      return { name, params, meta: Scope.metaOf(def) };
    });
}

export default Reflect_;
