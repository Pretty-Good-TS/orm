import { Effect } from "effect";
import Adapter from "../query/Adapter.js";
import Polymorphic from "../query/Polymorphic.js";
import Query from "../query/Query.js";
import Column from "../model/Column.js";
import Reflect_ from "../model/Reflect.js";
// Side-effect: installs the Temporal global (and registers its kinds). The
// plugin reads `Temporal.Instant`/`Temporal.Now` at runtime; the app has
// usually installed it already, but importing here makes the module
// self-sufficient.
import "../query/Temporal.js";

// The fallback for the driver-dates plan (docs/designing/driver-dates.md):
// core is Date-free and expects temporal columns as `Temporal | string`, so
// the blessed route is to configure the driver to pass temporal text through
// (KyselyAdapter's PGlite dialect does exactly this). A driver that CANNOT
// be so configured mints JS Dates for date/timestamp/timestamptz columns;
// this statement middleware converts those Dates to the column's wire form,
// ISO text, before core decodes them, under a DECLARED zone convention
// (never a guess).
//
// It is not mounted by default: the `models` registry is load-bearing and
// only the consumer has the classes, and the zone convention is
// database-specific. Mount it NEAREST the driver — inside any cure that
// computes on raw values (lower-projection's distinct interns raw tuples,
// lower-scalar-aggregates matches on them) — so those see wire text, not
// Dates. With the plugins array that means listing it LAST.
//
// Scope: the four date/time kinds. `interval` (Column.Duration) is out —
// drivers return it as a database-specific string (PGlite `"1 day
// 02:00:00"`) or object, neither ISO-8601; the route there is
// `intervalstyle = 'iso_8601'` plus a text parser, or a future extension.
// A temporal value this plugin does not convert reaches core as a Date and
// fails decode loudly (never silent), so partial coverage is safe.
namespace TranslateDriverDates {
  /** The zone a driver used when it minted a Date for a ZONELESS column
   * (timestamp/date/time): `"local"` (this process's zone — where the
   * driver ran) or a fixed offset like `"+00:00"`. Recovering the wall
   * clock reads the Date's instant back under this zone. */
  export type Zone = "local" | `+${string}` | `-${string}`;

  /** The per-kind zone convention. `instant` (timestamptz) needs none — its
   * epoch is unambiguous — so only the zoneless kinds appear. A shipped
   * preset (`pg`, `pglite`) is one of these values; a custom convention is
   * the same object authored by hand. */
  export type Preset = {
    readonly plainDateTime?: Zone;
    readonly plainDate?: Zone;
    readonly plainTime?: Zone;
  };

  export type Options = Preset & {
    /** Name→class registry (the lower-scopes precedent): the IR carries
     * only model names, and this is where the classes re-enter so a
     * column's kind can be read. */
    readonly models: readonly { readonly modelName: string }[];
  };
}

/** node-postgres: `timestamp` parsed in local time, `date` at LOCAL midnight. */
export const pg: TranslateDriverDates.Preset = {
  plainDateTime: "local",
  plainDate: "local",
};

/** PGlite (default parsers): `timestamp` parsed in local time, `date` at UTC
 * midnight — the two conventions split within one driver, which is why the
 * zone is per-kind. */
export const pglite: TranslateDriverDates.Preset = {
  plainDateTime: "local",
  plainDate: "+00:00",
};

type Kind = NonNullable<Column.Info["kind"]>;

// The kinds this plugin converts, and (for the zoneless three) which config
// zone they read.
const zoneKeys = {
  plainDateTime: "plainDateTime",
  plainDate: "plainDate",
  plainTime: "plainTime",
} as const;

const zoneId = (zone: TranslateDriverDates.Zone): string =>
  zone === "local" ? Temporal.Now.timeZoneId() : zone;

