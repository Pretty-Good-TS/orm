import { Schema } from "effect";
import type Adapter from "../query/Adapter.js";
import Derived from "../query/Derived.js";
import Polymorphic from "../query/Polymorphic.js";
import Query from "../query/Query.js";
import Orm from "../Orm.js";
import Association from "./Association.js";
import type Class from "./Class.js";
import Column from "./Column.js";
import Payload_ from "./Payload.js";
import type Payload from "./Payload.js";
import Scope from "./Scope.js";
import Trait from "./Trait.js";
import type Write from "./Write.js";

// Runtime model metadata. `define(...).base()` stashes its definition under a
// symbol static; associations only exist on instances, so the model is
// instantiated once, lazily, and the result cached — by first-query time
// every statically-imported association target has settled, so direct class
// references in member initializers are safe.
namespace Reflect_ {
  export const defMeta = Symbol("orm.model.definition");

  /** What building a query throws when it reads a member whose code-split
   * target (or join model) has not been imported yet. The one failure that
   * first reflection leaves to the member's first use. */
  export class UnresolvedTarget extends Error {}

  export type Definition = {
    readonly name: string;
    readonly table: string;
    readonly columns: { readonly [prop: string]: Column.Any };
    readonly scopeDefs: Scope.AnyScopes;
    /** The `.generate` blocks in chain order (writes.md §5). */
    readonly generators: readonly Write.GenerateBlock[];
    /** The `.associations` and `.with` steps in chain order (traits.md). */
    readonly steps: readonly Step[];
    /** The `.hooks` blocks in chain order (traits.md "Hooks: a chain
     * step"), a trait's with the trait whose parameters it reads. */
    readonly hooks: readonly HookEntry[];
    /** The define base the layers extend. */
    readonly base: Class;
    /** The outermost layer `base()` returned: what a model class extends.
     * Reflection compares the class instance against an instance of this
     * to refuse an association declared in the class body. */
    readonly layered: Class;
  };

  /** One `.associations` step: a class expression over the previous layer. */
  export type Layer = (base: any) => any;
  /** One chain step that builds layers: an `.associations` factory, or a
   * `.with` application with its resolver. */
  export type Step =
    | { readonly kind: "associations"; readonly factory: Layer }
    | { readonly kind: "with"; readonly trait: Trait.AnyClass; readonly resolver: ((host: any) => object) | undefined };
  /** One `.hooks` block, with the trait whose parameters its functions
   * take as their trailing argument, when a trait declared it. */
  export type HookEntry = { readonly block: Payload.HookBlock<any, any>; readonly trait?: Trait.AnyClass };
  /** One hook as the runner calls it: the subject, the context, and a
   * trait's parameters as the trailing argument. */
  export type HookFn = (subject: any, context: unknown, params?: unknown) => unknown;

  export type Meta = {
    readonly name: string;
    readonly table: string;
    readonly columns: { readonly [prop: string]: Column.Any };
    readonly scopeDefs: Scope.AnyScopes;
    readonly generators: readonly Write.GenerateBlock[];
    /** The hook functions by name, in chain order across the `.hooks`
     * blocks (traits.md "Hooks: a chain step"). */
    readonly hooks: ReadonlyMap<Payload.HookName, readonly HookFn[]>;
    readonly associations: ReadonlyMap<string, Association.Any>;
    /** property name → database column name */
    readonly columnNames: ReadonlyMap<string, string>;
    /** database column name → property name (the reverse of
     * `columnNames`, built once, for the writers and readers that hold a
     * column name and need the property). */
    readonly propNames: ReadonlyMap<string, string>;
    /** database column name → column schema (the matcher's `columns` hook
     * speaks column names, like the rows it evaluates). */
    readonly columnsByName: { readonly [column: string]: Column.Any };
    /** Decodes a raw adapter row (snake_case keys) into property values. */
    readonly decode: (row: Adapter.Row) => { readonly [prop: string]: unknown };
    /** A record's column values keyed by database column name (matcher input). */
    readonly rowOf: (record: any) => { [column: string]: unknown };
  };

  /** The snake_case rule: the database column name for a model property
   * whose column states no name of its own. */
  export const snakeCase = (name: string): string =>
    name
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
      .toLowerCase();

  /** The database column name for one model property: the name the column
   * states (`Column.name`), else the snake_case rule. Every place that
   * turns a property into a column name goes through this or through
   * `Meta.columnNames`, which is built from it. */
  export const columnName = (prop: string, column: Column.Any | undefined): string =>
    (column === undefined ? undefined : Column.info(column).columnName) ?? snakeCase(prop);

  /** The database column name for a property of a model class: its entry
   * in `columnNames`, else the snake_case rule (a property that is not a
   * column, which the statement then names as written). */
  export const columnOf = (cls: any, prop: string): string =>
    of(cls).columnNames.get(prop) ?? snakeCase(prop);

  const cache = new WeakMap<object, Meta>();

  // Reflection builds one throwaway instance to read its association
  // members. While it is being built, `Base`'s constructor (Define.ts)
  // gives the instance column properties that echo their own names, so an
  // own-model picker (`foreignKey: () => this.userId`) captured by a field
  // initializer reads a key, not a value, when reflection calls it.
  let echoDepth = 0;
  export const echoing = (): boolean => echoDepth > 0;
  // The window in which an `.associations` step's field initializers run.
  // They run for the reflection instance only: a record's construction
  // skips the step class altogether (Define.ts `layerOf`). In the window a
  // model's relation-starting statics record the chain for
  // `Association.hasOne` to replay later, and its other statics refuse
  // (RelationState.ts, Define.ts).
  //
  // One module-level flag, safe because construction is synchronous: it
  // is set and restored around one `super()` call, with the restore in a
  // `finally`, so no `await` can run between the two and a throwing
  // initializer leaves it as it was. A reflection nested inside the
  // window saves the flag, clears it and restores it (`collect`).
  let stepFlag = false;
  export const inStep = (): boolean => stepFlag;
  export const enterStep = (): boolean => {
    const previous = stepFlag;
    stepFlag = true;
    return previous;
  };
  /** Sets the window aside for a construction of its own. */
  export const suspendStep = (): boolean => {
    const previous = stepFlag;
    stepFlag = false;
    return previous;
  };
  export const leaveStep = (previous: boolean): void => {
    stepFlag = previous;
  };
  /** The selectors' argument: every key echoes itself. */
  export const keyEcho: any = new Proxy({}, { get: (_target, key) => key });

