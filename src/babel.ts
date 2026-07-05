import type { PluginObject, PluginPass, types as t } from "@babel/core";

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

const ASSOCIATION_METHODS = new Set(["hasMany", "hasOne", "belongsTo"]);

type State = PluginPass & { ormRewrote?: Set<string> };

/** The slice of the babel plugin API this transform uses. */
export type BabelApi = { readonly types: typeof t };

export default function ormAssociationCodeSplit(
  api: BabelApi,
): PluginObject<State> {
  const t = api.types;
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
        const thunk = path.node.arguments[0];
        if (!t.isArrowFunctionExpression(thunk)) return;
        if (thunk.params.length > 0) return;
        const body = thunk.body;
        if (!t.isIdentifier(body)) return;
        const binding = path.scope.getBinding(body.name);
        if (!binding) return;
        const bindingPath = binding.path;
        let source: string | undefined;
        let imported: string | undefined;
        if (bindingPath.isImportDefaultSpecifier()) {
          source = (bindingPath.parent as t.ImportDeclaration).source.value;
          imported = "default";
        } else if (bindingPath.isImportSpecifier()) {
          source = (bindingPath.parent as t.ImportDeclaration).source.value;
          const importedNode = bindingPath.node.imported;
          imported = t.isIdentifier(importedNode)
            ? importedNode.name
            : importedNode.value;
        }
        if (source === undefined || imported === undefined) return;
        // () => import("<source>").then((m) => m.<imported>)
        thunk.body = t.callExpression(
          t.memberExpression(
            t.callExpression(t.import(), [t.stringLiteral(source)]),
            t.identifier("then"),
          ),
          [
            t.arrowFunctionExpression(
              [t.identifier("m")],
              t.memberExpression(t.identifier("m"), t.identifier(imported)),
            ),
          ],
        );
        state.ormRewrote!.add(body.name);
      },
    },
  };
}
