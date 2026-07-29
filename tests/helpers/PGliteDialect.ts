import { PGlite } from "@electric-sql/pglite";
import {
  CompiledQuery,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DatabaseConnection,
  type Dialect,
  type Driver,
  type Kysely,
  type QueryResult,
} from "kysely";

// A minimal kysely dialect over in-process PGlite (single connection — fine
// for tests). kysely ships every Postgres piece except the driver.
class PGliteConnection implements DatabaseConnection {
  constructor(private readonly client: PGlite) {}

  async executeQuery<R>(compiled: CompiledQuery): Promise<QueryResult<R>> {
    const result = await this.client.query<R>(compiled.sql, [
      ...compiled.parameters,
    ]);
    return {
      rows: result.rows,
      numAffectedRows: BigInt(result.affectedRows ?? 0),
    };
  }

  async *streamQuery(): AsyncIterableIterator<never> {
    throw new Error("PGliteConnection does not support streaming");
  }
}

class PGliteDriver implements Driver {
  constructor(private readonly client: PGlite) {}

  async init() {}
  async acquireConnection(): Promise<DatabaseConnection> {
    return new PGliteConnection(this.client);
  }
  async beginTransaction(connection: DatabaseConnection) {
    await connection.executeQuery(CompiledQuery.raw("begin"));
  }
  async commitTransaction(connection: DatabaseConnection) {
    await connection.executeQuery(CompiledQuery.raw("commit"));
  }
  async rollbackTransaction(connection: DatabaseConnection) {
    await connection.executeQuery(CompiledQuery.raw("rollback"));
  }
  async releaseConnection() {}
  async destroy() {
    await this.client.close();
  }
}

// The blessed route out of driver Dates (docs/designing/driver-dates.md):
// configure the driver to hand temporal columns back as TEXT, which the
// Temporal codecs parse directly. Identity parsers for the four temporal
// OIDs (date, time, timestamp, timestamptz) override PGlite's default
// `(t) => new Date(t)`, so core never sees a JS Date. The reference adapter
// exercising this is what lets core drop its Date-tolerance entirely.
const temporalTextParsers = {
  1082: (value: string) => value, // date
  1083: (value: string) => value, // time
  1114: (value: string) => value, // timestamp (without time zone)
  1184: (value: string) => value, // timestamptz
};

export const pgliteDialect = (
  client = new PGlite({ parsers: temporalTextParsers }),
): Dialect => ({
  createAdapter: () => new PostgresAdapter(),
  createDriver: () => new PGliteDriver(client),
  createIntrospector: (db: Kysely<any>) => new PostgresIntrospector(db),
  createQueryCompiler: () => new PostgresQueryCompiler(),
});