  export const of = (cls: any): Meta => {
    const cached = cache.get(cls);
    if (cached) {
      verifySettled(cls, cached);
      return cached;
    }
    const definition: Definition | undefined = cls?.[defMeta];
    if (!definition)
      throw new Error(
        `${cls?.name ?? String(cls)} is not a model class (it has no Model.define(...) metadata).`,
      );
    const associations = new Map<string, Association.Any>();
    const columnNames = new Map(
      Object.entries(definition.columns).map(([prop, column]) => [prop, columnName(prop, column)]),
    );
    const propNames = new Map<string, string>();
    for (const [prop, column] of columnNames) {
      const taken = propNames.get(column);
      if (taken !== undefined)
        throw new Error(
          `Model ${definition.name}: properties "${taken}" and "${prop}" both map to ` +
            `the column "${column}". State a different column name on one of them ` +
            `with Column.name(...).`,
        );
      propNames.set(column, prop);
    }
    const declaredByName: { readonly [column: string]: Column.Any } = Object.fromEntries(
      Object.entries(definition.columns).map(([prop, column]) => [
        columnNames.get(prop)!,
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
      generators: definition.generators,
      hooks: hooksByName(cls, definition.hooks),
      associations,
      columnNames,
      propNames,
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
    // Nothing reflects while the instance is built: a query written as a
    // hasOne target is recorded there and replayed on use, so every model
    // it reads has finished collecting its members by then.
    collect(cls, definition, associations);
    cache.set(cls, meta);
    // After caching, so the cross-model lookups below can re-enter `of`
    // on mutual topologies without cycling.
    verifyAssociationTags(cls, meta);
    // Every applied trait's parameter cell is forced here, then its fields
    // detected (an initializer may read `super.params`): a resolver may
    // query the host, which reflects, so this follows the caching too.
    for (const trait of Trait.applied(cls)) {
      Trait.force(cls, trait);
      Trait.construct(trait, {}, cls, definition.name);
    }
    return meta;
  };

  /** Names a column or an association may not take: each would shadow a
   * record member (the write verbs, `include`, `lock`, `on`, `toJSON`), a polymorphic
   * member's `is(Target)`, or the draft's `patch` (writes.md §2). Hooks are
   * chain blocks, discovered by nothing, so their names are free. */
  export const reservedMemberNames: ReadonlySet<string> = new Set<string>([
    "update",
    "delete",
    "include",
    "lock",
    "on",
    "toJSON",
    "patch",
    "is",
  ]);

  /** Builds the one throwaway instance and reads its association members
   * into `associations`. */
  const collect = (cls: any, definition: Definition, associations: Map<string, Association.Any>): void => {
    let instance: any;
    // A construction of its own: whatever window the caller is in is
    // set aside until this instance is built.
    const outer = suspendStep();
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
      leaveStep(outer);
    }
    for (const [key, value] of Object.entries(instance))
      if (Association.is(value)) {
        if (reservedMemberNames.has(key))
          throw new Error(
            `Association "${key}" on model ${definition.name} collides with a built-in record ` +
              `member and would silently shadow it; rename the association.`,
          );
        associations.set(key, value);
      }
    verifyLayers(cls, definition, instance);
  };

  // Each `.associations` layer's wrapper (Define.ts) records, under
  // reflection, the instance's own entries as that layer left them, one
  // snapshot per layer in chain order.
  const snapshots = new WeakMap<object, Map<string, unknown>[]>();
  /** The layers a `.with` built (Define.ts marks them): they carry a
   * trait body's members, which the one-home rule does not concern. */
  export const traitLayers = new WeakSet<object>();
  export const snapshot = (instance: object): void => {
    const list = snapshots.get(instance) ?? [];
    list.push(new Map(Object.entries(instance)));
    snapshots.set(instance, list);
  };

  // The `.associations` steps are the one home for associations and hold
  // nothing else (traits.md "`.associations`: the one home"). The rules
  // are checked here, at first reflection, because a type-level check of
  // the step's members would read their types during base resolution and
  // cycle on two models naming each other in their steps. A layer
  // prototype member other than `constructor`, or an own property a
  // layer defined that is neither a column echo nor an association, is a
  // body member written in the wrong place; a key whose value a later
  // layer replaced is declared twice (the compiler refuses the common
  // case as TS2416, this catches a cast around it); an association on
  // the class instance that the outermost layer did not define, or whose
  // value the class body replaced, is a body association.
  const verifyLayers = (cls: any, definition: Definition, instance: any): void => {
    const home =
      `is declared in an .associations step but is not an association; ` +
      `methods, fields and accessors belong in the class body, after .base().`;
    // A trait's layer carries the trait body's members by design; only the
    // `.associations` steps' classes are held to the one-home rule.
    for (
      let proto = definition.layered.prototype;
      proto !== definition.base.prototype;
      proto = Object.getPrototypeOf(proto)
    ) {
      if (traitLayers.has(proto.constructor)) continue;
      for (const key of Reflect.ownKeys(proto))
        if (key !== "constructor")
          throw new Error(`"${String(key)}" on model ${definition.name} ${home}`);
    }
    // Statics the step's class expressions declared, likewise.
    for (let ctor = definition.layered; ctor !== definition.base; ctor = Object.getPrototypeOf(ctor)) {
      if (traitLayers.has(ctor)) continue;
      for (const key of Reflect.ownKeys(ctor))
        if (!layerStatics.has(key))
          throw new Error(`static "${String(key)}" on model ${definition.name} ${home}`);
    }
    // A host static named like a copied trait static (traits.md
    // "Collisions", statics host versus trait): the compiler cannot see a
    // mapped static side, so both are named here.
    for (let ctor = definition.layered; ctor !== definition.base; ctor = Object.getPrototypeOf(ctor)) {
      if (!traitLayers.has(ctor)) continue;
      for (const key of Reflect.ownKeys(ctor))
        if (!layerStatics.has(key) && Object.hasOwn(cls, key))
          throw new Error(
            `static "${String(key)}" on model ${definition.name} is also declared by an applied trait; ` +
              `a host static cannot shadow a trait's (rename one, or call the trait's through the class).`,
          );
    }
    const layers = snapshots.get(instance) ?? [];
    snapshots.delete(instance);
    for (let index = 1; index < layers.length; index += 1)
      for (const [key, value] of layers[index - 1]!)
        if (layers[index]!.get(key) !== value)
          throw new Error(
            `Association "${key}" on model ${definition.name} is declared twice ` +
              `across .associations steps; a member has one declaration.`,
          );
    const last = layers[layers.length - 1] ?? new Map<string, unknown>();
    for (const [key, value] of last)
      if (!Object.hasOwn(definition.columns, key) && !Association.is(value))
        throw new Error(`"${key}" on model ${definition.name} ${home}`);
    for (const [key, value] of Object.entries(instance))
      if (Association.is(value) && last.get(key) !== value)
        throw new Error(
          `Association "${key}" on model ${definition.name} is declared in the ` +
            `class body; associations are declared in the .associations chain ` +
            `step so scopes can see them.`,
        );
  };
  /** The own statics every class expression carries. */
  const layerStatics: ReadonlySet<PropertyKey> = new Set<PropertyKey>(["length", "name", "prototype"]);

  export const scopeDefs = (cls: any): Scope.AnyScopes => of(cls).scopeDefs;

  /** The model's `.generate` blocks in chain order, for tooling
   * (`Model.generators`). */
  export const generators = (cls: any): readonly Write.GenerateBlock[] => of(cls).generators;

  const hooksByName = (cls: any, entries: readonly HookEntry[]): ReadonlyMap<Payload.HookName, readonly HookFn[]> => {
    const byName = new Map<Payload.HookName, HookFn[]>();
    // a block reached twice (a trait applied directly and through a
    // composing trait) runs once
    const seen = new Set<unknown>();
    for (const { block, trait } of entries) {
      if (seen.has(block)) continue;
      seen.add(block);
      for (const name of Payload_.hookNames) {
        const fn = (block as { readonly [name: string]: unknown })[name];
        if (typeof fn !== "function") continue;
        const list = byName.get(name) ?? [];
        // a trait's function takes the trait's parameters at this model third
        list.push(
          trait === undefined
            ? (fn as HookFn)
            : (subject, context) => (fn as HookFn)(subject, context, Trait.force(cls, trait)),
        );
        byName.set(name, list);
      }
    }
    return byName;
  };
  /** The hooks a model declares (the names with at least one block), for
   * tooling (`Model.hooks`). */
  export const hooks = (cls: any): ReadonlySet<Payload.HookName> => new Set(of(cls).hooks.keys());
  /** The functions behind one hook name, in chain order. */
  export const hooksOf = (cls: any, name: Payload.HookName): readonly HookFn[] => of(cls).hooks.get(name) ?? [];

  /** Whether a singular member must find a row (writes.md §7), the runtime
   * twin of `Association.IsRequired`: a belongsTo from its foreign-key
   * column's nullability, a polymorphic member from its reference
   * columns' (the id column of the columns layout, the ref column
   * otherwise), a hasOne from its declaration. Plural members never. */
  export const required = (cls: any, key: string, association: Association.Any): boolean => {
    switch (association.kind) {
      case "hasOne":
      case "hasOneThrough":
        return association.required === true;
      case "belongsTo":
        return !Column.isNullable(
          of(cls).columnsByName[belongsToForeignKey(cls, key, association)]!,
        );
      case "polymorphicBelongsTo": {
        const ref = polymorphicRef(cls, key, association);
        return !Column.isNullable(
          of(cls).columnsByName[ref.layout === "columns" ? ref.idColumn : ref.column]!,
        );
      }
      default:
        return false;
    }
  };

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

  /** The value-type rule at runtime (`Column.foreignKey`, 2026-10-24): a
   * foreign key holds its target's id, so the column's constructor (its
   * kind, `Int64` by its mode: what the type compares as the kind brand
   * plus the decoded value) must be the target's id constructor. Checked
   * here as well as in the type because the type cannot see a code-split
   * target. A target without an id column, or an unkinded column,
   * compares nothing. The disagreement, for the refusal, or undefined. */
  const idConstructorDisagreement = (
    column: Column.Any,
    target: any,
  ): { readonly declared: string; readonly expected: string; readonly target: string } | undefined => {
    const targetId = of(target).columns["id"];
    if (targetId === undefined) return undefined;
    const declared = Column.constructorOf(column);
    const expected = Column.constructorOf(targetId);
    if (declared === undefined || expected === undefined || declared === expected) return undefined;
    return { declared, expected, target: of(target).name };
  };

  /** Cross-checks declared identity tags (Column.foreignKey) against association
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
  /** The belongsTo keys whose checks could not run at first reflection
   * because a code-split target had not settled. Re-checked on every later
   * reflection until each settles, so a declaration against a split
   * target is refused on the first load or write after the import lands
   * instead of never. (A polymorphic member's checks run at resolution,
   * `polymorphicTargets`, which every load, `ref` read and write awaits.) */
  const pendingChecks = new WeakMap<object, Set<string>>();
  const verifying = new WeakSet<object>();
  const verifySettled = (cls: any, meta: Meta): void => {
    const pending = pendingChecks.get(cls);
    if (pending === undefined || pending.size === 0 || verifying.has(cls)) return;
    verifying.add(cls);
    try {
      for (const key of [...pending]) {
        const association = meta.associations.get(key)! as Association.BelongsTo<any>;
        const target = Association.peekTarget(association);
        if (target === undefined) continue;
        // settled only once the check passes: a refused declaration keeps
        // refusing on every reflection, as a static one does
        checkBelongsTo(cls, meta, key, association, target);
        pending.delete(key);
      }
    } finally {
      verifying.delete(cls);
    }
  };
  const deferCheck = (cls: any, key: string): void => {
    let pending = pendingChecks.get(cls);
    if (pending === undefined) pendingChecks.set(cls, (pending = new Set()));
    pending.add(key);
  };

  /** A belongsTo's checks against its (settled) target: the key column's
   * tags agree with the target's id tags, and its constructor is the
   * target's id constructor (the value-type rule). */
  const checkBelongsTo = (cls: any, meta: Meta, key: string, association: Association.BelongsTo<any>, target: any): void => {
    const agree = (a: readonly string[], b: readonly string[]) =>
      a.length === 0 || b.length === 0 || a.some((tag) => b.includes(tag));
    const fkColumn = belongsToForeignKey(cls, key, association);
    const fkTags = tagsByColumn(cls, fkColumn);
    if (!agree(fkTags, idTags(target))) refused(key, fkColumn, fkTags, idTags(target), meta.name);
    const fkProp = meta.propNames.get(fkColumn)!;
    const disagreement = idConstructorDisagreement(meta.columns[fkProp]!, target);
    if (disagreement !== undefined)
      throw new Error(
        `"${key}" on ${meta.name}: the foreign-key column "${fkProp}" is a ${disagreement.declared} column ` +
          `but ${disagreement.target}'s id is a ${disagreement.expected} column; a foreign key holds its ` +
          `target's id, so declare the column with ${disagreement.target}'s id constructor.`,
      );
  };

  const refused = (
    key: string,
    fkColumn: string,
    fkTags: readonly string[],
    targetIdTags: readonly string[],
    fkHolder: string,
  ): never => {
    throw new Error(
      `Association "${key}" on ${fkHolder}: foreign-key column ` +
        `"${fkColumn}" on ${fkHolder} is tagged ` +
        `[${fkTags.join(", ")}], which does not include the target id ` +
        `tag [${targetIdTags.join(", ")}]. The Column.foreignKey at the ` +
        `foreign-key declaration is wrong or stale.`,
    );
  };

  const verifyAssociationTags = (cls: any, meta: Meta): void => {
    for (const [key, association] of meta.associations) {
      // A polymorphic member binds to its declared columns here, so a
      // mis-declaration (both conventions, neither, a plain column as the
      // ref) is refused at reflection, before any query touches it; its
      // target checks run at resolution.
      if (association.kind === "polymorphicBelongsTo") {
        const binding = bindPolymorphic(cls, key, association);
        // The delimited layout's target names, when the targets are known
        // without an import; split targets are checked at resolution.
        const targets = Association.peekPolymorphicTargets(association);
        if (binding.layout === "delimited" && targets !== undefined)
          checkDelimitedNames(meta.name, key, binding, targets);
        continue;
      }
      if (association.kind === "belongsTo") {
        const target = Association.peekTarget(association);
        if (target === undefined) {
          deferCheck(cls, key);
          continue;
        }
        checkBelongsTo(cls, meta, key, association, target);
      } else if (association.kind === "hasMany" || association.kind === "hasOne") {
        // A has side names its inverse; the named member is checked by name
        // here (exists, is a belongsTo or polymorphic belongsTo, points at
        // this model when its targets are known), so a stale or missing
        // inverse is loud at first reflection. The key's tags are the
        // member's own, verified when the target reflects.
        const target = Association.peekTarget(association);
        if (target === undefined) continue;
        inverseMember(cls, key, association, target);
        // A relation target is built here once, so a target that breaks
        // the rules is loud at first reflection. This model is cached by
        // now, so a target that reads back into it (or into itself)
        // resolves. A target whose own callbacks read a path through a
        // member that is still code-split cannot be built yet: that is
        // left to the member's first use, which says so.
        try {
          relationTarget(cls, key, association);
        } catch (error) {
          if (!(error instanceof UnresolvedTarget)) throw error;
        }
      }
    }
  };

  // ------------------------- foreign keys --------------------------------

  /** A picked foreign key: the picker runs against the keys-echo proxy
   * (an own-side picker reads the reflection instance it captured as
   * `this`), yields a property name, and the holder must declare it. */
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
  export type PolymorphicBinding =
    | { readonly layout: "columns"; readonly typeProp: string; readonly idProp: string }
    | { readonly layout: "json"; readonly prop: string }
    | { readonly layout: "delimited"; readonly prop: string; readonly delimiter: string | undefined };
  /** The owner's property names a polymorphic member's reference rides
   * (the pair, or the single column): what a write through them must
   * check against the targets first. */
  export const polymorphicProps = (
    ownerCls: any,
    key: string,
    association: Association.PolymorphicBelongsTo<any>,
  ): readonly string[] => {
    const binding = bindPolymorphic(ownerCls, key, association);
    return binding.layout === "columns" ? [binding.typeProp, binding.idProp] : [binding.prop];
  };
  const polymorphicBindings = new WeakMap<
    Association.PolymorphicBelongsTo<any>,
    PolymorphicBinding
  >();

  /** Binds a polymorphic member to the OWNER's declared columns
   * (renamable-references.md): the pickers when given, else the convention
   * `<member>Type` + `<member>Id` or `<member>Ref` among the declared
   * properties; both found, or neither, is refused by name. The columns
   * must be the presets (foreign-key-list decision 4): the type column a
   * `Column.PolymorphicRef.discriminator` (checked here; the id column's
   * tags are checked at resolution, `polymorphicTargets`, since a split
   * target's name is unknown before then), a single column a `delimited`
   * or `json` preset, whose kind says the layout. Runs at first reflection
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
            `(Column.PolymorphicRef.delimited(targets) or .json(targets)); a reference column declares its layout.`,
        );
      return info.polymorphicRef === "json"
        ? { layout: "json", prop }
        : { layout: "delimited", prop, delimiter: info.delimiter };
    };
    const pair = (typeProp: string, idProp: string): PolymorphicBinding => {
      if (Column.info(meta.columns[typeProp]!).polymorphicTargets === undefined) {
        const known = Association.peekPolymorphicTargets(association);
        const targets = known === undefined ? "..." : known.map((cls) => of(cls).name).join(", ");
        throw new Error(
          `"${key}" on ${meta.name}: the type column "${typeProp}" is not a Column.PolymorphicRef.discriminator; ` +
            `declare it with Column.PolymorphicRef.discriminator(() => [${targets}]) or the columns spread.`,
        );
      }
      return { layout: "columns", typeProp, idProp };
    };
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

  /** The delimiter a delimited binding uses now: the column's own, else
   * the configured default, else ":". */
  const delimiterOf = (binding: Extract<PolymorphicBinding, { layout: "delimited" }>): string =>
    binding.delimiter ?? Orm.config.polymorphic?.delimiter ?? ":";

  /** The delimited layout stores `<model name><delimiter><id>` and reads it
   * back by splitting on the FIRST delimiter (Polymorphic.read), so a
   * target whose model name contains the delimiter (`Booking::BookableTemplate`
   * under ":") would be read back as another type. Refused by name, with
   * the model, the member and the delimiter. The columns and json layouts
   * store the name whole and accept any name. */
  const checkDelimitedNames = (
    ownerName: string,
    key: string,
    binding: Extract<PolymorphicBinding, { layout: "delimited" }>,
    targets: readonly unknown[],
  ): void => {
    const delimiter = delimiterOf(binding);
    if (delimiter.length === 0)
      throw new Error(
        `"${key}" on ${ownerName}: the delimited reference column "${binding.prop}" has an empty ` +
          `delimiter; declare a non-empty one (Column.PolymorphicRef.delimited.delimiter("|") or ` +
          `Orm.configure({ polymorphic: { delimiter } })).`,
      );
    for (const target of targets) {
      const name = (target as { readonly modelName?: unknown }).modelName;
      // The first delimiter in "<name><delimiter>" must be the one appended:
      // this also catches a name ending in the start of a self-overlapping
      // delimiter ("Foo:" under "::" stores "Foo:::7", read as "Foo").
      if (typeof name === "string" && (name + delimiter).indexOf(delimiter) !== name.length)
        throw new Error(
          `"${key}" on ${ownerName}: the target model "${name}" contains the delimiter ` +
            `"${delimiter}" of the delimited reference column "${binding.prop}". The column stores ` +
            `"<model name>${delimiter}<id>" and splits on the first "${delimiter}", so this model's ` +
            `references would be read back as another type. Declare a delimiter the name does not ` +
            `contain (Column.PolymorphicRef.delimited.delimiter("|")), or use the columns or json layout.`,
        );
    }
  };

  /** The delimiters each delimited member's target names were checked
   * against in `polymorphicRef`. */
  const delimitersChecked = new WeakMap<Association.PolymorphicBelongsTo<any>, ReadonlySet<string>>();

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
      case "delimited": {
        // The delimiter is read per use, so the name check runs again
        // whenever it differs from the last one checked for this member
        // (a delimiter configured after first reflection).
        const delimiter = delimiterOf(binding);
        const checked = delimitersChecked.get(association);
        if (checked === undefined || !checked.has(delimiter)) {
          const targets = Association.peekPolymorphicTargets(association);
          if (targets !== undefined) {
            checkDelimitedNames(of(ownerCls).name, key, binding, targets);
            delimitersChecked.set(association, new Set(checked).add(delimiter));
          }
        }
        return { layout: "delimited", column: column(binding.prop), delimiter };
      }
    }
  };

