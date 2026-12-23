# Json is json Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A json column's schema is a plain effect schema and the single authority for what a json value is: no column constructor inside it, conversion is the developer's codec, every json surface (`at`, `contains`, `toJSON`) reads the schema at the type level the way the runtime reads its AST, values enter through the codec at the door, and the polymorphic json layout encodes ids at the layout boundary.

**Architecture:** Four special cases exist today only because a column constructor can appear inside a json schema: the encoder's temporal walk (`temporalsToText`), the needle encoder's reuse of it, `at` reading a field's column kind, and `DeepUntagged` stripping kind brands at depth. This plan deletes all four. `Column.Json` refuses a column constructor at construction and encodes through the schema. Its decoded type carries the schema as an optional phantom beside the `orm/json` brand (`{ readonly [jsonSchemaKey]?: S }`), stripped at every value position by `Column.Untagged`, so the builder and the serializer can reach `S`. A new types-only module, `src/model/JsonShape.ts`, walks `S` by dispatching on `S["ast"]` (the AST class every effect schema interface carries: `Objects`, `Arrays`, `Union`, `Suspend`, else a leaf), the same decision the runtime makes on `_tag`, and yields the key union, the node at a path, the needle subset, and a leaf's wire primitive from its `Encoded` side. `at` takes no column: a path reads as the leaf's codec type, the comparison value encodes through that leaf at the door, and the wire kind is the leaf's encoded JSON primitive (text, float64, boolean); a freeform `Schema.Json` reads as text under any path. The needle encoder recurses through structs and arrays and encodes each leaf through its own node. `Polymorphic` writes a bigint id as its decimal string and every single-column layout restores ids through the target's id kind.

**Tech Stack:** TypeScript, effect Schema 4 beta (`Schema.decodeTo` with `SchemaGetter.transform` for codecs; schema interfaces `Struct<Fields>`, `$Array<S>`, `Tuple<Elements>`, `$Record<Key, Value>`, `Union<Members>`, `NullOr<S>`, `optionalKey<S>`, `suspend<S>`, `decodeTo<To, From>`, `Literal<L>`, `Literals<L>`, `Null`, `Undefined`; AST classes `Objects`, `Arrays`, `Union`, `Suspend`, `Declaration`, `String`, `Number`, `Boolean`, `Literal`; runtime tags of the same names, a codec node carrying `encoding[...].to`), vitest 4, PGlite.

**Spec:** `docs/designing/json.md` grain 1 ("Refuse what stringify would change") and grain 2 ("Builder sugar and typed paths", "`contains` and `has`"), revised by this plan's Task 5 with the ruling of 2026-10-12: json is json; the schema is the authority at both levels; no column argument on the json sugar.

## Global Constraints

- Writing style everywhere: no em dashes, no all-caps emphasis, sparing semicolons, plain voice.
- Never commit: the user commits after each task. Each task ends with a "stop for commit" step naming a suggested subject.
- `pnpm typecheck && pnpm test` green at the end of every task (832 tests at the start; the tree is clean apart from a json.md wording edit and the slice 3 plan).
- Declared over inferred, and the schema is the declaration: the type level and the runtime both read it, never the shape of a value. A json number reads as float64 because JSON's grammar says a number is a double; a string as text; a boolean as boolean; a codec leaf as its encoded side's primitive. Nothing on the json sugar takes a column.
- Refusals in core name the column and the path.
- Scratch probes are deleted once they answer; only properly formed tests live in the repo.
- The codec fixture every test uses for a Temporal inside json:

```ts
import { Schema, SchemaGetter } from "effect";
const InstantText = Schema.String.pipe(
  Schema.decodeTo(Schema.instanceOf(Temporal.Instant), {
    decode: SchemaGetter.transform((text: string) => Temporal.Instant.from(text)),
    encode: SchemaGetter.transform((instant: Temporal.Instant) => instant.toString()),
  }),
);
```

