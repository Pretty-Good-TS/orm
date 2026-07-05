import type { NodePath, PluginObject, PluginPass, types as t } from "@babel/core";

// The association code-splitting transform. Authored associations are always
// static — `bookings = Model.hasMany(() => Booking)` with a normal import;
// this build-time plugin rewrites the thunk to a literal dynamic import (so
// bundlers see the split point) and removes the now-runtime-unused static
// import:
//
//   // authored:
//   import Booking from "./Booking.js";
//   bookings = Model.hasMany(() => Booking);
//
//   // emitted:
//   bookings = Model.hasMany(() => import("./Booking.js").then((m) => m.default));
//
// One authored form means the typed surface never changes; the runtime
// (Association.resolveTarget) accepts what this emits. Imports that are still
// referenced elsewhere (e.g. `Booking.scopes.upcoming` in a preload spec) are
// kept — those sites are about to consume the class's data.
//
// The transform only fires when the RECEIVER of `.hasMany/.hasOne/.belongsTo`
// is an import from this ORM (`options.modules`, default ["@repo/orm"]) —
// same-named methods on other libraries' objects are never touched.

const ASSOCIATION_METHODS = new Set(["hasMany", "hasOne", "belongsTo"]);
const DEFAULT_MODULES = ["@repo/orm"];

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
        const callee = path.node.callee;
        if (!t.isMemberExpression(callee)) return;
        if (!t.isIdentifier(callee.property)) return;
        if (!ASSOCIATION_METHODS.has(callee.property.name)) return;
        // Receiver gate: only the ORM's own Model binding.
        if (!t.isIdentifier(callee.object)) return;
        const receiverSource = importSourceOf(
          path.scope.getBinding(callee.object.name)?.path,
        );
        if (receiverSource === undefined || !modules.has(receiverSource))
          return;

        const thunk = path.node.arguments[0];
        if (!t.isArrowFunctionExpression(thunk)) return;
        if (thunk.params.length > 0) return;
        const body = thunk.body;

        let localName: string | undefined;
        let source: string | undefined;
        let imported: string | undefined;
        if (t.isIdentifier(body)) {
          // () => Booking, where Booking is a default or named import
          const bindingPath = path.scope.getBinding(body.name)?.path;
          if (!bindingPath) return;
          if (bindingPath.isImportDefaultSpecifier()) {
            source = importSourceOf(bindingPath);
            imported = "default";
          } else if (bindingPath.isImportSpecifier()) {
            source = importSourceOf(bindingPath);
            const importedNode = bindingPath.node.imported;
            imported = t.isIdentifier(importedNode)
              ? importedNode.name
              : importedNode.value;
          } else return;
          localName = body.name;
        } else if (
          // () => Models.Booking, where Models is a namespace import
          t.isMemberExpression(body) &&
          t.isIdentifier(body.object) &&
          !body.computed &&
          t.isIdentifier(body.property)
        ) {
          const bindingPath = path.scope.getBinding(body.object.name)?.path;
          if (!bindingPath?.isImportNamespaceSpecifier()) return;
          source = importSourceOf(bindingPath);
          imported = body.property.name;
          localName = body.object.name;
        } else return;

        if (source === undefined || imported === undefined || !localName)
          return;
        // () => import("<source>").then((m) => m.<imported>)
        thunk.body = t.callExpression(
          t.memberExpression(
            t.callExpression(t.import(), [t.stringLiteral(source)]),
            t.identifier("then"),
          ),
          [t.arrowFunctionExpression([t.identifier("m")], moduleMember(imported))],
        );
        state.ormRewrote!.add(localName);
      },
    },
  };
}