  const polymorphicTargetLists = new WeakMap<
    Association.PolymorphicBelongsTo<any>,
    Promise<readonly Class[]>
  >();
  const polymorphicTargetsChecked = new WeakMap<Association.PolymorphicBelongsTo<any>, readonly Class[]>();

  /** The checks every resolution of a polymorphic member runs, once its
   * inputs are known: the declaring column's targets (the discriminator's
   * or the single preset's) must be exactly the member's, the pair's id
   * column must carry every target's tag, and the pair's id column must be
   * declared with every target's id constructor (the value-type rule).
   * Refused by name with the cure. */
  const checkPolymorphicColumns = (
    ownerCls: any,
    key: string,
    binding: PolymorphicBinding,
    targets: readonly Class[],
    declared: readonly Class[],
    idTags: readonly string[] | undefined,
  ): void => {
    const meta = of(ownerCls);
    if (binding.layout === "delimited") checkDelimitedNames(meta.name, key, binding, targets);
    // `is` on the loaded member is `member.is(Target)`, so a target's own
    // method or getter of that name could not be called through it.
    const shadowed = targets.find((cls) => "is" in (cls as { readonly prototype: object }).prototype);
    if (shadowed !== undefined)
      throw new Error(
        `"${key}" on ${meta.name}: ${of(shadowed).name} has a method or getter named "is", which ` +
          `${key}.is(Target) would hide on a loaded record; rename it on ${of(shadowed).name}.`,
      );
    const prop = binding.layout === "columns" ? binding.typeProp : binding.prop;
    const column = binding.layout === "columns" ? "discriminator" : "reference";
    const names = declared.map((cls) => of(cls).name);
    const targetNames = targets.map((cls) => of(cls).name);
    const twice = names.find((name, index) => names.indexOf(name) !== index);
    if (twice !== undefined)
      throw new Error(
        `"${key}" on ${meta.name}: the ${column} column "${prop}" names ${twice} twice; list each target once.`,
      );
    // Distinct names of the same count, each among the targets: the two
    // lists are the same set (the member's own list is distinct by construction).
    const same =
      names.length === targetNames.length && names.every((name) => targetNames.includes(name));
    if (!same)
      throw new Error(
        `"${key}" on ${meta.name}: the ${column} column "${prop}" names ` +
          `[${names.join(", ")}] but the association targets [${targetNames.join(", ")}]; ` +
          `the two lists must agree.`,
      );
    if (binding.layout === "columns" && idTags !== undefined) {
      const expected = targetNames.map((name) => `${name}.id`);
      if (expected.some((tag) => !idTags.includes(tag)))
        throw new Error(
          `"${key}" on ${meta.name}: the id column "${binding.idProp}" is ` +
            (idTags.length === 0 ? `untagged, so it` : `tagged [${idTags.join(", ")}], which`) +
            ` does not include every target's tag [${expected.join(", ")}]; tag it with the list form, ` +
            `Column.Int32.pipe(Column.foreignKey(() => [${targetNames.join(", ")}])), or use the columns spread.`,
        );
      for (const target of targets) {
        const disagreement = idConstructorDisagreement(meta.columns[binding.idProp]!, target);
        if (disagreement !== undefined)
          throw new Error(
            `"${key}" on ${meta.name}: the id column "${binding.idProp}" is a ${disagreement.declared} column ` +
              `but ${disagreement.target}'s id is a ${disagreement.expected} column; a foreign key holds its ` +
              `target's id, so declare the column with ${disagreement.target}'s id constructor ` +
              `(every target's id must share it).`,
          );
      }
    }
  };