const convert = (
  value: unknown,
  kind: Kind,
  zones: TranslateDriverDates.Preset,
  label: string,
): unknown => {
  // Only a driver-minted Date needs translating; text (a configured driver,
  // an in-memory fixture) passes through untouched. The output is the
  // column's WIRE form, ISO text, which the text-only temporal codec
  // decodes; a Temporal instance would be refused there. An array column
  // arrives as an array of them, each its element column's value.
  if (Array.isArray(value)) return value.map((element) => convert(element, kind, zones, label));
  if (!(value instanceof Date)) return value;
  const instant = Temporal.Instant.fromEpochMilliseconds(value.getTime());
  if (kind === "instant") return instant.toString();
  const zone = zones[zoneKeys[kind as keyof typeof zoneKeys]];
  if (zone === undefined)
    throw new Adapter.Refusal(
      `translate-driver-dates: the driver returned a JS Date for ${label} ` +
        `(a "${kind}" column), but no zone convention is declared for ` +
        `"${kind}". Fix one of: mount a preset (translateDriverDates({ ` +
        `models, ...pglite })), declare the zone (translateDriverDates({ ` +
        `models, ${kind}: "local" | "+00:00" })), or configure the driver ` +
        `to return temporal columns as text.`,
    );
  const zoned = instant.toZonedDateTimeISO(zoneId(zone));
  return (
    kind === "plainDateTime"
      ? zoned.toPlainDateTime()
      : kind === "plainDate"
        ? zoned.toPlainDate()
        : zoned.toPlainTime()
  ).toString();
};

/** The kind a value's Dates convert by, an array's being its element's;
 * undefined when it holds none. `interval`/`duration` is deliberately
 * excluded (see the module note). */
const convertible = (of: Column.Kinded | undefined): Kind | undefined => {
  const kind = of?.kind === "array" ? of.element : of?.kind;
  return kind === "instant" || kind === "plainDateTime" || kind === "plainDate" || kind === "plainTime"
    ? kind
    : undefined;
};

/** A model's convertible temporal columns by database column name. */
const temporalColumns = (cls: { readonly modelName: string }): ReadonlyMap<string, Kind> => {
  const meta = Reflect_.of(cls);
  const out = new Map<string, Kind>();
  for (const [prop, column] of meta.columnNames) {
    const kind = convertible(Column.kindedOf(meta.columns[prop]!));
    if (kind !== undefined) out.set(column, kind);
  }
  return out;
};

