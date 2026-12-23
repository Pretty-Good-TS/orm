import { Time } from "../plugins/time.js";
import Adapter from "../query/Adapter.js";
import type { NativeExpression, NativePredicate } from "./kysely.js";

/**
 * The derivations of `@pretty-good/orm/plugins/time` on Postgres, and the
 * `timeDerivations` capability. The kysely adapter mounts it by default when
 * its dialect is `postgres`. MySQL and SQLite have no portable equivalent of
 * the three-argument `date_trunc`, which truncates in a named zone.
 */
export const postgresTime = (): Adapter.Plugin<
  NativePredicate<any, any>,
  NativeExpression<any, any>
> => ({
  name: "orm.time",
  capabilities: { timeDerivations: true },
  derivations: [
    Adapter.Derivations.binder<NativeExpression<any, any>>().define(Time.startOf, (args) => {
      // a node that crossed a JSON boundary was never checked
      const refusal = Time.refusal(args);
      if (refusal !== undefined)
        throw new Adapter.Refusal(`KyselyAdapter: orm.time.startOf: ${refusal}`);
      return (of) => (eb, sql) => sql`date_trunc(${args.unit}, ${of(eb, sql)}, ${args.timeZone})`;
    }),
  ],
});
