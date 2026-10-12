import { describe, expect, test } from "vitest";
import Query from "../../src/query/Query.js";

// The operand tree (derived-values.md): one leaf under zero or more unary
// derivations. Every consumer reads it through these helpers, so they are
// pinned once here rather than per consumer.

const scalar: Query.Scalar = {
  model: "Charge",
  table: "charges",
  select: { agg: "count" },
  conditions: [],
};
const derived = (of: Query.StatementOperand): Query.StatementOperand => ({
  derived: { of, name: "test.twice", args: {}, kind: "int32" },
});

describe("Query.Operand", () => {
  test("fold visits the leaf first, then each derivation outward", () => {
    const seen: string[] = [];
    const result = Query.Operand.fold(derived(derived({ column: "amount" })), {
      column: (name) => {
        seen.push(`column:${name}`);
        return 1;
      },
      scalar: () => {
        throw new Error("no scalar here");
      },
      derived: (inner, node) => {
        seen.push(`derived:${node.name}`);
        return inner * 2;
      },
    });
    expect(result).toBe(4);
    expect(seen).toEqual(["column:amount", "derived:test.twice", "derived:test.twice"]);
  });

  test("leaf and columnName see through derivations; columnName is bare columns only", () => {
    expect(Query.Operand.leaf(derived({ column: "amount" }))).toEqual({ column: "amount" });
    expect(Query.Operand.leaf({ scalar })).toEqual({ scalar });
    expect(Query.Operand.columnName({ column: "amount" })).toBe("amount");
    expect(Query.Operand.columnName(derived({ column: "amount" }))).toBeUndefined();
    expect(Query.Operand.columnName({ scalar })).toBeUndefined();
  });

  test("hasScalar finds a scalar leaf at any depth", () => {
    expect(Query.Operand.hasScalar({ column: "amount" })).toBe(false);
    expect(Query.Operand.hasScalar({ scalar })).toBe(true);
    expect(Query.Operand.hasScalar(derived({ scalar }))).toBe(true);
  });

  test("mapColumn rewrites the column leaf and leaves a scalar leaf alone", () => {
    expect(
      Query.Operand.mapColumn(derived({ column: "amount" }), (name) => `charges.${name}`),
    ).toEqual(derived({ column: "charges.amount" }));
    expect(Query.Operand.mapColumn({ scalar }, (name) => `x.${name}`)).toEqual({ scalar });
  });

  test("scalarConditions is the scalar leaf's conditions, or none", () => {
    const filtered: Query.Scalar = {
      ...scalar,
      conditions: [{ operand: { column: "amount" }, op: "gt", value: 1 }],
    };
    expect(Query.Operand.scalarConditions({ column: "amount" })).toEqual([]);
    expect(Query.Operand.scalarConditions(derived({ scalar: filtered }))).toBe(filtered.conditions);
  });

  test("mapLeaf rewrites the leaf under any depth; replaceLeaf swaps it", () => {
    expect(
      Query.Operand.mapLeaf(derived({ column: "amount" }), (leaf) =>
        "column" in leaf ? { column: `${leaf.column}_2` } : leaf,
      ),
    ).toEqual(derived({ column: "amount_2" }));
    expect(Query.Operand.replaceLeaf(derived(derived({ scalar })), { column: "value" })).toEqual(
      derived(derived({ column: "value" })),
    );
    expect(Query.Operand.replaceLeaf({ column: "a" }, { scalar })).toEqual({ scalar });
  });

  test("mapScalar rewrites the scalar leaf under any depth", () => {
    const renamed = { ...scalar, table: "renamed" };
    expect(Query.Operand.mapScalar(derived({ scalar }), () => renamed)).toEqual(
      derived({ scalar: renamed }),
    );
    expect(Query.Operand.mapScalar({ column: "amount" }, () => renamed)).toEqual({
      column: "amount",
    });
  });
});

describe("Query.Aggregate.kindOf", () => {
  // derived-values.md "Aggregate kinds": count int64; min and max the
  // operand's kind; integer sum int64; float sum and every avg float64;
  // numeric is not aggregable yet; an unknown operand kind stays unknown.
  test("the declared kind table", () => {
    expect(Query.Aggregate.kindOf("count", undefined)).toBe("int64");
    expect(Query.Aggregate.kindOf("min", "text")).toBe("text");
    expect(Query.Aggregate.kindOf("max", "instant")).toBe("instant");
    expect(Query.Aggregate.kindOf("sum", "int16")).toBe("int64");
    expect(Query.Aggregate.kindOf("sum", "int64")).toBe("int64");
    expect(Query.Aggregate.kindOf("sum", "float32")).toBe("float64");
    expect(Query.Aggregate.kindOf("avg", "int32")).toBe("float64");
    expect(Query.Aggregate.kindOf("avg", "float64")).toBe("float64");
    expect(Query.Aggregate.kindOf("sum", "numeric")).toBeUndefined();
    expect(Query.Aggregate.kindOf("sum", "text")).toBeUndefined();
    expect(Query.Aggregate.kindOf("sum", undefined)).toBeUndefined();
  });
});
