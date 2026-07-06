import type { NodePath, PluginObject, PluginPass, types as t } from "@babel/core";

// The association code-splitting transform. Authored associations reference
// their target class directly — `bookings = Model.hasMany(Booking)` with a
// normal import; this build-time plugin rewrites the target into a thunked
// literal dynamic import (so bundlers see the split point) and removes the
// now-runtime-unused static import:
//
//   // authored:
//   import Booking from "./Booking.js";
//   bookings = Model.hasMany(Booking);
//
//   // emitted:
//   bookings = Model.hasMany(() => import("./Booking.js").then((m) => m.default));
//
// One authored form means the typed surface never changes; the runtime
// (Association.resolveTarget) accepts what this emits — and ONLY what this
// emits: thunks are never hand-written. Imports that are still referenced
// elsewhere (e.g. `Booking.scopes.upcoming` in a preload spec) are kept —
// those sites are about to consume the class's data.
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
        // replaced by a thunked dynamic import. A polymorphic belongsTo
        // passes an ARRAY of targets; each element is its own split point.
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

        const argument = path.get("arguments")[0];
        if (!argument) return;
        if (argument.isArrayExpression())
          for (const element of argument.get("elements")) rewriteTarget(element);
        else rewriteTarget(argument);

        // `through: Membership` in a hasMany/hasOne options object is a class
        // reference too — its own split point (the join model is often
        // imported only for this). Other option values (inverse/as/source
        // selectors, key strings) are never class references.
        if (callee.property.name === "belongsTo") return;
        const options = path.get("arguments")[1];
        if (!options?.isObjectExpression()) return;
        for (const property of options.get("properties")) {
          if (!property.isObjectProperty() || property.node.computed) continue;
          const keyNode = property.node.key;
          const keyName = t.isIdentifier(keyNode)
            ? keyNode.name
            : t.isStringLiteral(keyNode)
              ? keyNode.value
              : undefined;
          if (keyName === "through") rewriteTarget(property.get("value"));
        }
      },
    },
  };
}