  /** The member's resolved target classes, checked against the reference
   * columns' own declarations: the discriminator's or the single preset's
   * targets must be exactly the member's (`Model.self` standing for the
   * owner), and the pair's id column must carry every target's tag (the
   * list form of `Column.foreignKey`; a stacked extra tag is fine).
   * Validation happens here, at resolution, because a split target's name
   * is unknown at define time. */
  export const polymorphicTargets = (
    ownerCls: any,
    key: string,
    association: Association.PolymorphicBelongsTo<any>,
  ): Promise<readonly Class[]> => {
    const cached = polymorphicTargetLists.get(association);
    if (cached !== undefined) return cached;
    const promise = (async () => {
      const targets = await Association.resolvePolymorphicTargets(association);
      const binding = bindPolymorphic(ownerCls, key, association);
      const meta = of(ownerCls);
      // The column that declares the targets: the pair's discriminator,
      // or the single preset column (every reference column is a preset,
      // so the thunk is always there).
      const prop = binding.layout === "columns" ? binding.typeProp : binding.prop;
      const info = Column.info(meta.columns[prop]!);
      const declared = await Association.resolveDeclaredTargets(info.polymorphicTargets!, ownerCls);
      const idTags =
        binding.layout === "columns" ? await Column.settledTags(meta.columns[binding.idProp]!) : undefined;
      checkPolymorphicColumns(ownerCls, key, binding, targets, declared, idTags);
      polymorphicTargetsChecked.set(association, targets);
      return targets;
    })();
    polymorphicTargetLists.set(association, promise);
    promise.catch(() => polymorphicTargetLists.delete(association));
    return promise;
  };

