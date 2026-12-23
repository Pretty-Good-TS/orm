import { describe, expect, test } from "vitest";
import {
  classifyMysqlError,
  classifyPostgresError,
  classifySqlError,
} from "../../src/adapters/kysely-errors.js";

const pg = (code: string, extra: object = {}) => Object.assign(new Error("pg"), { code, ...extra });
const my = (errno: number) => Object.assign(new Error("mysql"), { errno });

describe("postgres classification", () => {
  test.each([
    ["23505", "UniqueViolation"],
    ["23503", "ConstraintError"],
    ["23502", "ConstraintError"],
    ["23514", "ConstraintError"],
    ["40P01", "DeadlockError"],
    ["40001", "SerializationError"],
    ["55P03", "LockTimeoutError"],
    ["57014", "StatementTimeoutError"],
    ["08006", "ConnectionError"],
    ["28P01", "AuthenticationError"],
    ["42501", "AuthorizationError"],
    ["42601", "SqlSyntaxError"],
    ["XX000", "UnknownError"],
  ])("%s -> %s", (code, tag) => {
    expect(classifyPostgresError(pg(code))._tag).toBe(tag);
  });

  test("a unique violation carries the constraint name from either driver field", () => {
    expect((classifyPostgresError(pg("23505", { constraint: "users_pkey" })) as any).constraint).toBe(
      "users_pkey",
    );
    expect(
      (classifyPostgresError(pg("23505", { constraint_name: "users_pkey" })) as any).constraint,
    ).toBe("users_pkey");
  });

  test("socket failures and server shutdown classify as ConnectionError", () => {
    for (const code of ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "57P01", "53300"])
      expect(classifyPostgresError(pg(code))._tag).toBe("ConnectionError");
  });

  test("the whole integrity class is a ConstraintError, not just the four common codes", () => {
    expect(classifyPostgresError(pg("23001"))._tag).toBe("ConstraintError");
    expect(classifyPostgresError(pg("23000"))._tag).toBe("ConstraintError");
  });

  test("a non-driver error is UnknownError with the cause", () => {
    const e = new Error("refused");
    const reason = classifyPostgresError(e);
    expect(reason._tag).toBe("UnknownError");
    expect(reason.cause).toBe(e);
  });
});

describe("mysql classification", () => {
  test.each([
    [1062, "UniqueViolation"],
    [1451, "ConstraintError"],
    [1452, "ConstraintError"],
    [1048, "ConstraintError"],
    [3819, "ConstraintError"],
    [1213, "DeadlockError"],
    [1205, "LockTimeoutError"],
    [3572, "LockTimeoutError"],
    [3024, "StatementTimeoutError"],
    [2002, "ConnectionError"],
    [1045, "AuthenticationError"],
    [1142, "AuthorizationError"],
    [1064, "SqlSyntaxError"],
    [9999, "UnknownError"],
  ])("%d -> %s", (errno, tag) => {
    expect(classifyMysqlError(my(errno))._tag).toBe(tag);
  });
});

describe("mysql driver codes", () => {
  test("socket and protocol failures classify as ConnectionError", () => {
    for (const code of ["ECONNREFUSED", "ETIMEDOUT", "PROTOCOL_CONNECTION_LOST", "PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR"])
      expect(classifyMysqlError(Object.assign(new Error("m"), { code }))._tag).toBe("ConnectionError");
  });

  test("a unique violation reads the key name from the message", () => {
    const reason = classifyMysqlError(
      Object.assign(new Error("Duplicate entry 'a@x' for key 'users.email'"), { errno: 1062 }),
    );
    expect((reason as any).constraint).toBe("users.email");
  });
});

describe("classifySqlError", () => {
  test("wraps the reason in SqlError and exposes isRetryable", () => {
    const error = classifySqlError("postgres", pg("40001"));
    expect(error._tag).toBe("SqlError");
    expect(error.reason._tag).toBe("SerializationError");
    expect(error.isRetryable).toBe(true);
    const sqlite = classifySqlError(
      "sqlite",
      Object.assign(new Error("UNIQUE constraint failed: users.email"), {
        code: "SQLITE_CONSTRAINT_UNIQUE",
      }),
    );
    expect(sqlite.reason._tag).toBe("UniqueViolation");
    expect(sqlite.reason.message).toContain("users.email");
  });
});
