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
// `(t) => new Date(t)`, so core never sees a JS Date. An array of them
// arrives as array text, which `Column.Array` reads. The reference adapter
// exercising this is what lets core drop its Date-tolerance entirely. Json
// rides the same route (json.md): the column decodes canonical text, and a
// parsed object reaching decode is refused.
const textParsers = {
  1082: (value: string) => value, // date
  1083: (value: string) => value, // time
  1114: (value: string) => value, // timestamp (without time zone)
  1184: (value: string) => value, // timestamptz
  1182: (value: string) => value, // date[]
  1183: (value: string) => value, // time[]
  1115: (value: string) => value, // timestamp[]
  1185: (value: string) => value, // timestamptz[]
  1187: (value: string) => value, // interval[]
  114: (value: string) => value, // json
  3802: (value: string) => value, // jsonb
};

/** A PGlite client configured the reference way (temporal and json
 * columns as text). */
export const pgliteClient = (): PGlite => new PGlite({ parsers: textParsers });

/** A dialect over `base` whose driver records every statement's SQL text
 * into `into` before running it: what tests that pin emitted SQL use. */
export const capturingDialect = (base: Dialect, into: string[]): Dialect => ({
  ...base,
  createDriver: () => {
    const driver = base.createDriver();
    return {
      ...driver,
      init: () => driver.init(),
      beginTransaction: (c, s) => driver.beginTransaction(c, s),
      commitTransaction: (c) => driver.commitTransaction(c),
      rollbackTransaction: (c) => driver.rollbackTransaction(c),
      releaseConnection: (c) => driver.releaseConnection(c),
      destroy: () => driver.destroy(),
      acquireConnection: async () => {
        const connection = await driver.acquireConnection();
        return {
          executeQuery: <R>(compiled: CompiledQuery) => {
            into.push(compiled.sql);
            return connection.executeQuery<R>(compiled);
          },
          streamQuery: () => connection.streamQuery(CompiledQuery.raw(""), 1),
        };
      },
    };
  },
});

export const pgliteDialect = (
  client = pgliteClient(),
): Dialect => ({
  createAdapter: () => new PostgresAdapter(),
  createDriver: () => new PGliteDriver(client),
  createIntrospector: (db: Kysely<any>) => new PostgresIntrospector(db),
  createQueryCompiler: () => new PostgresQueryCompiler(),
});
