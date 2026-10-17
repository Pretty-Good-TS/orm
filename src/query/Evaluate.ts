import Adapter from "./Adapter.js";
import Matcher from "./Matcher.js";
import Query from "./Query.js";

/**
 * The in-memory evaluation seam the client-side plugins and the buckets
 * form of groupBy share: one matcher instance per adapter over its
 * extension, an evaluability check for derivations, and one operand's
 * value over a fetched row.
 */
namespace Evaluate {
  /** One matcher instance per adapter over its `matcher` extension,
   * built on first use and reused: the client-side seams below run per
   * row, and `Matcher.create` folds the extension's tables each time. The
   * extension is an adapter's construction-time option, so the instance
   * is invalidated only if that object is replaced. */
  const matchers = new WeakMap<Adapter, { extension: unknown; instance: Matcher.Instance }>();
  export const matcherOf = (adapter: Adapter): Matcher.Instance => {
    const cached = matchers.get(adapter);
    if (cached !== undefined && cached.extension === adapter.matcher) return cached.instance;
    const instance = Matcher.create(adapter.matcher);
    matchers.set(adapter, { extension: adapter.matcher, instance });
    return instance;
  };

  /** A derivation the adapter's matcher cannot evaluate: no `evaluate`,
   * no override, no built-in. Client-side plugins (and the buckets form of
   * groupBy) ask before any round trip, so an opaque derivation is refused
   * by name at statement entry. */
  export const assertEvaluable = (
    adapter: Adapter,
    operand: Query.StatementOperand,
    what: string,
  ): void => {
    const matcher = matcherOf(adapter);
    Query.Operand.fold<void>(operand, {
      column: () => undefined,
      scalar: () => undefined,
      derived: (_inner, node) => {
        if (!matcher.evaluable(node))
          throw new Adapter.Refusal(
            `${what}: the derivation "${node.name}" has no in-memory semantics ` +
              `here (no evaluate, no override), so it cannot be computed ` +
              `client-side. Execute through an adapter that binds it.`,
          );
      },
    });
  };

  /** One operand's value over a fetched row through the adapter's matcher:
   * what the client-side plugins project and compare with, and what the
   * buckets form of groupBy keys a derived entry by. */
  export const operandOver = (
    adapter: Adapter,
    operand: Query.StatementOperand,
    row: Adapter.Row,
    table: string,
  ): unknown => matcherOf(adapter).operand(operand, row, table);

}

export default Evaluate;
