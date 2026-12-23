import type { NodePath, PluginObject, PluginPass, types as t } from "@babel/core";

// The association code-splitting transform. Authored associations reference
// their target class directly — `bookings = Association.hasMany(Booking)` with a
// normal import; this build-time plugin rewrites the target into a thunked
// literal dynamic import (so bundlers see the split point) and removes the
// now-runtime-unused static import:
//
//   // authored:
//   import Booking from "./Booking.js";
//   bookings = Association.hasMany(Booking);
//
//   // emitted:
//   bookings = Association.hasMany(() => import("./Booking.js").then((m) => m.default));
//
// One authored form means the typed surface never changes; the runtime
// (Association.resolveTarget) accepts what this emits — and ONLY what this
// emits: thunks are never hand-written. Imports that are still referenced
// elsewhere (e.g. `Booking.scopes.upcoming` in a preload spec) are kept —
// those sites are about to consume the class's data.
//
// The transform only fires when the RECEIVER of `.hasMany/.hasOne/.belongsTo`
// is an import from this ORM (`options.modules`, default ["@pretty-good/orm"]) —
// same-named methods on other libraries' objects are never touched.
//
// Two more sites name classes inside `Model.define`'s columns object, as
// THUNKS (renamable-references.md): `Column.foreignKey(() => User)` and the
// targets of `Column.PolymorphicRef.columns(names, () => [Model.self, User])`
// (through its `nullable`/`id(...)` modifiers),
// `Column.PolymorphicRef.discriminator(() => [User])` and the single-column
// presets `Column.PolymorphicRef.delimited(() => [User])` (through its
// `delimiter(...)` modifier) and `.json(() => [User])`. The thunk stays and
// each class reference inside it becomes the dynamic import; `Model.self`
// is not a class import and is left alone. `Association.belongsTo.polymorphic([A, B])`
// splits each element like the plain doors do.

//
// `Association.hasOne` also takes a RELATION as its target
// (has-one-relation-target.md): a call chain whose root is an imported model,
// `Association.hasOne(Branch.order((b) => b.id), { ... })`. The model's
// import and the chain are emitted apart, in a wrapper object that tells
// the runtime the target is a relation before the import settles, and lets
// it build the relation from the imported model at each use:
//
//   Association.hasOne(
//     {
//       target: () => import("./Branch.js").then((m) => m.default),
//       relation: (_Branch) => _Branch.order((b) => b.id),
//     },
//     { ... },
//   );
//
// Only the chain's root is replaced; any other imported binding used inside
// the chain keeps its static import. The root must be the receiver of a
// method call: `audited(Profile)`, an imported function called directly, is
// not a relation and is left as written.

// `via` is the through-path hop constructor — its first argument is a join
// model class reference, a split point exactly like an association target.
const ASSOCIATION_METHODS = new Set(["hasMany", "hasOne", "belongsTo", "via"]);
const DEFAULT_MODULES = ["@pretty-good/orm"];

export type Options = {
  /** Module specifiers whose imports count as the ORM's `Model` binding. */
  readonly modules?: readonly string[];
};

type State = PluginPass & { ormRewrote?: Set<string> };

/** The slice of the babel plugin API this transform uses. */
export type BabelApi = { readonly types: typeof t };

