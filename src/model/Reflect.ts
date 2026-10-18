import { Schema } from "effect";
import type Adapter from "../query/Adapter.js";
import Polymorphic from "../query/Polymorphic.js";
import type Query from "../query/Query.js";
import Orm from "../Orm.js";
import Association from "./Association.js";
import type Class from "./Class.js";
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

  // Reflection builds one throwaway instance to read its association
  // members. While it is being built, `Base`'s constructor (Define.ts)
  // gives the instance column properties that echo their own names, so an
  // own-model picker (`foreignKey: () => this.userId`) captured by a field
  // initializer reads a key, not a value, when reflection calls it.
  let echoDepth = 0;
  export const echoing = (): boolean => echoDepth > 0;
  /** The has-side picker's argument: every key echoes itself. */
  export const keyEcho: any = new Proxy({}, { get: (_target, key) => key });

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
    echoDepth += 1;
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
    } finally {
      echoDepth -= 1;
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
    const struct = Schema.Struct(definition.columns as any);
    const decodeStructRun = Schema.decodeUnknownSync(struct as any) as (value: unknown, options: { readonly reportInput: true }) => unknown;
    const decodeStruct = (value: unknown): unknown => decodeStructRun(value, { reportInput: true });
    const meta: Meta = {
      name: definition.name,
      table: definition.table,
      columns: definition.columns,
      scopeDefs: definition.scopeDefs,
      associations,
      columnNames,
      columnsByName: declaredByName,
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
      // A polymorphic member binds to its declared columns here, so a
      // mis-declaration (both conventions, neither, a plain column as the
      // ref) is refused at reflection, before any query touches it.
      if (association.kind === "polymorphicBelongsTo") {
        bindPolymorphic(cls, key, association);
        continue;
      }
      if (association.kind === "belongsTo") {
        const target = Association.peekTarget(association);
        if (target === undefined) continue;
        const fkColumn = belongsToForeignKey(cls, key, association);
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

  /** A picked foreign key: the picker runs against the keys-echo proxy (a
   * has-side picker reads its argument, an own-side picker reads the
   * reflection instance it captured as `this`), yields a property name,
   * and the holder must declare it. */
  const pickedForeignKey = (
    holderCls: any,
    key: string,
    owner: string,
    pick: (refs: unknown) => unknown,
  ): string => {
    const picked = pick(keyEcho);
    const columns = of(holderCls).columnNames;
    const column = typeof picked === "string" ? columns.get(picked) : undefined;
    if (column === undefined)
      throw new Error(
        `"${key}" on ${owner}: foreignKey picked ` +
          (typeof picked === "string"
            ? `"${picked}", which is not a declared column of ${of(holderCls).name}.`
            : `something that is not a declared column of ${of(holderCls).name}.`),
      );
    return column;
  };

  const foreignKeys = new WeakMap<Association.Any, string>();

  /** The own-table foreign key of a plain belongsTo: the picked column, else
   * `<member>Id`, which must be a declared column of the holder (the owner
   * model, or a through hop's model). Memoized per descriptor. */
  export const belongsToForeignKey = (
    holderCls: any,
    key: string,
    association: Association.BelongsTo<any>,
  ): string => {
    const cached = foreignKeys.get(association);
    if (cached !== undefined) return cached;
    const holder = of(holderCls);
    const column =
      association.foreignKey !== undefined
        ? pickedForeignKey(holderCls, key, holder.name, association.foreignKey)
        : holder.columnNames.get(`${key}Id`);
    if (column === undefined)
      throw new Error(
        `"${key}" on ${holder.name}: the default foreign key "${key}Id" is not a ` +
          `declared column of ${holder.name}; declare it, or pick the column with ` +
          `foreignKey: () => this.<column>.`,
      );
    foreignKeys.set(association, column);
    return column;
  };

  // ----------------------- polymorphic routing ---------------------------

  /** A picked own column (the polymorphic pickers read `this`, as foreignKey
   * does): the property name, which must be declared. */
  const pickedProp = (ownerCls: any, key: string, label: string, pick: () => unknown): string => {
    const picked = (pick as (refs: unknown) => unknown)(keyEcho);
    if (typeof picked !== "string" || !of(ownerCls).columnNames.has(picked))
      throw new Error(
        `"${key}" on ${of(ownerCls).name}: ${label} picked ` +
          (typeof picked === "string"
            ? `"${picked}", which is not a declared column.`
            : `something that is not a declared column.`),
      );
    return picked;
  };

  /** A polymorphic member's binding to the owner's declared columns: the
   * pair or the single preset column, by property name. Bound once per
   * descriptor, at first reflection; the delimiter is NOT part of it (it
   * is read when the ref is used, so configure-once-at-startup holds for
   * a model reflected before `Orm.configure`). */
  type PolymorphicBinding =
    | { readonly layout: "columns"; readonly typeProp: string; readonly idProp: string }
    | { readonly layout: "json"; readonly prop: string }
    | { readonly layout: "delimited"; readonly prop: string; readonly delimiter: string | undefined };
  const polymorphicBindings = new WeakMap<
    Association.PolymorphicBelongsTo<any>,
    PolymorphicBinding
  >();

  /** Binds a polymorphic member to the OWNER's declared columns
   * (renamable-references.md): the pickers when given, else the convention
   * `<member>Type` + `<member>Id` or `<member>Ref` among the declared
   * properties; both found, or neither, is refused by name. A single
   * column's kind says delimited (text) or json. Runs at first reflection
   * (verifyAssociationTags) so a mis-declaration is loud before any query. */
  const bindPolymorphic = (
    ownerCls: any,
    key: string,
    association: Association.PolymorphicBelongsTo<any>,
  ): PolymorphicBinding => {
    const cached = polymorphicBindings.get(association);
    if (cached !== undefined) return cached;
    const meta = of(ownerCls);
    const single = (prop: string): PolymorphicBinding => {
      const info = Column.info(meta.columns[prop]!);
      if (info.polymorphicRef === undefined)
        throw new Error(
          `"${key}" on ${meta.name}: "${prop}" is not a Column.PolymorphicRef preset ` +
            `(Column.PolymorphicRef.delimited() or .json()); a reference column declares its layout.`,
        );
      return info.polymorphicRef === "json"
        ? { layout: "json", prop }
        : { layout: "delimited", prop, delimiter: info.delimiter };
    };
    const pair = (typeProp: string, idProp: string): PolymorphicBinding => ({
      layout: "columns",
      typeProp,
      idProp,
    });
    let binding: PolymorphicBinding;
    if (association.columns !== undefined)
      binding = pair(
        pickedProp(ownerCls, key, "type", association.columns.type),
        pickedProp(ownerCls, key, "id", association.columns.id),
      );
    else if (association.ref !== undefined)
      binding = single(pickedProp(ownerCls, key, "ref", association.ref));
    else {
      const typeProp = `${key}Type`;
      const idProp = `${key}Id`;
      const refProp = `${key}Ref`;
      const hasPair = meta.columnNames.has(typeProp) && meta.columnNames.has(idProp);
      const hasRef = meta.columnNames.has(refProp);
      if (hasPair && hasRef)
        throw new Error(
          `"${key}" on ${meta.name} declares both ${typeProp}/${idProp} and ${refProp}; ` +
            `pick the columns with { type, id } or { ref }.`,
        );
      if (!hasPair && !hasRef)
        throw new Error(
          `"${key}" on ${meta.name}: no reference columns found by convention ` +
            `(${typeProp} and ${idProp}, or ${refProp}); declare them, or pick columns with ` +
            `{ type, id } or { ref }.`,
        );
      binding = hasPair ? pair(typeProp, idProp) : single(refProp);
    }
    polymorphicBindings.set(association, binding);
    return binding;
  };

  /** The member's storage layout as the IR speaks it, from its binding:
   * database column names, and for the delimited layout the delimiter
   * (the column's own, else the configured default, else ":", read now). */
  export const polymorphicRef = (
    ownerCls: any,
    key: string,
    association: Association.PolymorphicBelongsTo<any>,
  ): Query.PolymorphicRef => {
    const binding = bindPolymorphic(ownerCls, key, association);
    const column = (prop: string) => of(ownerCls).columnNames.get(prop)!;
    switch (binding.layout) {
      case "columns":
        return {
          layout: "columns",
          typeColumn: column(binding.typeProp),
          idColumn: column(binding.idProp),
        };
      case "json":
        return { layout: "json", column: column(binding.prop) };
      case "delimited":
        return {
          layout: "delimited",
          column: column(binding.prop),
          delimiter: binding.delimiter ?? Orm.config.polymorphic?.delimiter ?? ":",
        };
    }
  };

  const polymorphicTargetLists = new WeakMap<
    Association.PolymorphicBelongsTo<any>,
    Promise<readonly Class[]>
  >();

  /** The member's resolved target classes, checked against the
   * discriminator column's own declared targets when it has them (the
   * `Column.PolymorphicRef.columns` preset): the two name lists must agree,
   * `Model.self` standing for the owner. Validation happens here, at
   * resolution, because a split target's name is unknown at define time. */
  export const polymorphicTargets = (
    ownerCls: any,
    key: string,
    association: Association.PolymorphicBelongsTo<any>,
  ): Promise<readonly Class[]> => {
    const cached = polymorphicTargetLists.get(association);
    if (cached !== undefined) return cached;
    const promise = (async () => {
      const targets = await Association.resolvePolymorphicTargets(association);
      const ref = polymorphicRef(ownerCls, key, association);
      if (ref.layout === "columns") {
        const meta = of(ownerCls);
        const typeProp = [...meta.columnNames].find(([, name]) => name === ref.typeColumn)![0];
        const info = Column.info(meta.columns[typeProp]!);
        // The spread's discriminator names its targets by thunk; a
        // hand-written Column.Literal names them by its literals. Either
        // list must be exactly the association's targets.
        const names =
          info.polymorphicTargets !== undefined
            ? (await Association.resolveDeclaredTargets(info.polymorphicTargets, ownerCls)).map(
                (cls) => of(cls).name,
              )
            : info.literals?.map((literal) => String(literal));
        if (names !== undefined) {
          const targetNames = targets.map((cls) => of(cls).name);
          const same =
            names.length === targetNames.length && names.every((name) => targetNames.includes(name));
          if (!same)
            throw new Error(
              `"${key}" on ${meta.name}: the discriminator column "${typeProp}" names ` +
                `[${names.join(", ")}] but the association targets [${targetNames.join(", ")}]; ` +
                `the two lists must agree.`,
            );
        }
      }
      return targets;
    })();
    polymorphicTargetLists.set(association, promise);
    promise.catch(() => polymorphicTargetLists.delete(association));
    return promise;
  };

  const routingColumnSets = new WeakMap<object, ReadonlySet<string>>();

  /** The owner's association-routing columns, by database name
   * (immutable-records.md "The association exception"): every plain
   * belongsTo foreign key and every column a polymorphic reference reads
   * (the type and id pair, or the single preset column). Has-side and
   * through members route on other tables and contribute nothing. What
   * `include.keepColumns` always takes from the fetched row. */
  export const routingColumns = (cls: any): ReadonlySet<string> => {
    const cached = routingColumnSets.get(cls);
    if (cached !== undefined) return cached;
    const columns = new Set<string>();
    for (const [key, association] of of(cls).associations) {
      if (association.kind === "belongsTo")
        columns.add(belongsToForeignKey(cls, key, association));
      else if (association.kind === "polymorphicBelongsTo") {
        const ref = polymorphicRef(cls, key, association);
        if (ref.layout === "columns") columns.add(ref.typeColumn).add(ref.idColumn);
        else columns.add(ref.column);
      }
    }
    routingColumnSets.set(cls, columns);
    return columns;
  };

  /** The columns-layout polymorphic members whose discriminator is a
   * hand-written column (a `Column.Literal`, carrying no
   * `Column.PolymorphicRef.discriminator` target thunk), as the member key
   * and the type column's property name. The type level cannot tell such
   * a column from any other narrowed one, so `include.keepColumns` refuses
   * the model by name (immutable-records.md "The discriminator phantom"). */
  const handWrittenDiscriminatorLists = new WeakMap<
    object,
    readonly { readonly key: string; readonly prop: string }[]
  >();
  export const handWrittenDiscriminators = (
    cls: any,
  ): readonly { readonly key: string; readonly prop: string }[] => {
    const cached = handWrittenDiscriminatorLists.get(cls);
    if (cached !== undefined) return cached;
    const meta = of(cls);
    const found: { readonly key: string; readonly prop: string }[] = [];
    for (const [key, association] of meta.associations) {
      if (association.kind !== "polymorphicBelongsTo") continue;
      const ref = polymorphicRef(cls, key, association);
      if (ref.layout !== "columns") continue;
      const prop = [...meta.columnNames].find(([, name]) => name === ref.typeColumn)![0];
      if (Column.info(meta.columns[prop]!).polymorphicTargets === undefined) found.push({ key, prop });
    }
    handWrittenDiscriminatorLists.set(cls, found);
    return found;
  };

  /** The kind of a model's id as a single-column polymorphic reference
   * would store it, read from the id column's declaration (`Column.info`):
   * the integer and float kinds are numbers, `int64` reads its declared
   * mode, `text` is a string; undefined for a kind a reference cannot carry
   * (temporal, json, numeric, a mixed literal list). Never probed through
   * a decode. */
  const idKinds = new WeakMap<object, Polymorphic.IdKind | undefined>();
  export const idKind = (cls: any): Polymorphic.IdKind | undefined => {
    if (idKinds.has(cls)) return idKinds.get(cls);
    const schema = of(cls).columns["id"];
    const info = schema === undefined ? undefined : Column.info(schema);
    const kind =
      info?.kind === "int16" || info?.kind === "int32" || info?.kind === "float32" || info?.kind === "float64"
        ? "number"
        : info?.kind === "int64"
          ? info.int64Mode
          : info?.kind === "text"
            ? "string"
            : undefined;
    idKinds.set(cls, kind);
    return kind;
  };

  /** A polymorphic target's id kind for the reference layout that reads it:
   * undefined under the columns layout (the id column is native, nothing
   * is restored), the declared kind under a single-column layout, refused
   * by name there when the kind cannot travel in a reference. */
  export const referenceIdKind = (
    cls: any,
    ref: Query.PolymorphicRef,
  ): Polymorphic.IdKind | undefined => {
    if (ref.layout === "columns") return undefined;
    const kind = idKind(cls);
    if (kind === undefined) {
      const meta = of(cls);
      const schema = meta.columns["id"];
      const declared = schema === undefined ? undefined : Column.info(schema).kind;
      throw new Error(
        `${meta.name}: its id column is ${declared === undefined ? "of no declared kind" : `of kind \`${declared}\``}, ` +
          `which a single-column polymorphic reference (the ${ref.layout} layout) cannot carry; ` +
          `a target reached through one needs a number, bigint (Column.Int64.bigint) or text id, ` +
          `or the columns layout.`,
      );
    }
    return kind;
  };

  /** The polymorphic belongsTo member an `as`-declared hasMany/hasOne rides
   * through, on the (already resolved) target class. */
  const asMember = (
    ownerCls: any,
    key: string,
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
    // The member must target the owner, or its rows can never point here.
    // Checked when every target is known without an import (a split target
    // still pending is checked by the discriminator at resolution instead).
    const targets = Association.peekPolymorphicTargets(member);
    if (targets !== undefined && !targets.includes(ownerCls))
      throw new Error(
        `"${key}" on ${of(ownerCls).name}: "${asName}" on ${of(targetCls).name} targets ` +
          `[${targets.map((cls) => of(cls).name).join(", ")}], not ${of(ownerCls).name}; ` +
          `add ${of(ownerCls).name} to its targets or drop the \`as\`.`,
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
    key: string,
    association: Association.HasMany<any> | Association.HasOne<any>,
    targetCls: any,
  ): AsRouting | undefined => {
    if (association.as === undefined) return undefined;
    const [asName, member] = asMember(ownerCls, key, association, targetCls);
    const ref = polymorphicRef(targetCls, asName, member);
    const ownerType = of(ownerCls).name;
    if (ref.layout === "columns") {
      const foreignKey =
        association.foreignKey !== undefined
          ? pickedForeignKey(targetCls, key, ownerType, association.foreignKey)
          : ref.idColumn;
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
    const cached = foreignKeys.get(association);
    if (cached !== undefined) return cached;
    const owner = of(ownerCls);
    const resolved = (column: string): string => {
      foreignKeys.set(association, column);
      return column;
    };
    if (association.foreignKey !== undefined)
      return resolved(pickedForeignKey(targetCls, key, owner.name, association.foreignKey));
    const unverified: [string, Association.BelongsTo<any>][] = [];
    for (const [targetKey, targetAssoc] of of(targetCls).associations) {
      if (targetAssoc.kind !== "belongsTo" || targetAssoc.inverse !== key)
        continue;
      const pointsAt = Association.syncTarget(targetAssoc);
      if (pointsAt === ownerCls)
        return resolved(belongsToForeignKey(targetCls, targetKey, targetAssoc));
      if (pointsAt === undefined) unverified.push([targetKey, targetAssoc]);
    }
    // One inverse whose split target has not settled: the best guess, and
    // only a guess, so it is not kept; once the target settles the next
    // read verifies it or falls through.
    if (unverified.length === 1)
      return belongsToForeignKey(targetCls, unverified[0]![0], unverified[0]![1]);
    const fallback = `${snakeCase(owner.name)}_id`;
    if (![...of(targetCls).columnNames.values()].includes(fallback)) {
      const target = of(targetCls).name;
      const param = target.charAt(0).toLowerCase();
      throw new Error(
        `"${key}" on ${owner.name}: the default foreign key "${fallback}" is not a ` +
          `declared column of ${target}; declare it, or pick the column with ` +
          `foreignKey: (${param}) => ${param}.<column>.`,
      );
    }
    return resolved(fallback);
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
        inFk: belongsToForeignKey(cls, via.in, inMember),
        inMember,
        outKey: via.out,
        outFk: belongsToForeignKey(cls, via.out, outMember),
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
    return [...meta.columnNames].map(([name, column]) => {
      const flat: ColumnInfo = { name, column, ...Column.info(meta.columns[name]!) };
      // `tags` is a getter on Info (thunk tags resolve on read); the spread
      // evaluates it, and an unresolved or absent tag leaves no key here.
      if (flat.tags === undefined) delete (flat as { tags?: unknown }).tags;
      return flat;
    });
  };
}

export default Reflect_;
