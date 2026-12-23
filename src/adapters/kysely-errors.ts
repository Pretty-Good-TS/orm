import { SqlError } from "effect/sql";
import type Adapter from "../query/Adapter.js";

// The kysely adapter's failure type is effect/sql's SqlError verbatim
// (effect.md §4): one tagged error with a tagged reason union. Effect
// ships the sqlite classifier; Postgres (SQLSTATE) and MySQL (errno) are
// classified here. Anything unrecognized is UnknownError carrying the
// cause. Refusals never reach this: they are `Adapter.Refusal`, which
// `Execute.lift` turns into a defect before classification.

const stringField = (cause: unknown, ...names: string[]): string | undefined => {
  if (typeof cause !== "object" || cause === null) return undefined;
  for (const name of names) {
    const value = (cause as { [key: string]: unknown })[name];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
};

const numberField = (cause: unknown, name: string): number | undefined => {
  if (typeof cause !== "object" || cause === null) return undefined;
  const value = (cause as { [key: string]: unknown })[name];
  return typeof value === "number" ? value : undefined;
};

const messageOf = (cause: unknown): string | undefined =>
  cause instanceof Error ? cause.message : undefined;

const baseOf = (cause: unknown) => {
  const message = messageOf(cause);
  return { cause, ...(message === undefined ? {} : { message }) };
};

/** Node socket errors, surfaced by every driver with the OS code as `code`
 * (no SQLSTATE, no errno): the database is unreachable or went away. */
const SOCKET_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "ENOTFOUND",
  "EHOSTUNREACH",
  "EAI_AGAIN",
]);

/** Postgres classification by SQLSTATE (`code` on node-postgres and PGlite
 * errors). */
export const classifyPostgresError = (cause: unknown): SqlError.SqlErrorReason => {
  const code = stringField(cause, "code");
  const base = baseOf(cause);
  if (code === undefined) return new SqlError.UnknownError(base);
  if (SOCKET_CODES.has(code)) return new SqlError.ConnectionError(base);
  if (code === "23505")
    return new SqlError.UniqueViolation({
      ...base,
      constraint: stringField(cause, "constraint", "constraint_name") ?? "",
    });
  // Class 23, integrity constraint violation: foreign key, not null, check,
  // exclusion, restrict, and the class code itself.
  if (code.startsWith("23")) return new SqlError.ConstraintError(base);
  if (code === "40P01") return new SqlError.DeadlockError(base);
  if (code === "40001") return new SqlError.SerializationError(base);
  if (code === "55P03") return new SqlError.LockTimeoutError(base);
  if (code === "57014") return new SqlError.StatementTimeoutError(base);
  // Class 08 (connection exception), the server shutting down or killing
  // the session (57P01, 57P02, 57P03), and too many connections (53300).
  if (code.startsWith("08") || code.startsWith("57P") || code === "53300")
    return new SqlError.ConnectionError(base);
  if (code.startsWith("28")) return new SqlError.AuthenticationError(base);
  if (code === "42501") return new SqlError.AuthorizationError(base);
  if (code === "42601") return new SqlError.SqlSyntaxError(base);
  return new SqlError.UnknownError(base);
};

/** MySQL classification by server error number (`errno` on mysql2
 * errors). */
export const classifyMysqlError = (cause: unknown): SqlError.SqlErrorReason => {
  const errno = numberField(cause, "errno");
  const base = baseOf(cause);
  // mysql2 surfaces connection failures with a string code and no errno:
  // the OS socket code, or its own PROTOCOL_* codes.
  const code = stringField(cause, "code");
  if (code !== undefined && (SOCKET_CODES.has(code) || code.startsWith("PROTOCOL_")))
    return new SqlError.ConnectionError(base);
  switch (errno) {
    case 1062:
      // The key name is only in the message: "Duplicate entry 'x' for key 'users.email'".
      return new SqlError.UniqueViolation({
        ...base,
        constraint:
          stringField(cause, "constraint") ?? /for key '([^']+)'/.exec(base.message ?? "")?.[1] ?? "",
      });
    case 1451:
    case 1452:
    case 1048:
    case 3819:
      return new SqlError.ConstraintError(base);
    case 1213:
      return new SqlError.DeadlockError(base);
    case 1205:
    case 3572: // NOWAIT on a row another transaction holds
      return new SqlError.LockTimeoutError(base);
    case 3024:
      return new SqlError.StatementTimeoutError(base);
    case 2002:
    case 2003:
    case 2006:
    case 2013:
      return new SqlError.ConnectionError(base);
    case 1045:
      return new SqlError.AuthenticationError(base);
    case 1044:
    case 1142:
      return new SqlError.AuthorizationError(base);
    case 1064:
      return new SqlError.SqlSyntaxError(base);
    default:
      return new SqlError.UnknownError(base);
  }
};

/** The adapter's `classifyError`: an SqlError passes through, anything
 * else is classified by the declared dialect. */
export const classifySqlError = (dialect: Adapter.Dialect, cause: unknown): SqlError.SqlError => {
  if (SqlError.isSqlError(cause)) return cause;
  const reason =
    dialect === "postgres"
      ? classifyPostgresError(cause)
      : dialect === "mysql"
        ? classifyMysqlError(cause)
        : SqlError.classifySqliteError(cause, { message: messageOf(cause) });
  return new SqlError.SqlError({ reason });
};
