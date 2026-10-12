import { Schema } from "effect";
import type Adapter from "../query/Adapter.js";
import Polymorphic from "../query/Polymorphic.js";
import type Query from "../query/Query.js";
import Orm from "../Orm.js";
import Association from "./Association.js";
import Column from "./Column.js";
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
    /** database column name → column schema (the matcher's `columns` hook
     * speaks column names, like the rows it evaluates). */
    readonly columnsByName: { readonly [column: string]: Column.Any };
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
    const declaredByName: { readonly [column: string]: Column.Any } = Object.fromEntries(
      Object.entries(definition.columns).map(([prop, column]) => [
        snakeCase(prop),
        column,
      ]),
    );
    // The json-layout polymorphic reference column is implicit (never in
    // `columns`) but it IS a json column: registering it here with the json
    // kind is what lets the matcher parse both sides of a whole-ref
    // comparison (json.md "The json-layout polymorphic reference joins the
    // rule"). A member without a layout inherits the global default at
    // query time, so the map is memoized on the global default layout (the
    // one input that can change between reads; the declared layouts are
    // static) and rebuilt only when it changes; the matcher reads it per
    // row, and a read that hits the memo costs one config read.
    let memo:
      | { readonly layout: string | undefined; readonly map: { readonly [column: string]: Column.Any } }
      | undefined;
    const columnsByName = (): { readonly [column: string]: Column.Any } => {
      const global = Orm.config.polymorphic;
      if (memo !== undefined && memo.layout === global?.layout) return memo.map;
      const map: { [column: string]: Column.Any } = { ...declaredByName };
      for (const [key, association] of associations)
        if (association.kind === "polymorphicBelongsTo") {
          const ref = polymorphicRef(key, association, global);
          if (ref.layout === "json" && declaredByName[ref.column] === undefined)
            map[ref.column] = implicitJsonColumn();
        }
      memo = { layout: global?.layout, map };
      return map;
    };
    const struct = Schema.Struct(definition.columns as any);
    const decodeStruct = Schema.decodeUnknownSync(struct as any);
    const meta: Meta = {
      name: definition.name,
      table: definition.table,
      columns: definition.columns,
      scopeDefs: definition.scopeDefs,
      associations,
      columnNames,
      get columnsByName() {
        return columnsByName();
      },
      decode: (row) => {
        const input: { [prop: string]: unknown } = {};
        for (const [prop, column] of columnNames) input[prop] = row[column];
        return decodeStruct(input) as { readonly [prop: string]: unknown };
      },
      // Wire form, like a row an adapter would hand back: condition values
      // are encoded at the door, so the matcher compares wire with wire.
      rowOf: (record) => {
        const out: { [column: string]: unknown } = {};
        for (const [prop, column] of columnNames)
          out[column] = Column.encode(definition.columns[prop], record[prop]);
        return out;
      },
    };
    cache.set(cls, meta);
    // After caching, so the cross-model lookups below can re-enter `of`
    // on mutual topologies without cycling.
    verifyAssociationTags(cls, meta);
    return meta;
  };

  export const scopeDefs = (cls: any): Scope.AnyScopes => of(cls).scopeDefs;

  // ------------------------- identity-tag checks -------------------------

  const tagsByColumn = (cls: any, column: string): readonly string[] => {
    const meta = of(cls);
    for (const [prop, name] of meta.columnNames)
      if (name === column)
        return Column.info(meta.columns[prop]!).tags ?? [];
    return [];
  };

  const idTags = (cls: any): readonly string[] => {
    const schema = of(cls).columns["id"];
    return schema ? (Column.info(schema).tags ?? []) : [];
  };

  /** Cross-checks declared identity tags (Column.tag) against association
   * targets, once per model, at first reflection: a foreign-key column
   * tagged with anything but its target's id tag is a wrong or stale
   * declaration, refused loudly here because no type-level encoding can
   * see both sides (the member initializer only sees the target class,
   * and the fk column is a sibling property). Untagged columns pass, tags
   * are opt-in claims. A code-split target skips the check, never the
   * resolution (peekTarget: reflection must not start an import, the
   * unresolved-target `.query` contract depends on laziness). Through
   * hops need nothing here: their doors are plain belongsTo members that
   * self-verify when the hop model reflects. */
  const verifyAssociationTags = (cls: any, meta: Meta): void => {
    const refused = (
      key: string,
      fkColumn: string,
      fkTags: readonly string[],
      targetIdTags: readonly string[],
      fkHolder: string,
    ): never => {
      throw new Error(
        `Association "${key}" on ${meta.name}: foreign-key column ` +
          `"${fkColumn}" on ${fkHolder} is tagged ` +
          `[${fkTags.join(", ")}], which does not include the target id ` +
          `tag [${targetIdTags.join(", ")}]. The Column.tag at the ` +
          `foreign-key declaration is wrong or stale.`,
      );
    };
    const agree = (a: readonly string[], b: readonly string[]) =>
      a.length === 0 || b.length === 0 || a.some((tag) => b.includes(tag));
    for (const [key, association] of meta.associations) {
      if (association.kind === "belongsTo") {
        const target = Association.peekTarget(association);
        if (target === undefined) continue;
        const fkColumn = belongsToForeignKey(key, association);
        const fkTags = tagsByColumn(cls, fkColumn);
        if (!agree(fkTags, idTags(target)))
          refused(key, fkColumn, fkTags, idTags(target), meta.name);
      } else if (
        (association.kind === "hasMany" || association.kind === "hasOne") &&
        association.as === undefined
      ) {
        const target = Association.peekTarget(association);
        if (target === undefined) continue;
        const fkColumn = hasForeignKey(cls, key, association, target);
        const fkTags = tagsByColumn(target, fkColumn);
        if (!agree(fkTags, idTags(cls)))
          refused(key, fkColumn, fkTags, idTags(cls), of(target).name);
      }
    }
  };

  // ------------------------- foreign keys --------------------------------

  export const belongsToForeignKey = (
    key: string,
    association: Exclude<Association.Any, Association.Through>,
  ): string => association.foreignKey ?? `${snakeCase(key)}_id`;

  // ----------------------- polymorphic routing ---------------------------

  /** Resolves a polymorphic member's storage layout: per-member options win,
   * then the global default (`Orm.configure({ polymorphic })`), then the
   * two-column convention. Read at query time, so configure-once-at-startup
   * behaves and tests can swap layouts. */
  /** The one schema every implicit json-layout reference column shares
   * (built on first use; a column is a value, and this one carries no
   * per-model state). */
  let implicitJson: Column.Any | undefined;
  const implicitJsonColumn = (): Column.Any => (implicitJson ??= Column.Json(Schema.Json));

  export const polymorphicRef = (
    key: string,
    association: Association.PolymorphicBelongsTo<any>,
    global: Orm.Configuration["polymorphic"] = Orm.config.polymorphic,
  ): Query.PolymorphicRef => {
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
  const idKinds = new WeakMap<object, "number" | "bigint" | "string">();
  export const idKind = (cls: any): "number" | "bigint" | "string" => {
    const cached = idKinds.get(cls);
    if (cached) return cached;
    const schema = of(cls).columns["id"];
    let kind: "number" | "bigint" | "string" = "number";
    if (schema)
      try {
        const decoded: unknown = Schema.decodeUnknownSync(schema as any)(0);
        if (typeof decoded === "bigint") kind = "bigint";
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
        operand: { column: ref.typeColumn },
        op: "eq",
        value: ownerType,
      };
      return {
        foreignKey,
        ownerConditions: (ownerId) => [
          { operand: { column: foreignKey }, op: "eq", value: ownerId },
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
          operand: { column: ref.column },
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
    const unverified: [string, Association.BelongsTo<any>][] = [];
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

  /** One resolved hop of a through path: the hop model's identity plus both
   * doors' member names and foreign-key columns. */
  export type ThroughHop = {
    readonly cls: any;
    readonly model: string;
    readonly table: string;
    /** Entry door (faces the previous node) and its FK column on this table. */
    readonly inKey: string;
    readonly inFk: string;
    readonly inMember: Association.BelongsTo<any>;
    /** Exit door (faces the next node) and its FK column on this table. */
    readonly outKey: string;
    readonly outFk: string;
    readonly outMember: Association.BelongsTo<any>;
  };

  /** Resolves a through path's declared doors against its (already resolved)
   * hop classes. Every door must be a plain belongsTo on its hop model;
   * entry doors must target the previous node's class (the owner, for the
   * first hop) and exit doors the next node's (the target, for the last) —
   * checked when the door's target class is synchronously known. A
   * code-split door target that hasn't settled skips the CHECK, never the
   * resolution: foreign keys derive from the member (its own `foreignKey`
   * override applies), not from the class. */
  export const throughHops = (
    ownerCls: any,
    key: string,
    association: Association.Through,
    hopClasses: readonly any[],
    targetCls: any,
  ): ThroughHop[] => {
    const owner = of(ownerCls).name;
    const door = (
      hopCls: any,
      name: string,
      role: "entry" | "exit",
    ): Association.BelongsTo<any> => {
      const member = of(hopCls).associations.get(name);
      if (member?.kind !== "belongsTo")
        throw new Error(
          `"${key}" on ${owner}: through ${role} door "${name}" is not a ` +
            `plain belongsTo on ${of(hopCls).name}.`,
        );
      return member;
    };
    const checkTarget = (
      hop: { cls: any },
      name: string,
      member: Association.BelongsTo<any>,
      role: "entry" | "exit",
      expected: any,
    ) => {
      if (expected === undefined) return;
      const pointsAt = Association.syncTarget(member);
      if (pointsAt !== undefined && pointsAt !== expected)
        throw new Error(
          `"${key}" on ${owner}: through ${role} door "${name}" on ` +
            `${of(hop.cls).name} targets ${of(pointsAt).name}, not ` +
            `${of(expected).name}.`,
        );
    };
    const hops = association.path.map((via, index) => {
      const cls = hopClasses[index];
      const meta = of(cls);
      const inMember = door(cls, via.in, "entry");
      const outMember = door(cls, via.out, "exit");
      return {
        cls,
        model: meta.name,
        table: meta.table,
        inKey: via.in,
        inFk: belongsToForeignKey(via.in, inMember),
        inMember,
        outKey: via.out,
        outFk: belongsToForeignKey(via.out, outMember),
        outMember,
      };
    });
    hops.forEach((hop, index) => {
      // Consecutive hops meet at the class both facing doors target.
      const previous =
        index === 0
          ? ownerCls
          : Association.syncTarget(hops[index - 1]!.outMember);
      checkTarget(hop, hop.inKey, hop.inMember, "entry", previous);
    });
    const last = hops[hops.length - 1]!;
    checkTarget(last, last.outKey, last.outMember, "exit", targetCls);
    return hops;
  };

  // ------------------------- scope enumeration ---------------------------

  export type ScopeInfo = {
    readonly name: string;
    readonly params: number;
    /** The scope's narrowing declaration, when it opted in. */
    readonly narrows?: Scope.Options["narrows"];
    /** The author's own metadata (`Model.scope(fn, { meta })`). */
    readonly meta?: Scope.Meta;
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
      const { narrows, meta } = Scope.optionsOf(def) ?? {};
      return {
        name,
        params,
        ...(narrows === undefined ? {} : { narrows }),
        ...(meta === undefined ? {} : { meta }),
      };
    });

  /** One column's declarations (Column.Info — kind, primaryKey, tags, the
   * author's own `meta`) plus where it lives. */
  export type ColumnInfo = {
    /** Property name on the record. */
    readonly name: string;
    /** Database column name (the snake_cased property name). */
    readonly column: string;
  } & Column.Info;

  /** Enumerate a model's columns for data-driven tooling: `Model.columns(User)`
   * → `[{ name, column, kind, primaryKey, meta }, ...]` — the ORM's own
   * declarations flat, the author's own bag under `meta`. */
  export const columns = (cls: any): ColumnInfo[] => {
    const meta = of(cls);
    return [...meta.columnNames].map(([name, column]) => ({
      name,
      column,
      ...Column.info(meta.columns[name]!),
    }));
  };
}

export default Reflect_;
