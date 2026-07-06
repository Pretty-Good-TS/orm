import { Schema } from "effect";
import type Adapter from "../query/Adapter.js";
import Polymorphic from "../query/Polymorphic.js";
import type Query from "../query/Query.js";
import Orm from "../Orm.js";
import Association from "./Association.js";
import type Column from "./Column.js";
import Scope from "./Scope.js";

// Runtime model metadata. `define(...).base()` stashes its definition under a
// symbol static; associations only exist on instances, so the model is
// instantiated once, lazily, and the result cached — by first-query time
// every statically-imported association target has settled, so direct class
// references in member initializers are safe.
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
    let instance: any;
    try {
      instance = new cls();
    } catch (error) {
      // Field initializers reference association targets directly; the one
      // way that dereference can be too early is reflecting at MODULE SCOPE
      // inside a circular import (the target's binding is still in its TDZ).
      if (error instanceof ReferenceError)
        throw new Error(
          `Reflecting on model ${definition.name} failed while running its ` +
            `field initializers: ${error.message}. This usually means ` +
            `module-scope reflection (a top-level query, Model.scopes(...), ` +
            `a registry) inside a circular import — move that call out of ` +
            `module scope, or break the import cycle.`,
          { cause: error },
        );
      throw error;
    }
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

  // ----------------------- polymorphic routing ---------------------------

  /** Resolves a polymorphic member's storage layout: per-member options win,
   * then the global default (`Orm.configure({ polymorphic })`), then the
   * two-column convention. Read at query time, so configure-once-at-startup
   * behaves and tests can swap layouts. */
  export const polymorphicRef = (
    key: string,
    association: Association.PolymorphicBelongsTo<any>,
  ): Query.PolymorphicRef => {
    const global = Orm.config.polymorphic;
    const layout = association.layout ?? global?.layout ?? "columns";
    if (layout === "columns")
      return {
        layout,
        typeColumn: association.typeColumn ?? `${snakeCase(key)}_type`,
        idColumn: association.foreignKey ?? `${snakeCase(key)}_id`,
      };
    const column = association.column ?? `${snakeCase(key)}_ref`;
    return layout === "delimited"
      ? {
          layout,
          column,
          delimiter: association.delimiter ?? global?.delimiter ?? ":",
        }
      : { layout, column };
  };

  /** The target's id column type — what a delimited ref's text id must be
   * restored to. Probed through the id column's schema. */
  const idKinds = new WeakMap<object, "number" | "string">();
  export const idKind = (cls: any): "number" | "string" => {
    const cached = idKinds.get(cls);
    if (cached) return cached;
    const schema = of(cls).columns["id"];
    let kind: "number" | "string" = "number";
    if (schema)
      try {
        Schema.decodeUnknownSync(schema as any)(0);
      } catch {
        kind = "string";
      }
    idKinds.set(cls, kind);
    return kind;
  };

  /** The polymorphic belongsTo member an `as`-declared hasMany/hasOne rides
   * through, on the (already resolved) target class. */
  const asMember = (
    ownerCls: any,
    association: Association.HasMany<any> | Association.HasOne<any>,
    targetCls: any,
  ): [string, Association.PolymorphicBelongsTo<any>] => {
    const asName = association.as!;
    const member = of(targetCls).associations.get(asName);
    if (member?.kind !== "polymorphicBelongsTo")
      throw new Error(
        `"as" on ${of(ownerCls).name} names "${asName}", which is not a ` +
          `polymorphic belongsTo on ${of(targetCls).name}.`,
      );
    return [asName, member];
  };

  /** Everything an `as`-declared hasMany/hasOne needs to locate its rows,
   * resolved against the polymorphic member's storage layout. Undefined
   * without `as`. */
  export type AsRouting = {
    /** Join column for include batching: the id column (columns layout) or
     * the single ref column. */
    readonly foreignKey: string;
    /** Conditions locating ONE owner's rows (lazy loads). */
    readonly ownerConditions: (ownerId: unknown) => Query.Condition[];
    /** Type filter riding include-node conditions (columns layout only). */
    readonly typeCondition: Query.Condition | undefined;
    /** Batch descriptor for include nodes (single-column layouts only). */
    readonly via: Extract<Query.IncludeNode, { children: any }>["via"];
  };

  export const asRouting = (
    ownerCls: any,
    association: Association.HasMany<any> | Association.HasOne<any>,
    targetCls: any,
  ): AsRouting | undefined => {
    if (association.as === undefined) return undefined;
    const [asName, member] = asMember(ownerCls, association, targetCls);
    const ref = polymorphicRef(asName, member);
    const ownerType = of(ownerCls).name;
    if (ref.layout === "columns") {
      const foreignKey = association.foreignKey ?? ref.idColumn;
      const typeCondition: Query.Condition = {
        column: ref.typeColumn,
        op: "eq",
        value: ownerType,
      };
      return {
        foreignKey,
        ownerConditions: (ownerId) => [
          { column: foreignKey, op: "eq", value: ownerId },
          typeCondition,
        ],
        typeCondition,
        via: undefined,
      };
    }
    return {
      foreignKey: ref.column,
      ownerConditions: (ownerId) => [
        {
          column: ref.column,
          op: "eq",
          value: Polymorphic.refValue(ref, ownerType, ownerId),
        },
      ],
      typeCondition: undefined,
      via: { ref, type: ownerType },
    };
  };

  /** Foreign-key column on the target table for a PLAIN hasMany/hasOne (an
   * `as`-declared one routes through `asRouting` instead): the inverse
   * belongsTo's foreign key when declared, else the owner-name convention.
   * An inverse only counts if its belongsTo actually points back at the OWNER
   * class — inverse member names alone are ambiguous (two models can both
   * declare `comments` and Comment a belongsTo per each). A candidate whose
   * target class isn't synchronously known yet (code-split import in flight)
   * is used only when it is the sole name match. */
  export const hasForeignKey = (
    ownerCls: any,
    key: string,
    association: Association.HasMany<any> | Association.HasOne<any>,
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

  // -------------------------- through routing ----------------------------

  /** The join model's belongsTo members bucketed by whether they provably
   * point at `cls`: `resolved` do; `unverified` might (their code-split
   * target hasn't settled). */
  const belongsToTargeting = (joinCls: any, cls: any) => {
    const resolved: [string, Association.Any][] = [];
    const unverified: [string, Association.Any][] = [];
    for (const [key, association] of of(joinCls).associations) {
      if (association.kind !== "belongsTo") continue;
      const pointsAt = Association.syncTarget(association);
      if (pointsAt === cls) resolved.push([key, association]);
      else if (pointsAt === undefined) unverified.push([key, association]);
    }
    return { resolved, unverified };
  };

  /** Owner → join hop of a through association: the FK column on the JOIN
   * table pointing at the owner. The explicit option, else the unique
   * belongsTo on the join model that provably targets the owner, else the
   * owner-name convention. TWO provable candidates (a self-referential join
   * table like friendships) are a hard error — silently picking one would
   * route half the rows. */
  export const throughForeignKey = (
    ownerCls: any,
    key: string,
    association: Association.Through,
    joinCls: any,
  ): string => {
    if (association.foreignKey) return association.foreignKey;
    const { resolved, unverified } = belongsToTargeting(joinCls, ownerCls);
    if (resolved.length > 1)
      throw new Error(
        `"${key}" on ${of(ownerCls).name}: ${of(joinCls).name} has ` +
          `${resolved.map(([k]) => `"${k}"`).join(" and ")} both pointing at ` +
          `${of(ownerCls).name} — pass { foreignKey } to say which column ` +
          `names the owner.`,
      );
    if (resolved.length === 1)
      return belongsToForeignKey(resolved[0]![0], resolved[0]![1]);
    if (unverified.length === 1)
      return belongsToForeignKey(unverified[0]![0], unverified[0]![1]);
    return `${snakeCase(of(ownerCls).name)}_id`;
  };

  /** Join → target hop of a through association: the nesting key its rows
   * ride under in preload trees, and the FK column on the join table. With
   * a `source` selector, that member (a plain belongsTo whose target must be
   * the association's target); else the unique belongsTo targeting the
   * target class (two candidates make `source` mandatory); else the
   * target-name convention. */
  export const throughSource = (
    ownerCls: any,
    key: string,
    association: Association.Through,
    joinCls: any,
    targetCls: any,
  ): { key: string; foreignKey: string } => {
    if (association.source !== undefined) {
      const member = of(joinCls).associations.get(association.source);
      if (member?.kind !== "belongsTo")
        throw new Error(
          `"${key}" on ${of(ownerCls).name}: source names ` +
            `"${association.source}", which is not a plain belongsTo on ` +
            `${of(joinCls).name}.`,
        );
      const pointsAt = Association.syncTarget(member);
      if (pointsAt !== undefined && pointsAt !== targetCls)
        throw new Error(
          `"${key}" on ${of(ownerCls).name}: source "${association.source}" ` +
            `targets ${of(pointsAt).name}, not ${of(targetCls).name}.`,
        );
      return {
        key: association.source,
        foreignKey: belongsToForeignKey(association.source, member),
      };
    }
    const { resolved, unverified } = belongsToTargeting(joinCls, targetCls);
    if (resolved.length > 1)
      throw new Error(
        `"${key}" on ${of(ownerCls).name}: ${of(joinCls).name} has ` +
          `${resolved.map(([k]) => `"${k}"`).join(" and ")} both pointing at ` +
          `${of(targetCls).name} — pass { source } to say which one this ` +
          `association reaches through.`,
      );
    const match = resolved[0] ?? (unverified.length === 1 ? unverified[0] : undefined);
    if (match)
      return { key: match[0], foreignKey: belongsToForeignKey(match[0], match[1]) };
    return {
      key: snakeCase(of(targetCls).name),
      foreignKey: `${snakeCase(of(targetCls).name)}_id`,
    };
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
