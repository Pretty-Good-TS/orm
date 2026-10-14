import type Adapter from "../query/Adapter.js";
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
  // decodes; a Temporal instance would be refused there.
  if (!(value instanceof Date)) return value;
  const instant = Temporal.Instant.fromEpochMilliseconds(value.getTime());
  if (kind === "instant") return instant.toString();
  const zone = zones[zoneKeys[kind as keyof typeof zoneKeys]];
  if (zone === undefined)
    throw new Error(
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

/** The kinds this plugin converts. `interval`/`duration` is deliberately
 * excluded (see the module note). */
const convertible = (kind: Kind | undefined): Kind | undefined =>
  kind === "instant" || kind === "plainDateTime" || kind === "plainDate" || kind === "plainTime"
    ? kind
    : undefined;

/** A model's convertible temporal columns as `[databaseColumnName, kind]`. */
const temporalColumns = (
  cls: { readonly modelName: string },
): readonly (readonly [string, Kind])[] => {
  const meta = Reflect_.of(cls);
  const out: [string, Kind][] = [];
  for (const [prop, column] of meta.columnNames) {
    const kind = convertible(Column.info(meta.columns[prop]!).kind);
    if (kind !== undefined) out.push([column, kind]);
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
  const columnCache = new Map<string, readonly (readonly [string, Kind])[]>();
  const columnsFor = (
    modelName: string,
  ): readonly (readonly [string, Kind])[] => {
    const cached = columnCache.get(modelName);
    if (cached) return cached;
    const cls = classes.get(modelName);
    const cols = cls ? temporalColumns(cls) : [];
    columnCache.set(modelName, cols);
    return cols;
  };

  // Converts each row's own temporal columns in place (the rows are freshly
  // produced per query, never shared), then descends plain include children
  // — the nested shape the adapter attaches (`row[key]` is the child rows).
  // Aggregate and polymorphic include nodes are left untouched (their
  // temporal values, if any, reach decode as Dates and fail loudly).
  const walk = (
    rows: readonly Adapter.Row[],
    modelName: string,
    includes: readonly Query.IncludeNode[],
  ): void => {
    const cols = columnsFor(modelName);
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
      for (const node of includes) {
        if (
          node.kind !== "hasMany" &&
          node.kind !== "hasOne" &&
          node.kind !== "belongsTo"
        )
          continue;
        const child = mutable[node.key];
        if (Array.isArray(child)) walk(child, node.model, node.children);
        else if (child !== null && typeof child === "object")
          walk([child as Adapter.Row], node.model, node.children);
      }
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
    const cols = new Map(columnsFor(modelName));
    const kinds = keys.map((key) => {
      const column = Query.Operand.columnName(key);
      if (column !== undefined) return cols.get(column);
      return convertible("derived" in key ? key.derived.kind : undefined);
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
    execute: (async (
      request: Adapter.Request,
      next: (request: Adapter.Request) => Promise<unknown>,
    ) => {
      const result = await next(request);
      if (request.kind === "select")
        walk(result as Adapter.Row[], request.query.model, request.query.includes);
      else if (request.kind === "group")
        walkGroup(result as Adapter.Row[], request.query.model, request.query.keys);
      return result;
    }) as Adapter.Plugin["execute"],
  };
};
