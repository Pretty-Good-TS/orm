import { expect } from "vitest";
import type { KyselyAdapter } from "../../src/adapters/kysely.js";
import type Query from "../../src/query/Query.js";
import type { FakeAdapter } from "./FakeAdapter.js";
import { json } from "./ir.js";

/** The ids a filter selects on Postgres; the same ids must come from the
 * matcher, and from both again once the conditions crossed JSON, where no
 * definition rides them and each executor resolves an operator by name. */
export const agreeingIds = async (
  adapters: { readonly sql: KyselyAdapter<any, "postgres">; readonly fake: FakeAdapter },
  model: { on(adapter: any): any },
  build: (refs: any) => any,
): Promise<number[]> => {
  const ids = (rows: readonly any[]) => rows.map((row) => row.id as number).sort((a, b) => a - b);
  const onSql = ids(await model.on(adapters.sql).where(build).all());
  expect(ids(await model.on(adapters.fake).where(build).all())).toEqual(onSql);
  const query: Query.Select = json(adapters.fake.lastSelect());
  expect(ids(await adapters.sql.select(query))).toEqual(onSql);
  expect(ids(await adapters.fake.select(query))).toEqual(onSql);
  return onSql;
};