export const translateDriverDates = (
  options: TranslateDriverDates.Options,
): Adapter.Plugin => {
  // Keyed by the `modelName` static, like lower-scopes — never eager
  // reflection at mount (mounting is often module scope, where reflecting
  // inside a circular import hits a target's TDZ). Column maps are computed
  // and cached on first use.
  const classes = new Map(options.models.map((cls) => [cls.modelName, cls]));
  const columnCache = new Map<string, ReadonlyMap<string, Kind>>();
  const columnsFor = (modelName: string): ReadonlyMap<string, Kind> => {
    const cached = columnCache.get(modelName);
    if (cached) return cached;
    const cls = classes.get(modelName);
    const cols = cls ? temporalColumns(cls) : new Map<string, Kind>();
    columnCache.set(modelName, cols);
    return cols;
  };

  /** Annotation entries under `$a:<index>` (annotations.md): a bare column
   * by its column's kind, a derived entry by the node's declared kind, a
   * scalar by its aggregate's declared kind (count/sum/avg never convert)
   * or, for a singular-path column or min/max, by the terminal column's
   * kind through the scalar's model. */
  const annotationKinds = (
    modelName: string,
    annotations: Query.Annotations | undefined,
  ): readonly (Kind | undefined)[] =>
    (annotations?.entries ?? []).map((entry) => {
      const column = Query.Operand.columnName(entry);
      if (column !== undefined) return columnsFor(modelName).get(column);
      if ("derived" in entry) return convertible(entry.derived);
      const leaf = Query.Operand.leaf(entry);
      if (!("scalar" in leaf)) return undefined;
      const select = leaf.scalar.select;
      if (
        "agg" in select &&
        (select.agg === "count" || select.agg === "sum" || select.agg === "avg")
      )
        return undefined;
      if (!("operand" in select)) return undefined;
      // A derived select (a derivation inside the singular path, or min/max
      // over one): the derivation's declared kind, like a derived group key.
      if ("derived" in select.operand) return convertible(select.operand.derived);
      const inner = Query.Operand.columnName(select.operand);
      return inner === undefined ? undefined : columnsFor(leaf.scalar.model).get(inner);
    });

  // Converts each row's own temporal columns in place (the rows are freshly
  // produced per query, never shared), then the level's annotation aliases,
  // then descends the include children — the nested shape the adapter
  // attaches (`row[key]` is the child rows). One call per LEVEL: the
  // children of every row at this level are gathered first, so a node's
  // column and alias kinds resolve once per statement, not once per parent
  // row. A polymorphic node is one level per target: a child is converted
  // by the model its parent's reference names. Aggregate nodes are left
  // untouched (their temporal values, if any, reach decode as Dates and
  // fail loudly).
  const walk = (
    rows: readonly Adapter.Row[],
    modelName: string,
    includes: readonly Query.IncludeNode[],
    annotations: Query.Annotations | undefined,
  ): void => {
    const cols = columnsFor(modelName);
    const aliasKinds = annotationKinds(modelName, annotations);
    for (const row of rows) {
      const mutable = row as { [key: string]: unknown };
      for (const [column, kind] of cols)
        if (column in mutable)
          mutable[column] = convert(
            mutable[column],
            kind,
            options,
            `${modelName}.${column}`,
          );
      aliasKinds.forEach((kind, index) => {
        const alias = `$a:${index}`;
        if (kind !== undefined && alias in mutable)
          mutable[alias] = convert(mutable[alias], kind, options, `${modelName}.${alias}`);
      });
    }
    for (const node of includes) {
      if (node.kind === "aggregate") continue;
      if (node.kind === "polymorphicBelongsTo") {
        const typeOf = new Map(
          rows
            .filter((row) => row[node.key] !== null && typeof row[node.key] === "object")
            .map((row) => [row[node.key] as Adapter.Row, Polymorphic.read(node.ref, row)?.type]),
        );
        for (const target of node.targets) {
          const children = [...typeOf].filter(([, type]) => type === target.type).map(([child]) => child);
          if (children.length > 0)
            walk(children, target.model, target.children ?? [], target.annotations);
        }
        continue;
      }
      // A belongsTo child may be one object shared by several parents (the
      // kysely adapter attaches by id); converting it twice would re-parse
      // already-converted text, so each object is gathered once.
      const children = new Set<Adapter.Row>();
      for (const row of rows) {
        const child = (row as { [key: string]: unknown })[node.key];
        if (Array.isArray(child)) for (const member of child) children.add(member as Adapter.Row);
        else if (child !== null && typeof child === "object") children.add(child as Adapter.Row);
      }
      if (children.size > 0)
        walk([...children], node.model, node.children, node.annotations);
    }
  };

  // Group rows carry their keys under `$g:<index>`: a bare column key
  // converts by that column's kind, a derived key by the node's declared
  // kind; aggregates (their own aliases) are skipped.
  const walkGroup = (
    rows: readonly Adapter.Row[],
    modelName: string,
    keys: readonly Query.LocalOperand[],
  ): void => {
    const cols = columnsFor(modelName);
    const kinds = keys.map((key) => {
      const column = Query.Operand.columnName(key);
      if (column !== undefined) return cols.get(column);
      return convertible("derived" in key ? key.derived : undefined);
    });
    for (const row of rows) {
      const mutable = row as { [key: string]: unknown };
      kinds.forEach((kind, index) => {
        const alias = `$g:${index}`;
        if (kind !== undefined && alias in mutable)
          mutable[alias] = convert(mutable[alias], kind, options, `${modelName}.${alias}`);
      });
    }
  };

  return {
    name: "translate-driver-dates",
    // Maps over the dual value in place of awaiting it, so the hop stays on
    // the calling fiber.
    execute: Adapter.middleware((request, next) =>
      Effect.map(next(request), (result) => {
        if (request.kind === "select")
          walk(
            result as Adapter.Row[],
            request.query.model,
            request.query.includes,
            request.query.annotations,
          );
        else if (request.kind === "group")
          walkGroup(result as Adapter.Row[], request.query.model, request.query.keys);
        return result;
      })),
  };
};
