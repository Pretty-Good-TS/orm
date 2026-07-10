import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";

// Column metadata combinators are IDENTITY at the type level — a column with
// annotations types exactly like the bare schema. Pinned with negative
// assertions so an `any` leak cannot pass silently.

class Gadget extends Model.define("Gadget", "gadgets", {
  id: Column.Number.pipe(Column.primaryKey, Column.generated),
  kind: Column.Literal("widget", "gizmo").pipe(Column.defaultTo("widget")),
  retiredAt: Column.Nullable(Column.Instant).pipe(Column.dbType("timestamptz")),
})
  .scope({
    widgets: Model.scope((q) => q.where({ kind: "widget" }), {
      narrows: true,
    }),
  })
  .base() {}

describe("column metadata types", () => {
  test("annotated columns keep their decoded property types", async () => {
    const gadget = (await Gadget.first())!;
    const id: number = gadget.id;
    const kind: "widget" | "gizmo" = gadget.kind;
    const retiredAt: Temporal.Instant | null = gadget.retiredAt;
    void id;
    void kind;
    void retiredAt;
    // @ts-expect-error — id is a number, not a string (an unused directive
    // here would mean the combinators erased the schema type to any)
    const bad: string = gadget.id;
    void bad;
  });

  test("literal columns still narrow through scopes when annotated", async () => {
    const widget = (await Gadget.widgets().first())!;
    const kind: "widget" = widget.kind;
    void kind;
    // @ts-expect-error — narrowed away
    const gizmo: "gizmo" = widget.kind;
    void gizmo;
  });

  test("criteria stay type-checked on annotated columns", () => {
    void Gadget.where({ kind: "gizmo" });
    // @ts-expect-error — not a member of the literal union
    void Gadget.where({ kind: "sprocket" });
    // @ts-expect-error — id is a number
    void Gadget.where({ id: "1" });
  });

  test("temporal columns carry comparisons and aggregate types", () => {
    // Comparable arm: Temporal columns compare like numbers/strings do
    void Gadget.where((g) => g.retiredAt.gte(Temporal.Instant.from("2026-01-01T00:00:00Z")));
    void Gadget.where((g) => g.retiredAt.isNull());
    // @ts-expect-error — like is a string operator
    void Gadget.where((g) => g.retiredAt.like("2026%"));
    // @ts-expect-error — a PlainDate is not an Instant
    void Gadget.where((g) => g.retiredAt.gte(Temporal.PlainDate.from("2026-01-01")));
    // min/max return the column's own domain, nullable
    expectTypeOf(Gadget.max((g) => g.retiredAt)).toEqualTypeOf<
      Promise<Temporal.Instant | null>
    >();
    // @ts-expect-error — sum stays numeric; an Instant column cannot sum
    void Gadget.sum((g) => g.retiredAt);
  });

  test("Model.columns carries the ColumnInfo shape", () => {
    const infos = Model.columns(Gadget);
    const meta: Column.Meta = infos[0]!.meta;
    const dbType: string | undefined = meta.dbType;
    void dbType;
    // @ts-expect-error — meta is structured, not a bag of unknowns
    const bogus: number = infos[0]!.meta;
    void bogus;
  });
});