export default function ormAssociationCodeSplit(
  api: BabelApi,
  options: Options = {},
): PluginObject<State> {
  const t = api.types;
  const modules = new Set(options.modules ?? DEFAULT_MODULES);

  const importSourceOf = (
    bindingPath: NodePath | undefined,
  ): string | undefined =>
    bindingPath &&
    (bindingPath.isImportDefaultSpecifier() ||
      bindingPath.isImportSpecifier() ||
      bindingPath.isImportNamespaceSpecifier())
      ? (bindingPath.parent as t.ImportDeclaration).source.value
      : undefined;

  // `m.<name>` — computed with a string literal when the exported name is not
  // a valid identifier (`import { "weird name" as B }` is legal ES2022).
  // Reserved words are fine in member position (`m.default`).
  const moduleMember = (imported: string): t.MemberExpression =>
    t.isValidIdentifier(imported, false)
      ? t.memberExpression(t.identifier("m"), t.identifier(imported))
      : t.memberExpression(t.identifier("m"), t.stringLiteral(imported), true);

  return {
    name: "orm-association-code-split",
    visitor: {
      Program: {
        enter(_path, state) {
          state.ormRewrote = new Set();
        },
        exit(path, state) {
          if (!state.ormRewrote?.size) return;
          // Recompute bindings after the rewrites, then drop import
          // specifiers we rewrote that have no remaining references.
          path.scope.crawl();
          for (const statement of path.get("body")) {
            if (!statement.isImportDeclaration()) continue;
            const specifiers = statement.get("specifiers");
            let removed = false;
            for (const specifier of specifiers) {
              const name = specifier.node.local.name;
              if (!state.ormRewrote.has(name)) continue;
              const binding = path.scope.getBinding(name);
              if (binding && binding.referencePaths.length > 0) continue;
              specifier.remove();
              removed = true;
            }
            if (removed && statement.node.specifiers.length === 0)
              statement.remove();
          }
        },
      },
      CallExpression(path, state) {
        // The callee as a chain of names from its root identifier, through
        // member accesses and intermediate calls: `Association.hasMany`,
        // `Association.belongsTo.polymorphic`, `Column.foreignKey`,
        // `Column.PolymorphicRef.columns.nullable.id(...)`.
        const chainOf = (node: t.Node): string[] | undefined => {
          if (t.isIdentifier(node)) return [node.name];
          if (t.isCallExpression(node)) return chainOf(node.callee);
          if (t.isMemberExpression(node) && !node.computed && t.isIdentifier(node.property)) {
            const inner = chainOf(node.object);
            return inner === undefined ? undefined : [...inner, node.property.name];
          }
          return undefined;
        };
        const chain = chainOf(path.node.callee);
        if (chain === undefined || chain.length < 2) return;
        // Receiver gate: the chain's root is an import from this ORM; a
        // namespace import contributes one extra step (`Orm.Column.foreignKey`).
        const rootBinding = path.scope.getBinding(chain[0]!)?.path;
        const rootSource = importSourceOf(rootBinding);
        if (rootSource === undefined || !modules.has(rootSource)) return;
        const names = rootBinding!.isImportNamespaceSpecifier() ? chain.slice(2) : chain.slice(1);
        const args = path.get("arguments");

        // Where an imported class reference lives, if this expression is one:
        // a bare identifier (default/named import) or `Models.Booking` off a
        // namespace import. Local classes resolve to nothing and stay as-is.
        const importedTargetOf = (
          expression: t.Node | null | undefined,
        ):
          | { localName: string; source: string; imported: string }
          | undefined => {
          if (t.isIdentifier(expression)) {
            const bindingPath = path.scope.getBinding(expression.name)?.path;
            if (!bindingPath) return undefined;
            if (bindingPath.isImportDefaultSpecifier())
              return {
                localName: expression.name,
                source: importSourceOf(bindingPath)!,
                imported: "default",
              };
            if (bindingPath.isImportSpecifier()) {
              const importedNode = bindingPath.node.imported;
              return {
                localName: expression.name,
                source: importSourceOf(bindingPath)!,
                imported: t.isIdentifier(importedNode)
                  ? importedNode.name
                  : importedNode.value,
              };
            }
            return undefined;
          }
          if (
            t.isMemberExpression(expression) &&
            t.isIdentifier(expression.object) &&
            !expression.computed &&
            t.isIdentifier(expression.property)
          ) {
            const bindingPath = path.scope.getBinding(
              expression.object.name,
            )?.path;
            if (!bindingPath?.isImportNamespaceSpecifier()) return undefined;
            return {
              localName: expression.object.name,
              source: importSourceOf(bindingPath)!,
              imported: expression.property.name,
            };
          }
          return undefined;
        };

        // import("<source>").then((m) => m.<imported>)
        const dynamicImportOf = (source: string, imported: string) =>
          t.callExpression(
            t.memberExpression(
              t.callExpression(t.import(), [t.stringLiteral(source)]),
              t.identifier("then"),
            ),
            [
              t.arrowFunctionExpression(
                [t.identifier("m")],
                moduleMember(imported),
              ),
            ],
          );

        // A target is a direct class reference — the one authored form —
        // replaced by a thunked dynamic import. A polymorphic door passes
        // an ARRAY of targets; each element is its own split point.
        const rewriteTarget = (target: NodePath<any>) => {
          const found = importedTargetOf(target.node as t.Node | null | undefined);
          if (!found) return;
          target.replaceWith(
            t.arrowFunctionExpression(
              [],
              dynamicImportOf(found.source, found.imported),
            ),
          );
          state.ormRewrote!.add(found.localName);
        };
        // A class reference INSIDE an authored thunk (`Column.foreignKey(() => User)`,
        // `columns(names, () => [Model.self, User])`): the thunk stays, the
        // reference becomes the dynamic import. `Model.self` is not a class
        // import and is left alone, as is anything local.
        const rewriteInsideThunk = (thunk: NodePath<any> | undefined) => {
          if (
            thunk === undefined ||
            !thunk.isArrowFunctionExpression() ||
            thunk.node.params.length > 0
          )
            return;
          const body = thunk.get("body") as NodePath<any>;
          const rewriteReference = (reference: NodePath<any>) => {
            const found = importedTargetOf(reference.node as t.Node | null | undefined);
            if (!found) return;
            reference.replaceWith(dynamicImportOf(found.source, found.imported));
            state.ormRewrote!.add(found.localName);
          };
          if (body.isArrayExpression())
            for (const element of body.get("elements")) rewriteReference(element);
          else rewriteReference(body);
        };

        // A hasOne target written as a relation: a call chain whose ROOT is an
        // imported class (`Branch.order(...)`, `Version.drafts().order(...)`,
        // `Models.Branch.order(...)`). The root must be the RECEIVER of a
        // method call: an imported function called directly
        // (`audited(Profile)`) is not a relation and is left alone. The model's
        // import and the chain are emitted apart, the chain as a function
        // of the model, so the runtime can build the relation at each use.
        const rewriteRelationTarget = (target: NodePath<any>): boolean => {
          if (!target.isCallExpression()) return false;
          let root: NodePath<any> = target;
          let viaMember = false;
          for (;;) {
            if (root.isCallExpression()) {
              root = root.get("callee") as NodePath<any>;
              viaMember = false;
            } else if (root.isMemberExpression() && importedTargetOf(root.node as t.Node) === undefined) {
              root = root.get("object") as NodePath<any>;
              viaMember = true;
            } else break;
          }
          if (!viaMember) return false;
          const found = importedTargetOf(root.node as t.Node | null | undefined);
          if (!found) return false;
          const model = path.scope.generateUidIdentifier(
            t.isValidIdentifier(found.imported, false) && found.imported !== "default"
              ? found.imported
              : found.localName,
          );
          root.replaceWith(t.cloneNode(model));
          target.replaceWith(
            t.objectExpression([
              t.objectProperty(
                t.identifier("target"),
                t.arrowFunctionExpression([], dynamicImportOf(found.source, found.imported)),
              ),
              t.objectProperty(
                t.identifier("relation"),
                t.arrowFunctionExpression([model], target.node as t.Expression),
              ),
            ]),
          );
          state.ormRewrote!.add(found.localName);
          return true;
        };

        const last = names[names.length - 1]!;
        if (names.length === 2 && names[0] === "hasOne" && last === "required") {
          // `Association.hasOne.required(Target, ...)` takes hasOne's targets.
          const argument = args[0];
          if (argument && !rewriteRelationTarget(argument)) rewriteTarget(argument);
        } else if (names.length === 1 && ASSOCIATION_METHODS.has(last)) {
          const argument = args[0];
          if (!argument) return;
          if (argument.isArrayExpression())
            for (const element of argument.get("elements")) rewriteTarget(element);
          else if ((last !== "hasOne" && last !== "hasMany") || !rewriteRelationTarget(argument))
            rewriteTarget(argument);
        } else if (names.length === 2 && names[0] === "belongsTo" && last === "polymorphic") {
          const argument = args[0];
          if (argument?.isArrayExpression())
            for (const element of argument.get("elements")) rewriteTarget(element);
        } else if (names.length === 1 && last === "foreignKey") rewriteInsideThunk(args[0]);
        else if (names[0] === "PolymorphicRef" && names[1] === "columns" && args.length === 2)
          rewriteInsideThunk(args[1]);
        else if (names.length === 2 && names[0] === "PolymorphicRef" && last === "discriminator")
          rewriteInsideThunk(args[0]);
        // The single-column presets take the targets thunk as their one
        // argument; `delimited.delimiter("|")(thunk)` is the same chain
        // with the modifier's own call (a string argument) in between,
        // which the thunk check leaves alone.
        else if (names.length === 2 && names[0] === "PolymorphicRef" && last === "json")
          rewriteInsideThunk(args[0]);
        else if (names[0] === "PolymorphicRef" && names[1] === "delimited") rewriteInsideThunk(args[0]);
      },
    },
  };
}