  /** The member's checked targets without waiting: what `polymorphicTargets`
   * settled to, or the same checks run now when every input is known
   * without starting an import (class references or settled split
   * imports on both the member and its columns, settled tags); undefined
   * while anything is pending. For a synchronous reader (`ref`). */
  export const peekPolymorphicTargets = (
    ownerCls: any,
    key: string,
    association: Association.PolymorphicBelongsTo<any>,
  ): readonly Class[] | undefined => {
    const checked = polymorphicTargetsChecked.get(association);
    if (checked !== undefined) return checked;
    const targets = Association.peekPolymorphicTargets(association);
    if (targets === undefined) return undefined;
    const binding = bindPolymorphic(ownerCls, key, association);
    const meta = of(ownerCls);
    const prop = binding.layout === "columns" ? binding.typeProp : binding.prop;
    const info = Column.info(meta.columns[prop]!);
    const declared = Association.peekDeclaredTargets(info.polymorphicTargets!, ownerCls);
    if (declared === undefined) return undefined;
    const idTags = binding.layout === "columns" ? Column.peekTags(meta.columns[binding.idProp]!) : undefined;
    if (binding.layout === "columns" && idTags === undefined) return undefined;
    checkPolymorphicColumns(ownerCls, key, binding, targets, declared, idTags);
    polymorphicTargetsChecked.set(association, targets);
    return targets;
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

  /** The association members whose routing columns a change set touches
   * (writes.md §1), by member key: a belongsTo whose foreign key is in
   * `columns` (database names), a polymorphic member whose reference
   * columns are. Has-side members route through the child and are never
   * here. The runtime twin of `Payload.RoutedMembers`. */
  export const routedMembers = (cls: any, columns: ReadonlySet<string>): ReadonlySet<string> => {
    const out = new Set<string>();
    for (const [key, association] of of(cls).associations) {
      if (association.kind === "belongsTo") {
        if (columns.has(belongsToForeignKey(cls, key, association))) out.add(key);
      } else if (association.kind === "polymorphicBelongsTo") {
        const ref = polymorphicRef(cls, key, association);
        const routing = ref.layout === "columns" ? [ref.typeColumn, ref.idColumn] : [ref.column];
        if (routing.some((column) => columns.has(column))) out.add(key);
      }
    }
    return out;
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

  // ------------------------- relation targets ---------------------------

  /** What a hasOne whose target is a relation reads
   * (has-one-relation-target.md): the conditions that say which of the
   * parent's rows belong to the member, and, when the relation is
   * ordered, the order that says which of them is first. */
  export type RelationTarget = {
    readonly conditions: readonly Query.Condition[];
    /** Present when the relation carries an order: the member is the
     * first row under it. Every entry states its NULL placement and the
     * list ends in `id`, so the same row is first on every dialect and
     * in memory. */
    readonly first?: { readonly order: readonly Query.OrderEntry<Query.LocalOperand>[] };
    /** On a hasMany whose relation carries an order (ordered-has-many.md):
     * the order of the member's array, built by the same rule. */
    readonly order?: readonly Query.OrderEntry<Query.LocalOperand>[];
  };

  /** An order entry over `model`'s rows with its NULL placement written out,
   * for an order that defines a value (the row a hasOne picks, the array a
   * `pluck` gives): `"last"` when none was written, in both directions, so
   * the value is the same on every dialect. A column the model declares
   * non-nullable has no NULL to place: the entry carries no placement, so an
   * ordinary index serves the order (`ORDER BY x DESC NULLS LAST` does not
   * use one, even over a NOT NULL column). */
  export const placed = <O extends Query.StatementOperand>(
    model: any,
    { nulls, ...entry }: Query.OrderEntry<O>,
  ): Query.OrderEntry<O> => {
    const name = Query.Operand.columnName(entry.operand);
    const column = name === undefined ? undefined : of(model).columnsByName[name];
    return column !== undefined && !Column.isNullable(column)
      ? entry
      : { ...entry, nulls: nulls ?? "last" };
  };

  /** A hasOne's relation target, undefined when its target is a model
   * class. The target must be known (a relation written in place, or a
   * split import that has settled): every caller holds the resolved
   * target class. The relation is BUILT AT EACH CALL from the member's
   * recipe (`Association.relationOf`), never kept: a scope body or a
   * `where` in the target that reads changing state (the clock) is
   * evaluated when the member is used, as the same scope called on a
   * relation is. The rules are checked on each build, and once at first
   * reflection when the target is known by then: a `limit`, an `offset`,
   * an include tree, a bound adapter and an order entry over an
   * association value are each refused by name.
   *
   * The order as the member uses it: each entry's NULLs are `placed` (a
   * row with a value is first before a row without one, in both
   * directions, on every dialect), and `id` ascending is appended
   * as the tie-break unless some entry already is the bare `id` column
   * (rows cannot tie beyond `id`, so nothing after it could matter). */
  export const relationTarget = (ownerCls: any, key: string, association: Association.Any): RelationTarget | undefined => {
    if ((association.kind !== "hasOne" && association.kind !== "hasMany") || !association.relation) return undefined;
    const relation = Association.relationOf(association);
    const owner = of(ownerCls).name;
    if (relation === undefined)
      throw new UnresolvedTarget(
        `"${key}" on ${owner}: the association's code-split target has not resolved yet; ` +
          `await any query touching it once, then use the member.`,
      );
    const refuse = (what: string): never => {
      throw new Error(
        `"${key}" on ${owner}: the ${association.kind} target ${what}. A relation as a ${association.kind} target ` +
          `takes scope calls, where and order, and nothing else.`,
      );
    };
    if (relation.limit !== undefined) refuse("carries a limit");
    if (relation.offset !== undefined) refuse("carries an offset");
    if (relation.lock !== undefined) refuse("carries a lock (lock the member's rows with a query of their own)");
    if (globalThis.Reflect.ownKeys(relation.includes).length > 0)
      refuse("carries includes or annotations (load beneath the member through the include tree)");
    if (relation.adapter !== undefined) refuse("is bound to an adapter with .on(...) (the member runs on the parent's adapter)");
    // The descriptor's `first` is read off the chain's method names at
    // the declaration; the writes and the anchor go by it. The code-split
    // form cannot see an order set inside a custom static of the target
    // (`Version.newestDrafts()`), so a disagreement is refused here, by
    // name, rather than leave a first-row member that takes writes.
    if (association.kind === "hasOne" && relation.order.length > 0 !== association.first)
      refuse(
        "sets its order where the declaration cannot see it (inside a static of the target); " +
          "write the order call in the target itself, Target.scope().order(...)",
      );
    if (relation.order.length === 0) return { conditions: relation.conditions };
    const order: Query.OrderEntry<Query.LocalOperand>[] = relation.order.map((entry) => {
      if (Query.Operand.hasScalar(entry.operand))
        return refuse(
          "is ordered by an association value (an aggregate or a path through another member); " +
            "its order reads the target's own columns",
        );
      return placed(relation.model, entry as Query.OrderEntry<Query.LocalOperand>);
    });
    if (!order.some((entry) => Query.Operand.columnName(entry.operand) === "id"))
      order.push({ operand: { column: "id" }, direction: "asc" });
    // a hasOne is the first row under the order; a hasMany's array is in it
    return association.kind === "hasOne"
      ? { conditions: relation.conditions, first: { order } }
      : { conditions: relation.conditions, order };
  };

  /** The member a has side named as its inverse, on the (already resolved)
   * target class: the belongsTo or polymorphic belongsTo whose key routes
   * the has side's rows. Refused by name when none was declared, when the
   * name is not an association member, when the member is of another kind,
   * when a belongsTo targets another class, or when a polymorphic member
   * does not list the owner among its targets. The target checks run only
   * when the target is known without an import (`peekTarget`,
   * `peekPolymorphicTargets`); a split target still pending is checked on
   * the next read after it settles, and the discriminator catches a
   * polymorphic mismatch at resolution. Never guessed, never scanned. */
  const inverseMembers = new WeakMap<
    object,
    [string, Association.BelongsTo<any> | Association.PolymorphicBelongsTo<any>]
  >();
  export const inverseMember = (
    ownerCls: any,
    key: string,
    association: Association.HasMany<any> | Association.HasOne<any>,
    targetCls: any,
  ): [string, Association.BelongsTo<any> | Association.PolymorphicBelongsTo<any>] => {
    // Memoized per descriptor once the inverse's target is known: the
    // checks below ran once and cannot change; while a split target is in
    // flight every read re-checks, so a target settling elsewhere is
    // refused on the next read.
    const cached = inverseMembers.get(association);
    if (cached !== undefined) return cached;
    const resolved = resolveInverseMember(ownerCls, key, association, targetCls);
    if (inverseSettled(resolved[1])) inverseMembers.set(association, resolved);
    return resolved;
  };
  const resolveInverseMember = (
    ownerCls: any,
    key: string,
    association: Association.HasMany<any> | Association.HasOne<any>,
    targetCls: any,
  ): [string, Association.BelongsTo<any> | Association.PolymorphicBelongsTo<any>] => {
    const owner = of(ownerCls).name;
    const target = of(targetCls);
    const name = association.inverse;
    if (typeof name !== "string") {
      const param = target.name.charAt(0).toLowerCase();
      throw new Error(
        `"${key}" on ${owner}: a ${association.kind} names the belongsTo or polymorphic ` +
          `member on ${target.name} that points back, { inverse: (${param}) => ${param}.<member> }; ` +
          `none was declared.`,
      );
    }
    const member = target.associations.get(name);
    if (member === undefined)
      throw new Error(
        `"${key}" on ${owner}: inverse names "${name}", which is not an association member of ${target.name}.`,
      );
    if (member.kind !== "belongsTo" && member.kind !== "polymorphicBelongsTo")
      throw new Error(
        `"${key}" on ${owner}: inverse names "${name}" on ${target.name}, which is a ${member.kind}, ` +
          `not a belongsTo or polymorphic belongsTo.`,
      );
    if (member.kind === "belongsTo") {
      const pointsAt = Association.peekTarget(member);
      if (pointsAt !== undefined && pointsAt !== ownerCls)
        throw new Error(
          `"${key}" on ${owner}: "${name}" on ${target.name} targets ${of(pointsAt).name}, not ${owner}.`,
        );
    } else {
      const targets = Association.peekPolymorphicTargets(member);
      if (targets !== undefined && !targets.includes(ownerCls))
        throw new Error(
          `"${key}" on ${owner}: "${name}" on ${target.name} targets ` +
            `[${targets.map((cls) => of(cls).name).join(", ")}], not ${owner}; ` +
            `add ${owner} to its targets or name another member.`,
        );
    }
    return [name, member];
  };

  /** Whether the named inverse's target is known: the memo guard for the
   * has side's routing, so nothing is kept while a split target is still
   * in flight (it may settle elsewhere, and the next read must see it). */
  const inverseSettled = (member: Association.BelongsTo<any> | Association.PolymorphicBelongsTo<any>): boolean =>
    member.kind === "belongsTo"
      ? Association.peekTarget(member) !== undefined
      : Association.peekPolymorphicTargets(member) !== undefined;

  /** Everything a has side riding a POLYMORPHIC inverse needs to locate
   * its rows, resolved against the member's storage layout. Undefined
   * when the named inverse is a plain belongsTo. */
  export type PolymorphicRouting = {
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

  export const polymorphicRouting = (
    ownerCls: any,
    key: string,
    association: Association.HasMany<any> | Association.HasOne<any>,
    targetCls: any,
  ): PolymorphicRouting | undefined => {
    const [name, member] = inverseMember(ownerCls, key, association, targetCls);
    if (member.kind !== "polymorphicBelongsTo") return undefined;
    const ref = polymorphicRef(targetCls, name, member);
    const ownerType = of(ownerCls).name;
    if (ref.layout === "columns") {
      const foreignKey = ref.idColumn;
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

  /** What a polymorphic belongsTo narrowed to one of its targets
   * (`b.template.is(BookableTemplate)`, polymorphic-narrowing.md) reads: a
   * plain belongsTo to `target`. Everything here is about the OWNER's row. */
  export type NarrowedRouting = {
    readonly target: any;
    /** The target's model name, as references store it. */
    readonly type: string;
    /** The target's id as the row holds it: the id column of the type and
     * id pair, or the id parsed out of a reference stored in one column,
     * which is NULL when the reference names another target. */
    readonly reference: Query.LocalOperand;
    /** The pair's type column: the row names this target only when it
     * holds `type`. Absent for a single column, whose parse says so. */
    readonly typeColumn?: string;
    /** The single column that holds the whole reference. */
    readonly refColumn?: string;
  };

  /** The class given to a polymorphic member's `is(Target)`, checked to be
   * one of the member's declared targets. While a code-split target is
   * still loading the list is not known yet, so then only the shape is
   * checked, and the caller checks again once it is. */
  export const narrowedTarget = (
    ownerCls: any,
    key: string,
    association: Association.PolymorphicBelongsTo<any>,
    target: unknown,
  ): any => {
    const named = typeof target === "function" ? (target as { readonly modelName?: unknown }).modelName : undefined;
    const what = `"${key}".is(${typeof named === "string" ? named : "..."}) on ${of(ownerCls).name}`;
    const targets = peekPolymorphicTargets(ownerCls, key, association);
    const names = targets?.map((cls) => of(cls).name).join(", ");
    if (typeof named !== "string")
      throw new Error(`${what} takes one of the member's target classes${names === undefined ? "" : `: ${names}`}.`);
    if (targets !== undefined && !targets.includes(target as Class))
      throw new Error(`${what}: ${named} is not a target of the member. Its targets are ${names}.`);
    return target;
  };

  /** The routing of a polymorphic belongsTo narrowed to `target`, which
   * must be one of the member's declared targets. Synchronous, so the
   * targets must have settled (the rule of every ref builder). */
  export const narrowedRouting = (
    ownerCls: any,
    key: string,
    association: Association.PolymorphicBelongsTo<any>,
    target: unknown,
  ): NarrowedRouting => {
    const cls = narrowedTarget(ownerCls, key, association, target);
    const type = of(cls).name;
    const what = `"${key}".is(${type}) on ${of(ownerCls).name}`;
    if (peekPolymorphicTargets(ownerCls, key, association) === undefined)
      throw new UnresolvedTarget(
        `${what}: the member's code-split targets have not resolved yet; await any query touching the ` +
          `member once, then narrow it.`,
      );
    const ref = polymorphicRef(ownerCls, key, association);
    if (ref.layout === "columns")
      return { target: cls, type, reference: { column: ref.idColumn }, typeColumn: ref.typeColumn };
    const idKind = referenceIdKind(cls, ref)!;
    const args: Derived.PolymorphicIdArgs = {
      ...(ref.layout === "json"
        ? { layout: ref.layout }
        : { layout: ref.layout, delimiter: ref.delimiter }),
      type,
      idKind,
      ...(idKind === "string" && Column.info(of(cls).columns["id"]!).dbType === "uuid"
        ? { dbType: "uuid" as const }
        : {}),
    };
    return {
      target: cls,
      type,
      reference: Derived.node(
        Derived.polymorphicId,
        args,
        { column: ref.column },
        ref.layout === "json" ? "json" : "text",
        idKind === "number" ? Column.Int64.number : idKind === "bigint" ? Column.Int64.bigint : Column.String,
        what,
      ),
      refColumn: ref.column,
    };
  };

  /** Foreign-key column on the target table for a hasMany/hasOne whose
   * named inverse is a plain belongsTo: that member's own key (picked or
   * convention). A polymorphic inverse routes through `polymorphicRouting`
   * instead and is refused here. Memoized per descriptor once the
   * inverse's target is known. */
  export const hasForeignKey = (
    ownerCls: any,
    key: string,
    association: Association.HasMany<any> | Association.HasOne<any>,
    targetCls: any,
  ): string => {
    const cached = foreignKeys.get(association);
    if (cached !== undefined) return cached;
    const [name, member] = inverseMember(ownerCls, key, association, targetCls);
    if (member.kind !== "belongsTo")
      throw new Error(
        `"${key}" on ${of(ownerCls).name}: "${name}" on ${of(targetCls).name} is polymorphic; ` +
          `its routing is polymorphicRouting, not a single foreign key.`,
      );
    const column = belongsToForeignKey(targetCls, name, member);
    if (inverseSettled(member)) foreignKeys.set(association, column);
    return column;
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

  /** One column's declarations (Column.Info — kind, nullable, primaryKey,
   * tags, the author's own `meta`) plus where it lives. */
  export type ColumnInfo = {
    /** Property name on the record. */
    readonly name: string;
    /** Database column name: the name `Column.name` stated, else the
     * snake_cased property name. */
    readonly column: string;
  } & Column.Info;

  /** Enumerate a model's columns for data-driven tooling: `Model.columns(User)`
   * → `[{ name, column, kind, nullable, primaryKey, meta }, ...]` — the ORM's own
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