(Verified on this effect build: the struct encodes `{ at: "2026-01-01T00:00:00Z" }`, decodes to an `Instant`, `Schema.encodeUnknownSync(Schema.make(leafNode))(instant)` encodes the leaf alone, the codec's AST is a `Declaration` whose `encoding[0].to._tag` is `"String"`, and `Schema.Literals` is a `Union` of `Literal` nodes.)

## Review Focus

1. **A column constructor under `Schema.Suspend`** (a recursive json schema) cannot be seen at construction; it must still be refused the first time the encoder meets a Temporal there, by the canonical scan naming the path. Pinned in Task 1.
2. **A string-literal union field** (`Schema.Literals(["a", "b"])`) must read as text under `at` at both levels: every member is the same JSON primitive. Pinned in Task 2.
3. **A codec field whose encoded side is not a JSON scalar** (a codec from a struct) is a subtree under `at` and must be refused at both levels, not read as text. Pinned in Tasks 2 and 3.
4. **A needle whose leaf sits under an unknown key** (a key the struct does not declare) must pass through to the scan unchanged, so `contains({ extra: 1 })` works on a struct column and `contains({ extra: Temporal })` is refused by path. Pinned in Task 3.
5. **A polymorphic json ref to a target with `Column.Int64.bigint` ids** must round-trip through lazy load, preload, and `as` routing on FakeAdapter and PGlite, with the id stored as a JSON string. Pinned in Task 4.

## File structure

| File | Responsibility |
|---|---|
| `src/model/Column.ts` | `Column.Json` refuses nested column constructors, encodes through the schema, and carries the schema phantom on its type; `jsonSchemaKey`, `Column.JsonSchemaOf<V>`; `Column.Untagged` strips the phantom; `Column.jsonSchema(column)` reader; `Column.jsonFieldAt` classifies the node at a path by its encoded side; `JsonValue<S>` without `DeepUntagged`; `Info.encodeSubset` built structurally. |
| `src/model/JsonShape.ts` (new, types only) | `Keys<S>`, `NodeAt<S, K>`, `Subset<S>`, `Needle<S>`, `Leaf<S>`, `IsFreeform<S>`, `IsCodec<S>`: the `ast`-dispatched walk the builder and the serializer share. |
| `src/query/JsonText.ts` | `canonical` loses the `temporalAsText` option. |
| `src/model/Relation.ts` | `JsonPredicates<S, Opaque>` keyed on the schema; `TypedAt<S, Opaque>` with no column argument returning `PathRef<Node>`; `FreeformAt`; `jsonPredicatesFor` building the output column from the leaf node. |
| `src/query/Polymorphic.ts`, `src/model/Reflect.ts`, `src/model/Record.ts`, `src/adapters/kysely.ts`, `src/query/Query.ts`, `tests/helpers/FakeAdapter.ts` | `idKind` gains `"bigint"`; `refValue` writes a bigint as text; `convertId` applies to the json layout too. |
| Tests | `tests/runtime/json.test.ts`, `tests/types/json.test-d.ts`, `tests/integration/kysely.test.ts`, `tests/runtime/polymorphic-layouts.test.ts`, `tests/registry/json-canonical/app.ts`, `tests/registry/json-undeclared/app.ts`. |
| Docs | `docs/designing/json.md`, `docs/implemented/derived-values.md`. |

---

### Task 1: A json schema is a plain schema, and its type carries the schema

**Files:**
- Modify: `src/model/Column.ts` (the json section, lines 405 to 580: delete `temporalKindOf`, `temporalsToText`, `temporalTypeNames`; `Column.Json`; `JsonValue`; delete `DeepUntagged`; `Untagged` and `Unkinded` at lines 695 to 705)
- Modify: `src/query/JsonText.ts` (drop `temporalAsText`)
- Test: `tests/runtime/json.test.ts`, `tests/types/json.test-d.ts`, `tests/registry/json-canonical/app.ts`, `tests/registry/json-undeclared/app.ts`

**Interfaces:**
- Consumes: `JsonText.canonical(value, { path? })`, `Schema.encodeUnknownSync`.
- Produces: `Column.Json(schema)` refusing nested column constructors with `Column.Json: a column constructor (Column.<Name>) at path "<path>" ...`; its decoded type `JsonValue<S> & { readonly [jsonSchemaKey]?: S }` branded `orm/json`; `Column.JsonSchemaKey`; `Column.JsonSchemaOf<V>` (the `S` off a json value type, `never` otherwise); `Column.Untagged<V>` and `Column.Unkinded<V>` stripping the phantom with the brands; `Column.jsonSchema(column: Any): Any | undefined` (the json column's schema through `Nullable`); `Column.JsonValue<S> = Exclude<S["Type"], null>`.

- [ ] **Step 1: Rewrite the fixtures and write the failing tests**

In `tests/runtime/json.test.ts`:

1. Replace `import { Schema } from "effect";` with `import { Schema, SchemaGetter } from "effect";` and define `InstantText` from Global Constraints right after the imports.
2. Replace the three fixture lines:

```ts
const Free = Column.Json(Schema.Json);
const Settings = Column.Json(Schema.Struct({ weight: Schema.Number }));
const Stamped = Column.Json(Schema.Struct({ at: InstantText, n: Schema.Number }));
```

3. In `describe("Column.Json decode")`, rename `"a struct schema may declare a temporal field"` to `"a codec field decodes to its instance"` (body unchanged).
4. In `describe("Column.Json encode")`:
   - `"refuses what the schema or stringify would change, naming the path"`: `Optional` becomes `Schema.Struct({ weight: Schema.optional(Schema.Number) })`.
   - Replace `"encodes through the schema, so a declared temporal node is ISO text"` with:

```ts
  test("encodes through the schema, so a codec field is its encoded form", () => {
    expect(
      Column.encode(Stamped, { n: 1, at: Temporal.Instant.from("2026-01-01T00:00:00+00:00") }),
    ).toBe('{"at":"2026-01-01T00:00:00Z","n":1}');
    const Wrapped = Column.Json(
      Schema.Struct({
        at: Schema.NullOr(InstantText),
        days: Schema.Array(InstantText),
        maybe: Schema.optional(InstantText),
      }),
    );
    expect(
      Column.encode(Wrapped, {
        at: Temporal.Instant.from("2026-01-01T00:00:00Z"),
        days: [Temporal.Instant.from("2026-01-02T00:00:00Z")],
        maybe: Temporal.Instant.from("2026-01-03T00:00:00Z"),
      }),
    ).toBe(
      '{"at":"2026-01-01T00:00:00Z","days":["2026-01-02T00:00:00Z"],"maybe":"2026-01-03T00:00:00Z"}',
    );
    expect(Column.encode(Wrapped, { at: null, days: [] })).toBe('{"at":null,"days":[]}');
  });

  test("a Temporal with no codec at its path is refused by the scan, naming the path", () => {
    const Mixed = Column.Json(Schema.Struct({ at: InstantText, extra: Schema.Json }));
    expect(() =>
      Column.encode(Mixed, {
        at: Temporal.Instant.from("2026-01-01T00:00:00Z"),
        extra: { t: Temporal.Duration.from("PT1H") },
      }),
    ).toThrow(/extra\.t: Temporal values are not JSON/);
    // under a recursive schema the walk cannot see the node at construction;
    // the scan still refuses at the path
    type Tree = { readonly at?: unknown; readonly kids: readonly Tree[] };
    const TreeSchema: Schema.Codec<Tree> = Schema.Struct({
      at: Schema.optional(Schema.Json),
      kids: Schema.Array(Schema.suspend(() => TreeSchema)),
    }) as any;
    expect(() =>
      Column.encode(Column.Json(TreeSchema), {
        kids: [{ at: Temporal.Instant.from("2026-01-01T00:00:00Z"), kids: [] }],
      }),
    ).toThrow(/kids\.0\.at: Temporal values are not JSON/);
  });
```

   - Delete `"admits a Temporal only at a declared temporal node, never elsewhere in the same value"`.
5. Add after `describe("Column.Json encode")`:

```ts
describe("Column.Json refuses column constructors inside the schema", () => {
  test("names the constructor and the path, at any depth and under wrappers", () => {
    expect(() => Column.Json(Schema.Struct({ at: Column.Instant }))).toThrow(
      /Column\.Json: a column constructor \(Column\.Instant\) at path "at"; json holds JSON values, so a json schema takes plain Schema nodes, and conversion is a codec \(Schema\.decodeTo\)/,
    );
    expect(() =>
      Column.Json(Schema.Struct({ meta: Schema.Struct({ n: Schema.Array(Column.Int32) }) })),
    ).toThrow(/Column\.Int32\) at path "meta\.n\.\*"/);
    expect(() => Column.Json(Schema.Struct({ w: Schema.NullOr(Column.Float64) }))).toThrow(
      /Column\.Float64\) at path "w"/,
    );
    expect(() => Column.Json(Column.Int32)).toThrow(/Column\.Int32\) at the top level/);
    expect(() => Column.Json(Schema.Record(Schema.String, Column.Boolean))).toThrow(
      /Column\.Boolean\) at path "\*"/,
    );
    expect(() =>
      Column.Json(
        Schema.Struct({
          a: Schema.String,
          b: InstantText,
          c: Schema.Literals(["x", "y"]),
          d: Schema.NullOr(Schema.Number),
        }),
      ),
    ).not.toThrow();
  });
});
```

6. In `describe("Json.canonical")`, delete `"runs the sort after each value's own toJSON when a Temporal is allowed"`.
7. Every remaining `Column.Json(... Column.X ...)` fixture in the file becomes its plain schema: `Column.Int32` and `Column.Float64` become `Schema.Number`, `Column.String` becomes `Schema.String`, `Column.Instant` becomes `InstantText`, `Column.Boolean` becomes `Schema.Boolean`. Lines to touch: 233, 415, the `AtDoc` fixture at 437 to 447, 782 and 783, 827. Tests whose expectations depend on kinds or messages are rewritten in Tasks 2 and 3; leave their bodies and expect them red at the end of this task.

In `tests/types/json.test-d.ts`: the same fixture rewrite (lines 20, 45, 153, 208 to 210) with `InstantText` defined at the top; in `"the constructor takes a schema, always"` keep `void Column.Json(Schema.Struct({ a: Schema.Number }));`. Add to `describe("Column.Json decoded types")`:

```ts
  test("the decoded type carries its schema as a phantom, stripped at every value position", () => {
    type Data = Column.JsonSchemaOf<Doc["data"]>;
    expectTypeOf<Data["Type"]>().toEqualTypeOf<{
      readonly tags: readonly string[];
      readonly weight?: number;
    }>();
    expectTypeOf<Column.JsonSchemaOf<Doc["blob"]>>().toEqualTypeOf<typeof Schema.Json>();
    expectTypeOf<Column.JsonSchemaOf<Doc["id"]>>().toEqualTypeOf<never>();
    // value positions see the plain shape: no brand, no phantom
    expectTypeOf<Column.Untagged<Doc["data"]>>().toEqualTypeOf<{
      readonly tags: readonly string[];
      readonly weight?: number;
    }>();
    expectTypeOf<Column.Untagged<Doc["label"]>>().toEqualTypeOf<string>();
    void Doc.where({ data: { tags: [] } });
  });
```

(`Doc` is the file's existing fixture with `data`, `blob`, `label`, `settings`; match the expected struct type to that fixture's `data` schema.)

In `tests/registry/json-canonical/app.ts` and `tests/registry/json-undeclared/app.ts`: `Schema.Struct({ a: Column.Int32 })` becomes `Schema.Struct({ a: Schema.Number })`.

In `tests/integration/kysely.test.ts` line 2303: `settings: Column.Nullable(Column.Json(Schema.Struct({ at: InstantText })))` with the codec defined beside the `Doc` class (import `SchemaGetter`).

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run tests/runtime/json.test.ts tests/types/json.test-d.ts`
Expected: FAIL. The construction-refusal test fails because nothing throws; the phantom type test fails because `Column.JsonSchemaOf` does not exist.

- [ ] **Step 3: Rewrite the json section of `src/model/Column.ts`**

Delete `temporalKindOf`, `temporalsToText`, and `temporalTypeNames` (lines 425 to 500). Keep the `Node` type and extend it with the codec link:

```ts
    /** A codec node's encoding links; the last link's `to` is the encoded
     * side's node. */
    readonly encoding?: readonly { readonly to: Node }[];
```

Add after `jsonNullMessage`:

```ts
  /** Walks a json schema's AST at construction and refuses a column
   * constructor anywhere inside it, naming it and its path: json holds
   * JSON values, a column constructor names a database column type, and
   * the two are different things. Conversion inside json is a codec
   * (`Schema.decodeTo`). A node under `Schema.suspend` is not reachable
   * here; a Temporal there is refused by the canonical scan when a value
   * meets it. */
  const refuseColumnConstructors = (node: Node, path: string | undefined): void => {
    const kind = node.annotations?.["orm/kind"];
    if (typeof kind === "string") {
      const name = constructorNames[kind as Kind];
      throw new Error(
        `Column.Json: a column constructor (${name}) at ` +
          `${path === undefined ? "the top level" : `path "${path}"`}; json holds JSON ` +
          `values, so a json schema takes plain Schema nodes, and conversion is a codec ` +
          `(Schema.decodeTo).`,
      );
    }
    const under = (step: string | number) => (path === undefined ? `${step}` : `${path}.${step}`);
    for (const member of node.types ?? []) refuseColumnConstructors(member, path);
    for (const [index, element] of (node.elements ?? []).entries())
      refuseColumnConstructors(element, under(index));
    for (const rest of node.rest ?? []) refuseColumnConstructors(rest, under("*"));
    for (const property of node.propertySignatures ?? [])
      refuseColumnConstructors(property.type, under(String(property.name)));
    for (const index of node.indexSignatures ?? []) refuseColumnConstructors(index.type, under("*"));
  };

  /** The constructor a kind was declared with, for refusal messages.
   * Exhaustive over `Kind`, so a new kind cannot be forgotten. */
  const constructorNames: { readonly [kind in Kind]: string } = {
    int16: "Column.Int16",
    int32: "Column.Int32",
    int64: "Column.Int64",
    float32: "Column.Float32",
    float64: "Column.Float64",
    numeric: "Column.Numeric",
    text: "Column.String",
    boolean: "Column.Boolean",
    instant: "Column.Instant",
    plainDateTime: "Column.PlainDateTime",
    plainDate: "Column.PlainDate",
    plainTime: "Column.PlainTime",
    duration: "Column.Duration",
    json: "Column.Json",
  };
```

(Compare against the `Kind` union at the top of the file and add any member it has that this table lacks.)

The phantom, at module level above the namespace (the `unique symbol` pattern Relation.ts uses for `refValue`):

```ts
/** The phantom key a json value type carries its schema under (see
 * Column.Json). Type-level only: no value ever has the property. */
declare const jsonSchemaKey: unique symbol;
```

and inside the namespace:

```ts
  export type JsonSchemaKey = typeof jsonSchemaKey;
  /** The schema a json value type was declared with: what the builder's
   * json predicates and the serializer walk. `never` for any other value. */
  export type JsonSchemaOf<V> = NonNullable<V> extends { readonly [jsonSchemaKey]?: infer S }
    ? S extends Schema.Top
      ? S
      : never
    : never;
```

`Column.Json`:

```ts
  /** A JSON column, wire form canonical text, kind `"json"`. The parsed
   * text decodes through `schema` (unknown keys preserved, so a decoded
   * value still equals its stored row); condition values and record values
   * encode back through it (a codec field becomes its encoded form), then
   * stringify canonically, and the scan refuses what is still not JSON,
   * naming the path. The decoded type is the schema's minus top-level
   * null, carrying the reserved `orm/json` brand the ref surface reads to
   * narrow operators, and the schema itself as an optional phantom the
   * json predicates and the serializer read; every value position strips
   * both (Column.Untagged). A column constructor inside the schema is
   * refused: json holds JSON values. Freeform: `Column.Json(Schema.Json)`. */
  export const Json = <S extends Schema.Top>(
    schema: S,
  ): Schema.brand<
    Schema.declareConstructor<
      JsonValue<S> & { readonly [jsonSchemaKey]?: S },
      JsonValue<S> & { readonly [jsonSchemaKey]?: S },
      readonly [S]
    >,
    "orm/json"
  > => {
    type T = JsonValue<S> & { readonly [jsonSchemaKey]?: S };
    refuseColumnConstructors(schema.ast as Node, undefined);
    const encodeThrough = (value: unknown): unknown =>
      Schema.encodeUnknownSync(schema as any)(value, { onExcessProperty: "preserve" });
    return Schema.declareConstructor<T>()([schema], ([codec]) => (input, ast, options) => {
      // (decode body unchanged)
    })
      .annotate({
        "orm/kind": "json",
        "orm/encode": (value: unknown) => JsonText.canonical(encodeThrough(value)),
      })
      .pipe(Schema.brand("orm/json"));
  };

  /** A json column's decoded value: the schema's type minus top-level
   * null. Nothing under it is a column, so nothing under it is branded. */
  export type JsonValue<S extends Schema.Top> = Exclude<S["Type"], null>;

  /** The schema a json column was declared with, through `Nullable`;
   * undefined for a column that is not a json column. */
  export const jsonSchema = (column: Any): Any | undefined => {
    const valueMember = (node: Node | undefined): Node | undefined => {
      if (node === undefined) return undefined;
      if (node.thunk !== undefined) return valueMember(node.thunk());
      if (node.types !== undefined)
        return valueMember(
          node.types.find((member) => member._tag !== "Null" && member._tag !== "Undefined"),
        );
      return node;
    };
    const declaration = valueMember(column.ast as Node);
    if (declaration?.annotations?.["orm/kind"] !== "json") return undefined;
    const inner = declaration.typeParameters?.[0];
    return inner === undefined ? undefined : (Schema.make(inner as any) as Any);
  };
```

Delete the `"orm/encodeSubset"` annotation (Task 3 rebuilds it) and `DeepUntagged`. In `jsonFieldAt`, replace the `valueMember(column.ast)` and `typeParameters[0]` lines with `let node: Node | undefined = jsonSchema(column)?.ast as Node | undefined;` (Task 2 rewrites the rest).

`Untagged` and `Unkinded` strip the phantom with the brands, by the intersection-splitting trick `Brand.Unbranded` itself uses:

```ts
  type StripJsonSchema<U> = U extends { readonly [jsonSchemaKey]?: unknown }
    ? U extends infer Q & { readonly [jsonSchemaKey]?: infer _ }
      ? Q
      : U
    : U;

  /** The value type with its identity tags, kind brand, and json schema
   * phantom stripped: what criteria and comparison positions accept, so
   * literals and plain values keep working against tagged columns. */
  export type Untagged<V> = StripJsonSchema<V extends Brand.Brand<string> ? Brand.Brand.Unbranded<V> : V>;
```

and wrap `Unkinded`'s result the same way. If the splitting trick does not factor the phantom out of a primitive intersection (`string & { [jsonSchemaKey]?: S }` for `Column.Json(Schema.String)`, pinned by the `label` assertion above), the fallback is an object/primitive fork: for `U extends object`, `Pick<U, Exclude<keyof U, JsonSchemaKey>>` (homomorphic, keeps modifiers); for a primitive intersection, `U extends string ? string : U extends number ? number : U extends boolean ? boolean : U`. Record the ruling in the ledger either way.

In `src/query/JsonText.ts`: remove the `temporalAsText` parameter from `check` and the option from `canonical`; the Temporal arm always refuses. Update the doc comment.

Grep `src/` and `tests/` for `DeepUntagged`, `JsonValue`, and `temporalAsText` and fix each remaining use (expected: none beyond Column.ts and the deleted test).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run tests/runtime/json.test.ts tests/types/json.test-d.ts`
Expected: the construction refusals, codec tests, and the phantom pins PASS. The `at` and `contains` tests under `"at on the json column ref"`, `"at: typed paths"`, and the contains describes FAIL on kinds, messages, and types: Tasks 2 and 3's red state. Note each failing name in the ledger.

- [ ] **Step 5: Typecheck**

Run: `pnpm typecheck`
Expected: `src/` clean. If the phantom leaks into the kysely seam (`Naming.ColumnsMatch` compares `DeclaredColumns`, brands intact), the seam must keep testing `[NonNullable<M>] extends [Brand.Brand<"orm/json">]` before any structural comparison; the pins under `"json columns against the kysely schema seam"` must stay green.

- [ ] **Step 6: Stop for the user to commit**

Suggested subject: `Column.Json: a plain schema, codecs for conversion, the schema on the type`

---

### Task 2: `at` reads the schema at both levels and takes no column

**Files:**
- Create: `src/model/JsonShape.ts`
- Modify: `src/model/Column.ts` (`jsonFieldAt`, lines 610 to 665)
- Modify: `src/model/Relation.ts` (`IsFreeformJson`, `JsonKey`, `JsonAt`, `OutputOf`, `TypedAt`, `UntypedAt`, lines 436 to 520; `JsonPredicates`, line 542; the json arm of `RefOperators`, line 581; `jsonPredicatesFor`, lines 2530 to 2610)
- Test: `tests/runtime/json.test.ts`, `tests/types/json.test-d.ts`, `tests/integration/kysely.test.ts`

**Interfaces:**
- Consumes: `Column.jsonSchema`, `Column.JsonSchemaOf<V>`, `Derived.arrayStep`, `applyDerivation(Derived.at, output, base, { path }, what)`, `DerivedRef<V, Root, Opaque, Kind>`, `Orm.TypeError<Message>`.
- Produces: `JsonShape.Keys<S>`, `JsonShape.NodeAt<S, K>`, `JsonShape.Leaf<S>` (`"text" | "float64" | "boolean" | "subtree" | never`), `JsonShape.IsFreeform<S>`, `JsonShape.IsCodec<S>`; `Column.jsonFieldAt(column, path): { node: Any; kind: "text" | "float64" | "boolean" } | "subtree" | "freeform" | undefined`; `TypedAt<S, Opaque>` and `FreeformAt<Opaque>` with no column argument; the runtime messages below.

- [ ] **Step 1: Write the failing tests**

In `tests/runtime/json.test.ts`, `describe("at on the json column ref")`:

1. The `AtDoc` fixture (after Task 1) is:

```ts
    data: Column.Json(
      Schema.Struct({
        weight: Schema.optional(Schema.Number),
        tags: Schema.Array(Schema.String),
        meta: Schema.Struct({
          at: InstantText,
          note: Schema.String,
          level: Schema.Literals(["low", "high"]),
          pair: Schema.String.pipe(
            Schema.decodeTo(Schema.Struct({ a: Schema.String, b: Schema.String }), {
              decode: SchemaGetter.transform((text: string) => {
                const [a = "", b = ""] = text.split(":");
                return { a, b };
              }),
              encode: SchemaGetter.transform((pair: { a: string; b: string }) => `${pair.a}:${pair.b}`),
            }),
          ),
          nested: Schema.Struct({ a: Schema.String }).pipe(
            Schema.decodeTo(Schema.Struct({ upper: Schema.String }), {
              decode: SchemaGetter.transform((o: { a: string }) => ({ upper: o.a.toUpperCase() })),
              encode: SchemaGetter.transform((o: { upper: string }) => ({ a: o.upper.toLowerCase() })),
            }),
          ),
        }),
        flag: Schema.Boolean,
      }),
    ),
```

   Rows: add `"flag":true` to row 1 and `"flag":false` to rows 2 and 3; every `meta` gains `"level":"low","pair":"x:y","nested":{"a":"q"}`.

2. `weightNode` becomes `kind: "float64"`.
3. Replace `"an explicit output column on a typed path must agree with the field's kind"` with:

```ts
  test("a JSON scalar field reads as its primitive: number as float64, string as text, boolean as boolean", async () => {
    const a = adapter();
    expect((await Doc.on(a).where((d) => d.data.at("flag").eq(true)).all()).map((d) => d.id)).toEqual([1]);
    expect(a.lastSelect().conditions[0]).toMatchObject({ operand: { derived: { kind: "boolean" } } });
    expect((await Doc.on(a).where((d) => d.data.at("meta", "level").eq("low")).all()).map((d) => d.id)).toEqual([1, 2, 3]);
    expect(a.lastSelect().conditions[0]).toMatchObject({ operand: { derived: { kind: "text" } } });
    expect((await Doc.on(a).where((d) => d.data.at("meta", "note").eq("n")).all()).map((d) => d.id)).toEqual([1, 2, 3]);
  });

  test("a codec field takes its decoded type, encodes through the codec at the door, and reads as its encoded primitive", async () => {
    const a = adapter();
    const later = await Doc.on(a)
      .where((d) => d.data.at("meta", "at").gt(Temporal.Instant.from("2026-01-15T00:00:00+00:00")))
      .all();
    expect(later.map((d) => d.id)).toEqual([2]);
    expect(a.lastSelect().conditions[0]).toMatchObject({
      operand: { derived: { args: { path: ["meta", "at"] }, kind: "text" } },
      op: "gt",
      value: "2026-01-15T00:00:00Z",
    });
    // a codec whose encoded side is a string, decoded to a struct: still a text
    // read, and the value is the decoded struct encoded back
    expect((await Doc.on(a).where((d) => d.data.at("meta", "pair").eq({ a: "x", b: "y" })).all()).map((d) => d.id)).toEqual([1, 2, 3]);
    expect(a.lastSelect().conditions[0]).toMatchObject({ op: "eq", value: "x:y" });
  });

  test("a codec field compares as its encoded text: another ISO spelling of the same instant is a different string", async () => {
    const a = new FakeAdapter(
      {
        docs: [
          {
            id: 1,
            data: '{"tags":[],"meta":{"at":"2026-01-01T00:00:00+00:00","note":"n","level":"low","pair":"x:y","nested":{"a":"q"}},"flag":false}',
            blob: null,
          },
        ],
      },
      { models: [Doc] },
    );
    const found = await Doc.on(a)
      .where((d) => d.data.at("meta", "at").eq(Temporal.Instant.from("2026-01-01T00:00:00Z")))
      .all();
    expect(found).toEqual([]); // the stored text is "+00:00", the value encodes to "Z"
    // a cast to the instant is the derived-values plain form, outside the json sugar
    const cast = await Doc.on(a)
      .where((d) => Json.at.output(Column.Instant)(d.data, { path: ["meta", "at"] }).eq(Temporal.Instant.from("2026-01-01T00:00:00Z")))
      .all();
    expect(cast.map((d) => d.id)).toEqual([1]);
    expect(a.lastSelect().conditions[0]).toMatchObject({ operand: { derived: { kind: "instant" } } });
  });

  test("a freeform column reads any path as text", async () => {
    const a = adapter();
    expect((await Doc.on(a).where((d) => d.blob.at("k").eq("1")).all()).map((d) => d.id)).toEqual([1]);
    expect(a.lastSelect().conditions[0]).toMatchObject({
      operand: { derived: { args: { path: ["k"] }, kind: "text" } },
      value: "1",
    });
    expect((await Doc.on(a).where((d) => d.blob.at("k").eq("x")).all()).map((d) => d.id)).toEqual([2]);
    expect(Column.jsonFieldAt(Column.Json(Schema.Struct({ x: Schema.Json })), ["x", "deep"])).toBe("freeform");
  });
```

   (Check `Json.at.output(...)`'s exact call shape against `docs/implemented/derived-values.md` line 289 before running.)

4. Delete `"a freeform column takes the output column explicitly"` (replaced above) and `"a temporal field stored in another ISO spelling still matches eq by value"` (replaced above, with the opposite expectation: the read is text now). In `"a temporal field encodes its comparison value at the door and compares by the kind"`, keep `d.data.at("meta", "at")` with no column; its expectation stays `[2]` since the fixture's stored texts are canonical.
5. Replace `"refuses a path whose field declares no kind, ..."` with:

```ts
  test("refuses a missing path, an empty path, a subtree, and a codec from a struct", () => {
    expect(() => Doc.where((d) => (d.data as any).at("nope").eq(1))).toThrow(
      /at on "data" of AtDoc: the schema says nothing about path "nope"/,
    );
    expect(() => Doc.where((d) => (d.data as any).at("meta", "at", "epochNanoseconds").eq(1))).toThrow(
      /the schema says nothing about path "meta\.at\.epochNanoseconds"/,
    );
    expect(() => Doc.where((d) => (d.data as any).at().eq(1))).toThrow(
      /at on "data" of AtDoc needs at least one path step/,
    );
    expect(() => Doc.where((d) => (d.data as any).at("meta").eq({}))).toThrow(
      /at on "data" of AtDoc: path "meta" yields a json value; extracting a subtree is not supported yet, name a scalar field/,
    );
    expect(() => Doc.where((d) => (d.data as any).at("meta", "nested").eq({ upper: "Q" }))).toThrow(
      /at on "data" of AtDoc: path "meta\.nested" yields a json value/,
    );
  });
```

In `tests/types/json.test-d.ts`, `describe("at: typed paths")`, replace both tests with:

```ts
  test("a path yields a derived ref of the field's decoded type, kinded by its encoded JSON primitive", () => {
    void AtDoc.where((d) => {
      expectTypeOf(d.data.at("weight")).toEqualTypeOf<DerivedRef<number, "column", false, "float64">>();
      expectTypeOf(d.data.at("tags", 0)).toEqualTypeOf<DerivedRef<string, "column", false, "text">>();
      expectTypeOf(d.data.at("meta", "level")).toEqualTypeOf<DerivedRef<"low" | "high", "column", false, "text">>();
      expectTypeOf(d.data.at("flag")).toEqualTypeOf<DerivedRef<boolean, "column", false, "boolean">>();
      expectTypeOf(d.data.at("meta", "at")).toEqualTypeOf<DerivedRef<Temporal.Instant, "column", false, "text">>();
      expectTypeOf(d.data.at("meta", "pair")).toEqualTypeOf<DerivedRef<{ readonly a: string; readonly b: string }, "column", false, "text">>();
      expectTypeOf(d.scores.at("anything")).toEqualTypeOf<DerivedRef<number, "column", false, "float64">>();
      expectTypeOf(d.blob.at("k", 0, "deep")).toEqualTypeOf<DerivedRef<string, "column", false, "text">>();
      return d.data.at("weight").gt(1);
    });
    void AtDoc.where((d) => d.data.at("weight").isNull());
    void AtDoc.where((d) => d.data.at("tags", 0).like("a%"));
    void AtDoc.where((d) => d.data.at("meta", "at").lt(Temporal.Instant.from("2026-01-01T00:00:00Z")));
    void AtDoc.where((d) => d.data.at("meta", "pair").eq({ a: "x", b: "y" }));
    // @ts-expect-error the codec field takes its decoded type, not its text
    void AtDoc.where((d) => d.data.at("meta", "at").lt("2026-01-01T00:00:00Z"));
    // @ts-expect-error not a key of the struct
    void AtDoc.where((d) => d.data.at("wieght").gt(1));
    // @ts-expect-error a codec leaf has no keys of its own
    void AtDoc.where((d) => d.data.at("meta", "at", "epochNanoseconds").gt(1));
    // @ts-expect-error a string key does not index an array
    void AtDoc.where((d) => d.data.at("tags", "first").eq("a"));
    // @ts-expect-error the field is a number, so the value must be one
    void AtDoc.where((d) => d.data.at("weight").gt("2"));
    // @ts-expect-error the json sugar takes no column; a cast is Json.at.output(Column.X)(...)
    void AtDoc.where((d) => d.data.at("weight", Column.Int32).gt(1));
  });

  test("a subtree and a codec from a struct are refused as paths", () => {
    void AtDoc.where((d) => {
      expectTypeOf(d.data.at("meta")).toEqualTypeOf<
        Orm.TypeError<"This path yields a json value; extracting a subtree is not supported yet, name a scalar field">
      >();
      expectTypeOf(d.data.at("meta", "nested")).toEqualTypeOf<
        Orm.TypeError<"This path yields a json value; extracting a subtree is not supported yet, name a scalar field">
      >();
      return d.data.at("weight").gt(1);
    });
    // @ts-expect-error a json column of scalar shape has no paths
    void Doc.where((d) => d.label.at("x").eq("a"));
  });
```

(`Orm` imported; the `AtDoc` type fixture at line 142 mirrors the runtime fixture including `pair` and `nested`. Check `DerivedRef`'s parameter order against Relation.ts line 337.)

In `tests/integration/kysely.test.ts`, `"at filters and orders by a path on both executors, nulls placed by the flag"` (line 2225): `d.settings.at("at")` stays with no column; its expectation stays `[2]` (the stored texts are canonical, so text order is instant order there); add a comment saying so.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run tests/runtime/json.test.ts tests/types/json.test-d.ts`
Expected: FAIL on the IR kinds, the messages, the freeform text read, and the type pins (`JsonShape` does not exist; `at` still takes a column).

- [ ] **Step 3: `src/model/JsonShape.ts`**

```ts
import type { Schema, SchemaAST as AST } from "effect";

// The type-level walk over a json column's schema (json.md "json is
// json"). Dispatches on `S["ast"]`, the AST class every effect schema
// interface carries, which is the same decision the runtime makes on a
// node's `_tag`: Objects and Arrays are structural, a Union looks through
// to its value members, Suspend recurses, everything else is a leaf. A
// codec (`decodeTo`) is tested first, since its `ast` is its TARGET's: it
// is a leaf whatever its target's shape, as the runtime treats any node
// with an encoding link. The two sides cannot disagree, since both read
// the node. Nothing here reads the shape of a value.
namespace JsonShape {
  type Top = Schema.Top;

  /** A freeform json schema (`Schema.Json`): any path, read as text. */
  export type IsFreeform<S extends Top> = Schema.JsonObject extends S["Type"] ? true : false;

  /** A codec: a leaf at both levels. */
  export type IsCodec<S extends Top> = S extends Schema.decodeTo<any, any, any, any> ? true : false;

  type ValueMembers<M> = M extends Schema.Null | Schema.Undefined ? never : M;

  /** The keys a schema node offers as the next path step. */
  export type Keys<S extends Top> = IsFreeform<S> extends true
    ? string | number
    : IsCodec<S> extends true
      ? never
      : S["ast"] extends AST.Objects
        ? S extends Schema.Struct<infer Fields>
          ? Extract<keyof Fields, string>
          : S extends Schema.$Record<infer Key, any>
            ? Extract<Key["Type"], string>
            : never
        : S["ast"] extends AST.Arrays
          ? number
          : S["ast"] extends AST.Union
            ? S extends Schema.Union<infer Members>
              ? Keys<ValueMembers<Members[number]>>
              : never
            : S["ast"] extends AST.Suspend
              ? S extends Schema.suspend<infer Inner>
                ? Keys<Inner>
                : never
              : never;

  /** The schema node one step down. */
  export type NodeAt<S extends Top, K> = IsFreeform<S> extends true
    ? S
    : IsCodec<S> extends true
      ? never
      : S["ast"] extends AST.Objects
        ? S extends Schema.Struct<infer Fields>
          ? K extends keyof Fields
            ? Fields[K]
            : never
          : S extends Schema.$Record<any, infer Value>
            ? Value
            : never
        : S["ast"] extends AST.Arrays
          ? S extends Schema.$Array<infer Element>
            ? Element
            : S extends Schema.Tuple<infer Elements>
              ? K extends keyof Elements
                ? Elements[K]
                : never
              : never
          : S["ast"] extends AST.Union
            ? S extends Schema.Union<infer Members>
              ? NodeAt<ValueMembers<Members[number]>, K>
              : never
            : S["ast"] extends AST.Suspend
              ? S extends Schema.suspend<infer Inner>
                ? NodeAt<Inner, K>
                : never
              : never;

  /** What a leaf reads as on the wire: its encoded side's JSON primitive.
   * A structural node, or a codec encoded as one, is a subtree. `never`
   * when the schema says nothing scalar there. */
  export type Leaf<S extends Top> = IsFreeform<S> extends true
    ? "text"
    : IsCodec<S> extends true
      ? Scalar<S["Encoded"]>
      : S["ast"] extends AST.Objects | AST.Arrays
        ? "subtree"
        : S["ast"] extends AST.Union
          ? S extends Schema.Union<infer Members>
            ? Single<Leaf<ValueMembers<Members[number]>>>
            : never
          : S["ast"] extends AST.Suspend
            ? S extends Schema.suspend<infer Inner>
              ? Leaf<Inner>
              : never
            : Scalar<S["Encoded"]>;
  type Scalar<E> = [E] extends [string]
    ? "text"
    : [E] extends [number]
      ? "float64"
      : [E] extends [boolean]
        ? "boolean"
        : [E] extends [object]
          ? "subtree"
          : never;
  type Single<L> = [L] extends ["text"]
    ? "text"
    : [L] extends ["float64"]
      ? "float64"
      : [L] extends ["boolean"]
        ? "boolean"
        : [L] extends ["subtree"]
          ? "subtree"
          : never;

  /** Any subset of the schema's shape, for `contains`: object members
   * optional, array elements any subset, a leaf as its decoded type (a
   * codec's instance, encoded through its node at the door). */
  export type Subset<S extends Top> = IsFreeform<S> extends true
    ? S["Type"]
    : IsCodec<S> extends true
      ? S["Type"]
      : S["ast"] extends AST.Objects
        ? S extends Schema.Struct<infer Fields>
          ? { readonly [K in keyof Fields]?: Subset<Fields[K]> }
          : S extends Schema.$Record<infer Key, infer Value>
            ? { readonly [K in Key["Type"] & PropertyKey]?: Subset<Value> }
            : S["Type"]
        : S["ast"] extends AST.Arrays
          ? S extends Schema.$Array<infer Element>
            ? readonly Subset<Element>[]
            : S extends Schema.Tuple<infer Elements>
              ? { readonly [I in keyof Elements]?: Elements[I] extends Top ? Subset<Elements[I]> : never }
              : S["Type"]
          : S["ast"] extends AST.Union
            ? S extends Schema.Union<infer Members>
              ? Members[number] extends infer M
                ? M extends Top
                  ? Subset<M>
                  : never
                : never
              : S["Type"]
            : S["ast"] extends AST.Suspend
              ? S extends Schema.suspend<infer Inner>
                ? Subset<Inner>
                : S["Type"]
              : S["Type"];

  /** What `contains` accepts at the top level: a subset, or, for an
   * array-shaped schema, one element whose wire form is a JSON scalar
   * (jsonb's one exception: a primitive is contained in a top-level array
   * holding it; an object or array element is not). */
  export type Needle<S extends Top> =
    | Subset<S>
    | (S extends Schema.$Array<infer Element>
        ? Leaf<Element> extends "text" | "float64" | "boolean"
          ? Element["Type"]
          : never
        : never);
}

export default JsonShape;
```

Verify each interface name against `node_modules/effect/dist/Schema.d.ts` (`Struct`, `$Array`, `$Record`, `Tuple`, `Union`, `suspend`, `decodeTo`, `Null`, `Undefined` are confirmed; `Schema.JsonObject` is used by Relation.ts already). An `optionalKey<S>` field has `S["ast"]`, so it dispatches as its wrapped node; `NullOr<S>` is `Union<[S, Null]>`, so the Union arm looks through it. `Subset` over a `Struct` whose fields include an `optionalKey` keeps `?` from the mapped type, so the subset is optional everywhere regardless.

- [ ] **Step 4: `Column.jsonFieldAt` classifies by the encoded side**

Replace `jsonFieldAt` in `src/model/Column.ts`:

```ts
  /** What a json column's schema says at a path, the runtime twin of
   * JsonShape: the leaf node with the wire primitive its encoded side is
   * (a codec's last encoding link decides; a string literal union is text),
   * `"subtree"` for a struct or array node or a codec encoded as one,
   * `"freeform"` once the walk enters a `Schema.Json` node (any path there
   * reads as text), or undefined when the schema says nothing (a missing
   * key, a scalar reached early, a codec leaf stepped into, an encoded
   * side that is not a JSON scalar). Walks `Objects`, `Arrays`, the value
   * member of unions, and `Suspend`; never steps into a codec. */
  export const jsonFieldAt = (
    column: Any,
    path: readonly (string | number)[],
  ):
    | { readonly node: Any; readonly kind: "text" | "float64" | "boolean" }
    | "subtree"
    | "freeform"
    | undefined => {
    const valueMember = (node: Node | undefined): Node | undefined => {
      if (node === undefined) return undefined;
      if (node.thunk !== undefined) return valueMember(node.thunk());
      if (node.types !== undefined)
        return valueMember(
          node.types.find((member) => member._tag !== "Null" && member._tag !== "Undefined"),
        );
      return node;
    };
    const freeform = (node: Node | undefined): boolean => node === (Schema.Json.ast as Node);
    let node: Node | undefined = jsonSchema(column)?.ast as Node | undefined;
    for (const step of path) {
      node = valueMember(node);
      if (node === undefined) return undefined;
      if (freeform(node)) return "freeform";
      if (node.encoding !== undefined) return undefined; // a codec is a leaf
      if (node._tag === "Objects") {
        const property = node.propertySignatures?.find((p) => p.name === `${step}`);
        node = property?.type ?? node.indexSignatures?.[0]?.type;
      } else if (node._tag === "Arrays") {
        const index = Derived.arrayStep(step);
        if (index === undefined) return undefined;
        node = (index >= 0 ? node.elements?.[index] : undefined) ?? node.rest?.[0];
      } else return undefined;
    }
    const leaf = valueMember(node);
    if (freeform(leaf)) return "freeform";
    const kind = primitiveOf(node);
    return kind === undefined
      ? undefined
      : kind === "subtree"
        ? "subtree"
        : { node: Schema.make(leaf as any) as Any, kind };
  };

  /** The wire primitive a node's encoded side is, every union member
   * agreeing; `"subtree"` for a structural node. */
  const primitiveOf = (
    node: Node | undefined,
  ): "text" | "float64" | "boolean" | "subtree" | undefined => {
    if (node === undefined) return undefined;
    if (node.thunk !== undefined) return primitiveOf(node.thunk());
    if (node.types !== undefined) {
      const members = node.types
        .filter((member) => member._tag !== "Null" && member._tag !== "Undefined")
        .map(primitiveOf);
      return members.length > 0 && members.every((member) => member === members[0])
        ? members[0]
        : undefined;
    }
    if (node.encoding !== undefined)
      return primitiveOf(node.encoding[node.encoding.length - 1]!.to);
    switch (node._tag) {
      case "String":
        return "text";
      case "Number":
        return "float64";
      case "Boolean":
        return "boolean";
      case "Literal": {
        const literal = (node as { readonly literal?: unknown }).literal;
        return typeof literal === "string"
          ? "text"
          : typeof literal === "number"
            ? "float64"
            : typeof literal === "boolean"
              ? "boolean"
              : undefined;
      }
      case "Objects":
      case "Arrays":
        return "subtree";
      default:
        return undefined;
    }
  };
```

`Schema.Json.ast` identity: the `"freeform"` pin in Step 1 checks that effect hands out one AST object for `Schema.Json`; if it does not, detect freeform by a `Declaration` node whose annotations identify it (read `Schema.Json.ast.annotations` once and compare the identifier), and ledger the ruling.

- [ ] **Step 5: The sugar, runtime**

In `src/model/Relation.ts`, `jsonPredicatesFor`: the `at` arm takes path steps only (no `isSchema` probe, no `explicit`):

```ts
    at: (...path: readonly (string | number)[]) => {
      if (path.length === 0) throw new Error(`${what} needs at least one path step.`);
      const shown = path.join(".");
      const field = Column.jsonFieldAt(schema, path);
      if (field === "subtree")
        throw new Error(
          `${what}: path "${shown}" yields a json value; extracting a subtree is not ` +
            `supported yet, name a scalar field.`,
        );
      if (field === undefined)
        throw new Error(`${what}: the schema says nothing about path "${shown}".`);
      // The derivation's output is the leaf itself, given the wire kind its
      // encoded side is and the leaf's own encode, so a comparison value
      // encodes through the codec at the door and a result decodes back
      // through it. A freeform path reads as text.
      const output =
        field === "freeform"
          ? Column.String
          : field.node.annotate({
              "orm/kind": field.kind,
              "orm/encode": (value: unknown) => Schema.encodeUnknownSync(field.node as any)(value),
            });
      return applyDerivation(Derived.at, output, base, { path }, what);
    },
```

(`Schema` must be imported in Relation.ts if it is not; check the file's imports.)

- [ ] **Step 6: The sugar, types**

In `src/model/Relation.ts`, replace `IsFreeformJson`, `JsonKey`, `JsonAt`, `OutputOf`, `TypedAt`, `UntypedAt`, and `JsonPredicates` (lines 436 to 549) with:

```ts
import type JsonShape from "./JsonShape.js";

/** The ref a path yields: the leaf's decoded type, kinded by its encoded
 * JSON primitive; a subtree is refused by type. */
type PathRef<N extends Schema.Top, Opaque extends boolean> = JsonShape.Leaf<N> extends "subtree"
  ? Orm.TypeError<"This path yields a json value; extracting a subtree is not supported yet, name a scalar field">
  : JsonShape.Leaf<N> extends "text" | "float64" | "boolean"
    ? DerivedRef<N["Type"], "column", Opaque, JsonShape.Leaf<N>>
    : Orm.TypeError<"The schema says nothing scalar at this path">;

type TypedAt<S extends Schema.Top, Opaque extends boolean> = {
  at<K1 extends JsonShape.Keys<S>>(k1: K1): PathRef<JsonShape.NodeAt<S, K1>, Opaque>;
  at<K1 extends JsonShape.Keys<S>, K2 extends JsonShape.Keys<JsonShape.NodeAt<S, K1>>>(
    k1: K1,
    k2: K2,
  ): PathRef<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>, Opaque>;
  at<
    K1 extends JsonShape.Keys<S>,
    K2 extends JsonShape.Keys<JsonShape.NodeAt<S, K1>>,
    K3 extends JsonShape.Keys<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>>,
  >(
    k1: K1,
    k2: K2,
    k3: K3,
  ): PathRef<JsonShape.NodeAt<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>, K3>, Opaque>;
  at<
    K1 extends JsonShape.Keys<S>,
    K2 extends JsonShape.Keys<JsonShape.NodeAt<S, K1>>,
    K3 extends JsonShape.Keys<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>>,
    K4 extends JsonShape.Keys<JsonShape.NodeAt<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>, K3>>,
  >(
    k1: K1,
    k2: K2,
    k3: K3,
    k4: K4,
  ): PathRef<
    JsonShape.NodeAt<JsonShape.NodeAt<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>, K3>, K4>,
    Opaque
  >;
};

/** A freeform column: any path, read as text. */
type FreeformAt<Opaque extends boolean> = {
  at(
    ...path: readonly [string | number, ...(string | number)[]]
  ): DerivedRef<string, "column", Opaque, "text">;
};

type JsonPredicates<S extends Schema.Top, Opaque extends boolean = false> = {
  /** jsonb `@>`: the column contains the needle (json.md grain 2's quirk
   * table; the matcher mirrors Postgres). */
  contains(needle: JsonShape.Needle<S>): Where<Opaque>;
  /** jsonb `?`: a top-level key of an object, an element of a string
   * array, or the string scalar itself. */
  has(key: string): Where<Opaque>;
} & (JsonShape.IsFreeform<S> extends true ? FreeformAt<Opaque> : TypedAt<S, Opaque>);
```

and in the json arm of `RefOperators` (line 581): `JsonPredicates<Column.JsonSchemaOf<V>, Opaque>`. Delete `JsonSubset`, `JsonNeedle`, and `JsonPrimitive` from Relation.ts in the same edit (their only consumer was `JsonPredicates`); the contains type pins keep compiling against `JsonShape.Needle`.

- [ ] **Step 7: Run the tests to verify they pass**

Run: `pnpm vitest run tests/runtime/json.test.ts tests/types/json.test-d.ts tests/integration/kysely.test.ts`
Expected: PASS for every `at` test and the type pins. If `expectTypeOf(...).toEqualTypeOf<DerivedRef<...>>()` fails on the `Opaque` parameter, read `JsonPredicates`'s `Opaque` through to `PathRef` as written. The contains runtime tests still fail on the needle encoder: Task 3.

- [ ] **Step 8: Full verification**

Run: `pnpm typecheck && pnpm test`
Expected: clean apart from the contains tests Task 3 owns; note them.

- [ ] **Step 9: Stop for the user to commit**

Suggested subject: `at: the schema at both levels, codec types at the door, no column`

---

### Task 3: The `contains` needle encodes through the schema's leaves

**Files:**
- Modify: `src/model/Column.ts` (the `orm/encodeSubset` annotation and a new `encodeSubset` walk beside `Column.Json`)
- Test: `tests/runtime/json.test.ts`, `tests/types/json.test-d.ts`

**Interfaces:**
- Consumes: `Column.jsonSchema`, `Schema.make(node)`, `Schema.encodeUnknownSync`, `JsonText.canonical`, `JsonShape.Needle<S>` (Task 2).
- Produces: `Info.encodeSubset` (unchanged signature `(value: unknown) => string`) built by `encodeSubset(node, value)`.

- [ ] **Step 1: Write the failing tests**

In `tests/runtime/json.test.ts`, `describe("contains and has on the json column ref")`:

1. The `Doc` fixture becomes `data: Column.Json(Schema.Struct({ tags: Schema.Array(Schema.String), meta: Schema.Struct({ at: InstantText }) }))`.
2. Rename `"contains takes a subset of the shape, encoded canonically with declared temporal nodes as text"` to `"contains takes a subset of the shape, each leaf encoded through its own node"` (body unchanged).
3. Rename `"a one-element needle on an array-shaped column converts its declared temporal nodes"` to `"a one-element needle on an array-shaped column encodes through the element node"`; the `Log` fixture becomes `events: Column.Json(Schema.Array(Schema.Struct({ at: InstantText, n: Schema.Number })))` and `stamps: Column.Json(Schema.Array(InstantText))`.
4. Add:

```ts
  test("a needle leaf under an unknown key passes to the scan unchanged", async () => {
    const a = adapter();
    expect((await Doc.on(a).where((d) => d.data.contains({ extra: 1 } as any)).all()).map((d) => d.id)).toEqual([]);
    expect(json(a.lastSelect().conditions)).toEqual([
      { custom: "orm.json.contains", args: { column: "data", value: '{"extra":1}' } },
    ]);
    expect(() =>
      Doc.where((d) => d.data.contains({ extra: Temporal.Instant.from("2026-01-01T00:00:00Z") } as any)),
    ).toThrow(/extra: Temporal values are not JSON/);
    // a codec leaf given the wrong shape is the codec's own refusal
    expect(() => Doc.where((d) => d.data.contains({ meta: { at: 5 } } as any))).toThrow();
  });

  test("a codec from a struct is a leaf, encoded whole", async () => {
    class Wrapped extends Model.define("WrappedDoc", "docs", {
      id: Column.Int32,
      data: Column.Json(
        Schema.Struct({
          nested: Schema.Struct({ a: Schema.String }).pipe(
            Schema.decodeTo(Schema.Struct({ upper: Schema.String }), {
              decode: SchemaGetter.transform((o: { a: string }) => ({ upper: o.a.toUpperCase() })),
              encode: SchemaGetter.transform((o: { upper: string }) => ({ a: o.upper.toLowerCase() })),
            }),
          ),
        }),
      ),
    }).base() {}
    const a = new FakeAdapter({ docs: [{ id: 1, data: '{"nested":{"a":"q"}}' }] }, { models: [Wrapped] });
    expect((await Wrapped.on(a).where((d) => d.data.contains({ nested: { upper: "Q" } })).all()).map((d) => d.id)).toEqual([1]);
    expect(json(a.lastSelect().conditions)).toEqual([
      { custom: "orm.json.contains", args: { column: "data", value: '{"nested":{"a":"q"}}' } },
    ]);
  });
```

In `tests/types/json.test-d.ts`, `describe("contains and has types")`: the `Scores` fixture becomes `list: Column.Json(Schema.Array(Schema.Number))`, `events: Column.Json(Schema.Array(Schema.Struct({ at: InstantText, n: Schema.Number })))`, `stamps: Column.Json(Schema.Array(InstantText))`; existing assertions stay. Add:

```ts
    // a codec leaf is its decoded type in the needle, never a partial of its members
    void AtDoc.where((d) => d.data.contains({ meta: { at: Temporal.Instant.from("2026-01-01T00:00:00Z") } }));
    // @ts-expect-error a codec leaf is not written as its text
    void AtDoc.where((d) => d.data.contains({ meta: { at: "2026-01-01T00:00:00Z" } }));
    // @ts-expect-error a codec leaf is not a partial of its members
    void AtDoc.where((d) => d.data.contains({ meta: { at: { epochNanoseconds: 1n } } }));
    // a codec from a struct is a leaf too: its decoded struct, whole
    void AtDoc.where((d) => d.data.contains({ meta: { nested: { upper: "Q" } } }));
    // @ts-expect-error a codec from a struct is not a partial of its decoded fields
    void AtDoc.where((d) => d.data.contains({ meta: { nested: {} } }));
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run tests/runtime/json.test.ts tests/types/json.test-d.ts`
Expected: FAIL: `contains` throws "not a json column" (the annotation was deleted in Task 1). The type pins pass already if Task 2's `JsonShape.Needle` is right; if the `nested: {}` pin does not error, `IsCodec` is not matching `decodeTo` on this build and the fix is in `JsonShape`, not here.

- [ ] **Step 3: The structural needle encoder**

In `src/model/Column.ts`, beside `Column.Json`:

```ts
  /** Encodes any SUBSET of a json schema's shape, the runtime twin of
   * JsonShape.Subset: recurses through structs (declared keys only; an
   * unknown key passes as is for the scan to judge) and arrays (elements
   * by position, the rest node otherwise; a non-array value under an array
   * node is the containment needle's one-element form and walks as the
   * element would), looks through nullable and optional unions, and
   * encodes every leaf through its own node, so a codec field's instance
   * becomes its encoded form while a partial never meets whole-value
   * validation. A codec node (any node with an encoding link) is a leaf,
   * encoded whole, whatever its target's shape. */
  const encodeSubset = (node: Node | undefined, value: unknown): unknown => {
    if (node === undefined || value === null || value === undefined) return value;
    if (node.thunk !== undefined) return encodeSubset(node.thunk(), value);
    if (node.types !== undefined) {
      const members = node.types.filter(
        (member) => member._tag !== "Null" && member._tag !== "Undefined",
      );
      const member =
        members.length === 1
          ? members[0]
          : members.find((candidate) =>
              Array.isArray(value)
                ? candidate._tag === "Arrays"
                : typeof value === "object"
                  ? candidate._tag === "Objects"
                  : candidate._tag !== "Arrays" && candidate._tag !== "Objects",
            );
      return encodeSubset(member, value);
    }
    if (node.encoding !== undefined)
      return Schema.encodeUnknownSync(Schema.make(node as any) as any)(value);
    if (node._tag === "Arrays") {
      const elements = node.elements ?? [];
      const rest = node.rest ?? [];
      if (!Array.isArray(value)) return encodeSubset(elements[0] ?? rest[0], value);
      return value.map((element, index) => encodeSubset(elements[index] ?? rest[0], element));
    }
    if (node._tag === "Objects") {
      if (typeof value !== "object" || Array.isArray(value)) return value;
      const members = value as { readonly [key: string]: unknown };
      const out: { [key: string]: unknown } = {};
      const index = node.indexSignatures?.[0];
      for (const key of Object.keys(members)) {
        const property = node.propertySignatures?.find((p) => p.name === key);
        out[key] = encodeSubset(property?.type ?? index?.type, members[key]);
      }
      return out;
    }
    return Schema.encodeUnknownSync(Schema.make(node as any) as any)(value);
  };
```

The `encoding` check comes before the structural arms on purpose, matching `JsonShape`'s `IsCodec` first. In `Column.Json`'s annotations restore:

```ts
        "orm/encodeSubset": (value: unknown) =>
          JsonText.canonical(encodeSubset(schema.ast as Node, value)),
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run tests/runtime/json.test.ts tests/types/json.test-d.ts`
Expected: PASS.

- [ ] **Step 5: Full verification**

Run: `pnpm typecheck && pnpm test`
Expected: clean and green.

- [ ] **Step 6: Stop for the user to commit**

Suggested subject: `contains: the needle through the schema's leaves at both levels`

---

### Task 4: The polymorphic json layout encodes ids at the layout boundary

**Files:**
- Modify: `src/model/Reflect.ts` (`idKind`, line 259), `src/query/Query.ts` (line 334, the `idKind` union), `src/query/Polymorphic.ts` (`refValue`, `convertId`), `src/model/Record.ts` (line 1815), `src/adapters/kysely.ts` (line 843), `tests/helpers/FakeAdapter.ts` (line 195)
- Test: `tests/runtime/polymorphic-layouts.test.ts`, `tests/integration/kysely.test.ts`

**Interfaces:**
- Consumes: `Reflect_.idKind(cls)`, `Polymorphic.read`, `Polymorphic.refValue`, `Polymorphic.convertId`.
- Produces: `idKind: "number" | "bigint" | "string"`; `refValue` writing a bigint id as its decimal string under the json layout; `convertId` applied under every single-column layout.

- [ ] **Step 1: Write the failing tests**

In `tests/runtime/polymorphic-layouts.test.ts`, add after the `Badge` class:

```ts
class Ledger extends Model.define("Ledger", "ledgers", {
  id: Column.Int64.bigint,
  name: Column.String,
}).base() {
  badges = Association.hasMany(BigBadge, { as: (b) => b.subject });
}

class BigBadge extends Model.define("BigBadge", "big_badges", {
  id: Column.Int32,
  label: Column.String,
}).base() {
  subject = Association.belongsTo([Ledger, Owner], { layout: "json" });
}
```

and a describe:

```ts
describe("bigint ids under the json layout", () => {
  const big = "9007199254740993"; // 2^53 + 1: a JSON number would round it
  const adapter = () =>
    new FakeAdapter(
      {
        ledgers: [{ id: BigInt(big), name: "L" }],
        owners: [{ id: 1, name: "a" }],
        big_badges: [
          { id: 1, subject_ref: `{"id":"${big}","type":"Ledger"}`, label: "gold" },
          { id: 2, subject_ref: '{"id":1,"type":"Owner"}', label: "silver" },
        ],
      },
      { models: [Ledger, Owner, BigBadge] },
    );

  test("the ref stores the id as a JSON string and restores it as a bigint", async () => {
    const a = adapter();
    const ledger = (await Ledger.on(a).find(BigInt(big)))!;
    const routed = await ledger.badges;
    expect(routed.map((b) => b.label)).toEqual(["gold"]);
    expect(a.lastSelect().conditions[0]).toMatchObject({
      operand: { column: "subject_ref" },
      op: "eq",
      value: `{"id":"${big}","type":"Ledger"}`,
    });
    const badge = (await BigBadge.on(a).find(1))!;
    const subject = await badge.subject;
    expect(Model.is(subject, Ledger) && subject.id === BigInt(big)).toBe(true);
    expect(a.lastSelect().conditions[0]).toMatchObject({ operand: { column: "id" }, op: "eq", value: BigInt(big) });
  });

  test("preloading resolves the bigint target on the has side and the belongs side", async () => {
    const a = adapter();
    const [gold] = await BigBadge.on(a).includes({ subject: {} }).where({ id: 1 }).all();
    expect(Model.is(gold!.subject, Ledger) && gold!.subject.name).toBe("L");
    const withBadges = (await Ledger.on(a).includes({ badges: {} }).find(BigInt(big)))!;
    expect(withBadges.badges.map((b) => b.id)).toEqual([1]);
  });
});
```

In `tests/integration/kysely.test.ts`, inside the polymorphic layouts block that creates `poly_badges` (line 515 onward), add a `big_owners (id bigint primary key, name text)` table and a `big_badges (id integer primary key, subject_ref jsonb, label text)` table, the two classes above adapted to those tables (`BigOwner` with `Column.Int64.bigint`), seed one owner with id `9007199254740993` and one badge with `subject_ref: '{"id":"9007199254740993","type":"BigOwner"}'`, and pin: the lazy `subject` load resolves the owner, the `badges` routing from the owner finds the badge, and `includes({ subject: {} })` serves it.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run tests/runtime/polymorphic-layouts.test.ts -t "bigint ids"`
Expected: FAIL: the routing condition carries `"id":9007199254740993` as a number (`Json.canonical` of a bigint throws, or the value is numeric), and the lazy load compares a string id against a bigint row.

- [ ] **Step 3: Implement**

`src/model/Reflect.ts`, `idKind`:

```ts
  const idKinds = new WeakMap<object, "number" | "bigint" | "string">();
  export const idKind = (cls: any): "number" | "bigint" | "string" => {
    const cached = idKinds.get(cls);
    if (cached) return cached;
    const schema = of(cls).columns["id"];
    let kind: "number" | "bigint" | "string" = "number";
    if (schema)
      try {
        const decoded: unknown = Schema.decodeUnknownSync(schema as any)(0);
        if (typeof decoded === "bigint") kind = "bigint";
      } catch {
        kind = "string";
      }
    idKinds.set(cls, kind);
    return kind;
  };
```

`src/query/Query.ts` line 334: `readonly idKind: "number" | "bigint" | "string";`.

`src/query/Polymorphic.ts`:

```ts
  /** The stored value referencing (type, id) under a SINGLE-COLUMN layout,
   * in WIRE form: delimited text, or canonical json text. JSON holds no
   * bigint, so a bigint id is written as its decimal string; `convertId`
   * restores it through the target's id kind on the way back. */
  export const refValue = (
    ref: Extract<Query.PolymorphicRef, { column: string }>,
    type: string,
    id: unknown,
  ): unknown =>
    ref.layout === "delimited"
      ? `${type}${ref.delimiter}${String(id)}`
      : Json.canonical({ type, id: typeof id === "bigint" ? id.toString() : id });

  /** Restores a single-column ref's id to the target's native id type:
   * delimited text, or the json string a bigint id was written as. */
  export const convertId = (
    idKind: "number" | "bigint" | "string",
    id: unknown,
  ): unknown =>
    idKind === "number" ? Number(id) : idKind === "bigint" ? BigInt(id as string | number | bigint) : String(id);
```

At the three read sites (`Record.ts` 1815, `kysely.ts` 843, `FakeAdapter.ts` 195), replace the `ref.layout === "delimited" ? convertId(...) : parsed.id` fork with an unconditional `Polymorphic.convertId(idKind, parsed.id)` for the two single-column layouts, keeping the columns layout's raw id. Update the comment at each site: "Single-column refs carry the id as text (delimited) or as JSON (a bigint as its string); restore the native type."

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run tests/runtime/polymorphic-layouts.test.ts tests/integration/kysely.test.ts`
Expected: PASS. If the FakeAdapter `as` routing match compares `String(child["id"]) === String(id)`, a bigint and its string already agree; if the lazy load's `in` or `eq` against a bigint row fails in the matcher, check `equalByKind` for `int64` (slice 2's `Column.numberOf` compares by the number denoted and should accept a bigint).

- [ ] **Step 5: Full verification**

Run: `pnpm typecheck && pnpm test`
Expected: clean and green.

- [ ] **Step 6: Stop for the user to commit**

Suggested subject: `Polymorphic json layout: bigint ids as JSON strings`

---

### Task 5: The record, and an independent review

**Files:**
- Modify: `docs/designing/json.md`: grain 1 "Refuse what stringify would change" (lines 227 to 256), grain 2 "Builder sugar and typed paths" (lines 509 to 536), a new "## Revised 2026-10-12: json is json" section before "## As built, slice 1", and "## As built, json is json (2026-10-12)" after the slice 2 section.
- Modify: `docs/implemented/derived-values.md` (the "Kind brands" bullet at lines 926 to 940, the `Column.Json(Schema.Struct({ weight: Column.Int32 }))` example at 524 to 531, the `Json.at` bullet at 946 to 950).

- [ ] **Step 1: The revision section in `docs/designing/json.md`**

Insert before "## As built, slice 1":

```markdown
## Revised 2026-10-12: json is json

A json column's schema is a plain effect schema, and it is the single
authority for what a json value is, at the type level and at runtime. A
column constructor (`Column.Instant`, `Column.Int32`) names a database
column type, and a json field is not a database column, so `Column.Json`
refuses one inside its schema at construction, naming it and the path.
Conversion inside a json value is the developer's codec, in both
directions:

```ts
const InstantText = Schema.String.pipe(
  Schema.decodeTo(Schema.instanceOf(Temporal.Instant), {
    decode: SchemaGetter.transform((text) => Temporal.Instant.from(text)),
    encode: SchemaGetter.transform((instant) => instant.toString()),
  }),
);
data: Column.Json(Schema.Struct({ at: InstantText }))
```

What follows. The encoder is the schema's encode then canonical text,
and the scan refuses whatever is still not JSON (a Temporal there means
the codec has no encode direction). The decoded type carries the schema
as an optional phantom beside the `orm/json` brand, stripped at every
value position, so the builder and the serializer can read it; a shared
types-only walk (`JsonShape`) dispatches on the AST class each schema
interface carries, the same decision the runtime makes on a node's tag,
so the two cannot drift and nothing ever reads the shape of a value. A
codec is a leaf at both levels whatever its target's shape.

`at` takes no column. A path reads as the leaf's decoded type (an
`Instant` for the codec above), the comparison value encodes through the
leaf's codec at the door, a result decodes back through it, and the wire
read is the leaf's encoded JSON primitive: text, float64 (a json number
is a double by the JSON grammar), or boolean. A freeform `Schema.Json`
reads any path as text. A subtree, or a codec whose encoded side is not
a JSON scalar, is refused at both levels. The comparison happens on the
stored JSON: an `Instant` compares as its ISO text, which orders
chronologically for canonical UTC text and not across mixed offsets. A
database cast on top of a path is a derivation with an output column,
the derived-values plain form `Json.at.output(Column.Instant)(r.data, {
path })`, outside the json sugar.

The `contains` needle is any subset of the schema's shape with a codec
leaf written as its decoded type; the encoder recurses through structs
and arrays and encodes each leaf through its own node, so a partial never
meets whole-value validation and a codec leaf still converts.

Nothing under a json value is branded any more, so `Column.JsonValue<S>`
is the schema's type minus top-level null and `DeepUntagged` is gone.

The polymorphic json layout is the one place a column value lives inside
json, and that is a layout concern: `Polymorphic.refValue` writes a
bigint id as its decimal string and every single-column layout restores
ids through the target's id kind (`number`, `bigint`, `string`).
`Column.Json` never learns about ids.

This supersedes "A schema that declares rich nodes does not run the
scan" under grain 1, the declared-field-kind reading and the explicit
output column under grain 2, and the per-path Temporal admission and
`DeepUntagged` recorded in the slice 1 and 2 as-built sections, which
stand as history.
```

Then edit the superseded paragraphs in place with a one-line pointer each: in "Refuse what stringify would change", replace the paragraph starting "A schema that declares rich nodes does not run the scan" with "Revised 2026-10-12: the scan always runs; see "Revised 2026-10-12: json is json"." In "Builder sugar and typed paths", replace the paragraph starting "Typed paths index the column's schema" with "Revised 2026-10-12: typed paths walk the schema itself at both levels, take no column, and read a codec leaf as its decoded type; see "Revised 2026-10-12: json is json"."

- [ ] **Step 2: The as-built section**

Append after the slice 2 as-built section (and its review paragraph), before "## Deliberately not doing":

```markdown
## As built, json is json (2026-10-12)

Built as revised. `Column.Json` walks its schema's AST at construction
and refuses an `orm/kind` node anywhere; a node under `Schema.suspend` is
out of reach there and is caught by the scan on the first value.
`temporalsToText`, the per-path admission, `Json.canonical`'s
`temporalAsText` option, `DeepUntagged`, and the explicit-column `at`
overloads are deleted. The decoded type is `JsonValue<S> & { readonly
[jsonSchemaKey]?: S }` under the brand; `Column.JsonSchemaOf<V>` reads it
and `Column.Untagged` strips it. `src/model/JsonShape.ts` holds `Keys`,
`NodeAt`, `Leaf`, `Subset`, `Needle`, `IsFreeform`, and `IsCodec`,
dispatching on `S["ast"]` with a codec (`decodeTo`) tested first since
its `ast` is its target's. `Column.jsonSchema` reads the declared schema
through `Nullable`; `Column.jsonFieldAt` is the runtime twin, returning
the leaf node with its wire kind, `"subtree"`, `"freeform"`, or nothing,
following a codec's last encoding link to classify by the encoded side
and never stepping into a codec. The derivation's output for a path is
the leaf schema annotated with that kind and the leaf's own encode, so
values encode through the codec at the door and results decode back
through it. `encodeSubset` recurses and encodes leaves through
`Schema.make(node)`, a codec node whole. `idKind` gained `"bigint"`,
`refValue` writes a bigint id as a JSON string, and `convertId` runs
under both single-column layouts.
```

Add the review outcome lines after the review runs.

- [ ] **Step 3: `docs/implemented/derived-values.md`**

In the "Kind brands" bullet (line 926), replace "A json column's value strips kind brands at every depth (`Column.JsonValue`, `DeepUntagged`, freeform short-circuited): a Column constructor inside a json schema declares the field's kind for `at`, but a json field is not a column." with "Revised 2026-10-12 (json.md "json is json"): a column constructor is refused inside a json schema, so nothing under a json value is branded and `DeepUntagged` is gone; `at` reads the schema's leaf at both levels and takes no column." Update the example at lines 524 to 531 to `Column.Json(Schema.Struct({ weight: Schema.Number }))` with `r.data.at("weight")` reading as float64, and the `Json.at` bullet (946 to 950) to say the sugar is the typed application over the schema and `Json.at.output(Column.X)(r.data, { path })` is the cast.

- [ ] **Step 4: Run the independent review**

Run `/code-review` at high effort over the diff of Tasks 1 to 4. Re-grade by effect; Critical and Important enter one fix pass, each fix with a failing test first; minors are ledgered and reported. Re-run `pnpm typecheck && pnpm test`.

- [ ] **Step 5: Stop for the user to commit**

Suggested subject: `Json is json as built`

---

## Self-review notes

Spec coverage against the revision: refusal at construction and the schema phantom (Task 1), the type-level walk and `at` with no column over the codec type (Task 2), the structural needle at both levels with the codec-from-a-struct corner closed by `IsCodec` and the encoding-link check (Tasks 2 and 3), polymorphic id encoding at the layout boundary (Task 4), docs (Task 5). Review Focus pins: 1 in Task 1 (the suspend fixture), 2 in Task 2 (`meta.level`), 3 in Tasks 2 and 3 (`meta.nested`), 4 in Task 3, 5 in Task 4.

Type consistency: `Column.JsonSchemaKey`, `Column.JsonSchemaOf<V>`, `Column.jsonSchema`, `Column.jsonFieldAt` returning `{ node, kind } | "subtree" | "freeform" | undefined` (Column.ts); `JsonShape.Keys/NodeAt/Leaf/Subset/Needle/IsFreeform/IsCodec` (JsonShape.ts); `PathRef<N, Opaque>`, `TypedAt<S, Opaque>`, `FreeformAt<Opaque>`, `JsonPredicates<S, Opaque>` keyed on the schema (Relation.ts; `JsonSubset`, `JsonNeedle`, `JsonPrimitive`, `IsFreeformJson`, `JsonKey`, `JsonAt`, `OutputOf`, `UntypedAt` deleted in Task 2); `idKind` three-way everywhere it is typed; `convertId` taking the three-way kind. Slice 3 consumes `Column.JsonSchemaOf<V>["Encoded"]`.

Open rulings the executor records if they bite: whether `Brand.Unbranded`'s splitting trick factors the phantom out of a primitive intersection (Task 1 carries the fork fallback); `Schema.Json.ast` identity for the freeform check (Task 2 carries the annotation fallback); whether `S extends Schema.decodeTo<any, any, any, any>` matches a codec on this build (`compose` extends `decodeTo`, so a `.pipe(Schema.decodeTo(To))` without a transformation matches too); `DerivedRef`'s parameter order; `Json.at.output` call shape for the cast pin.
