import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import {
  CompiledQuery,
  SqliteAdapter,
  SqliteIntrospector,
  SqliteQueryCompiler,
  type DatabaseConnection,
  type Dialect,
  type Kysely,
  type QueryResult,
} from "kysely";

/** A kysely dialect over Node's own SQLite, in memory or on a file, to run
 * the bindings that only SQLite has. An integer past 2^53 comes back as a bigint, any
 * other as a number. */
export const sqliteDialect = (path = ":memory:"): Dialect => {
  const database = new DatabaseSync(path);
  const native = (value: unknown): unknown =>
    typeof value === "bigint" && Number.isSafeInteger(Number(value)) ? Number(value) : value;
  const connection: DatabaseConnection = {
    executeQuery: async <R>(compiled: CompiledQuery): Promise<QueryResult<R>> => {
      const statement = database.prepare(compiled.sql);
      statement.setReadBigInts(true);
      const rows = statement.all(...(compiled.parameters as SQLInputValue[]));
      return {
        rows: rows.map((row) =>
          Object.fromEntries(Object.entries(row).map(([key, value]) => [key, native(value)])),
        ) as R[],
      };
    },
    streamQuery: () => {
      throw new Error("the SQLite test connection does not stream");
    },
  };
  return {
    createAdapter: () => new SqliteAdapter(),
    createDriver: () => ({
      init: async () => {},
      acquireConnection: async () => connection,
      beginTransaction: async () => void database.exec("begin"),
      commitTransaction: async () => void database.exec("commit"),
      rollbackTransaction: async () => void database.exec("rollback"),
      releaseConnection: async () => {},
      destroy: async () => database.close(),
    }),
    createIntrospector: (db: Kysely<any>) => new SqliteIntrospector(db),
    createQueryCompiler: () => new SqliteQueryCompiler(),
  };
};
