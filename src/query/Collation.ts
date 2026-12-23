// How a database compares text, for the in-memory evaluator
// (docs/implemented/text-ordering.md). The adapter owns it: it supplies one
// of these through its `matcher` extension (`Matcher.Extension.text`), and a
// column can state its own (`Column.collation`). Nothing here runs a
// statement or changes one.

/** A text comparison as a database's collation has it. */
type Collation = {
  /** ORDER BY, `<`, `>`, min and max. */
  readonly compare: (a: string, b: string) => number;
  /** `=` and `IN`, when the collation's equality is not "the same text"
   * (a case-insensitive collation). Absent: equal means the same string. */
  readonly equal?: (a: string, b: string) => boolean;
  /** The form two texts share when `equal` holds character by character:
   * what `LIKE` matches over, beside `equal`. */
  readonly fold?: (text: string) => string;
};

namespace Collation {
  /** Code-point order: what `C`, `POSIX`, `C.UTF-8`, a `_bin` collation and
   * SQLite's `BINARY` give (they compare UTF-8 bytes, which is code-point
   * order). Not JavaScript's `<`, which compares UTF-16 code units and so
   * puts every astral character before U+E000 to U+FFFF. */
  export const codePoint: Collation = {
    compare: (a, b) => {
      const length = Math.min(a.length, b.length);
      for (let i = 0; i < length; i++) {
        const x = a.charCodeAt(i);
        const y = b.charCodeAt(i);
        if (x === y) continue;
        // a surrogate (the first half of an astral character) sorts after
        // every other code unit that is not one
        const xs = x >= 0xd800 && x <= 0xdfff;
        const ys = y >= 0xd800 && y <= 0xdfff;
        if (xs !== ys) return xs ? 1 : -1;
        return x < y ? -1 : 1;
      }
      return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
    },
  };

  type Options = {
    readonly sensitivity?: "base" | "accent" | "case" | "variant";
    readonly ignorePunctuation?: boolean;
    readonly numeric?: boolean;
  };

  const collators = new Map<string, Intl.Collator>();
  /** One `Intl.Collator` per locale and options. A locale the runtime has
   * no data for (a small-ICU build) is replaced by the root locale `und`,
   * never refused. */
  const collator = (locale: string, options: Options): Intl.Collator => {
    const key = `${locale}\u0000${JSON.stringify(options)}`;
    let known = collators.get(key);
    if (known === undefined) {
      let tag = "und";
      try {
        if (Intl.Collator.supportedLocalesOf(locale).length > 0) tag = locale;
      } catch {
        // not a well-formed tag: the root locale
      }
      known = new Intl.Collator(tag, options);
      collators.set(key, known);
    }
    return known;
  };

  /** The unicode extension keys an ICU locale carries that `Intl.Collator`
   * reads only as options: strength (`ks`), alternate handling (`ka`). The
   * rest of the tag (`co`, `kn`, `kf`) it reads itself. */
  const optionsOf = (tag: string): Options => ({
    ...(/-u-(?:.*-)?ks-level1\b/.test(tag)
      ? { sensitivity: "base" as const }
      : /-u-(?:.*-)?ks-level2\b/.test(tag)
        ? { sensitivity: "accent" as const }
        : {}),
    ...(/-u-(?:.*-)?ka-shifted\b/.test(tag) ? { ignorePunctuation: true } : {}),
  });

  /** A language collation: `Intl.Collator` for a BCP 47 tag. With a
   * sensitivity below `variant`, equality follows the collator (texts that
   * differ only in case, or only in accents, are equal). */
  export const locale = (tag: string, options: Options = {}): Collation => {
    const merged = { ...optionsOf(tag), ...options };
    const intl = collator(tag, merged);
    const sensitivity = merged.sensitivity;
    // Texts the language orders alike and that are not the same text (a
    // composed and a decomposed accent) are placed by code point, as Postgres
    // does for a deterministic collation: only equal texts compare 0.
    if (sensitivity === undefined || sensitivity === "variant")
      return { compare: (a, b) => intl.compare(a, b) || codePoint.compare(a, b) };
    const accents = sensitivity === "base";
    return {
      compare: intl.compare,
      equal: (a, b) => intl.compare(a, b) === 0,
      fold: (text) => {
        const lowered = text.toLowerCase();
        return accents ? lowered.normalize("NFD").replace(/\p{M}/gu, "") : lowered.normalize("NFC");
      },
    };
  };

  /** Equality that ignores trailing spaces (MySQL's `PAD SPACE`
   * collations, SQLite's `RTRIM`). */
  const padded = (collation: Collation): Collation => {
    const trim = (text: string) => text.replace(/ +$/, "");
    const equal = collation.equal ?? ((a: string, b: string) => a === b);
    return {
      compare: (a, b) => collation.compare(trim(a), trim(b)),
      equal: (a, b) => equal(trim(a), trim(b)),
      fold: collation.fold ?? ((text) => text),
    };
  };

  /** SQLite's `NOCASE`: the 26 ASCII letters compare without case; every
   * other character by code point. */
  const nocase: Collation = (() => {
    const fold = (text: string) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
    return {
      compare: (a, b) => codePoint.compare(fold(a), fold(b)),
      equal: (a, b) => fold(a) === fold(b),
      fold,
    };
  })();

  /** `ll_CC[.encoding][@modifier]`, the C library's locale name, as a tag. */
  const libcTag = (name: string): string | undefined => {
    const match = /^([a-z]{2,3})(?:_([A-Z]{2}))?(?:\.[A-Za-z0-9-]+)?(?:@[A-Za-z0-9]+)?$/.exec(name);
    return match === null ? undefined : match[2] === undefined ? match[1]! : `${match[1]}-${match[2]}`;
  };

  const CODE_POINT = new Set(["c", "posix", "c.utf-8", "c.utf8", "ucs_basic", "pg_c_utf8", "pg_unicode_fast", "binary"]);

  /** MySQL's collation names: `<charset>[_<language>][_0900]_<ai|as>_<ci|cs>`,
   * `<charset>_bin`, and the older `<charset>_general_ci`,
   * `<charset>_unicode_ci`, `<charset>_<language>_ci`. */
  const mysql = (name: string): Collation | undefined => {
    // any character set: `<charset>_…_ci`, `_cs` or `_bin`
    const match = /^[a-z][a-z0-9]*_(.*(?:ci|cs|bin))$/.exec(name);
    if (match === null) return undefined;
    const parts = match[1]!.split("_");
    if (parts[parts.length - 1] === "bin") return parts.includes("0900") ? codePoint : padded(codePoint);
    const modern = parts.includes("0900");
    // The sensitivity flags are the LAST parts (`_ai_ci`, `_as_cs`, `_ci`);
    // a `cs` before them is the language Czech (`utf8mb4_cs_0900_ai_ci`).
    const flags: string[] = [];
    while (parts.length > 0 && ["ai", "as", "ci", "cs", "ks"].includes(parts[parts.length - 1]!))
      flags.unshift(parts.pop()!);
    const sensitivity = flags.includes("cs") ? "variant" : flags.includes("as") ? "accent" : "base";
    const words = parts.filter((part) => !["0900", "general", "unicode", "520"].includes(part));
    const language = words[0];
    // `de_pb` is German phone book order; a bare language is its standard order
    const tag =
      language === undefined ? "und" : words[1] === "pb" ? `${language}-u-co-phonebk` : language;
    // a case-sensitive collation still equates canonically equal texts
    const collation =
      sensitivity === "variant"
        ? (() => {
            const intl = collator(tag, {});
            return { compare: intl.compare, equal: (a: string, b: string) => intl.compare(a, b) === 0, fold: (text: string) => text.normalize("NFC") };
          })()
        : locale(tag, { sensitivity });
    // before 0900 every collation pads: trailing spaces do not count
    return modern ? collation : padded(collation);
  };

  /** The comparison for a database's name of a collation. The three
   * dialects' names do not overlap, so one table serves all:
   *
   * - `C`, `POSIX`, `C.UTF-8`, `ucs_basic`, `pg_c_utf8`, `BINARY`: code point;
   * - `<tag>-x-icu` and `unicode` (Postgres ICU), or a bare language tag
   *   (`en-US`, `de-u-co-phonebk`): `Intl.Collator` for the tag;
   * - `ll_CC[.encoding]` (a C library locale): `Intl.Collator("ll-CC")`;
   * - MySQL's names (`utf8mb4_0900_ai_ci`, `utf8mb4_bin`, …);
   * - SQLite's `NOCASE` and `RTRIM`.
   *
   * A name none of these recognise is the root locale, `Intl.Collator("und")`. */
  export const named = (name: string): Collation => {
    const lower = name.toLowerCase();
    if (CODE_POINT.has(lower)) return codePoint;
    if (lower === "nocase") return nocase;
    if (lower === "rtrim") return padded(codePoint);
    if (lower === "unicode" || lower === "default") return locale("und");
    if (lower.endsWith("-x-icu")) return locale(name.slice(0, -"-x-icu".length));
    const fromMysql = mysql(lower);
    if (fromMysql !== undefined) return fromMysql;
    const fromLibc = libcTag(name);
    if (fromLibc !== undefined) return locale(fromLibc);
    // a language tag as written (an ICU database locale)
    if (/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*$/.test(name)) return locale(name);
    return locale("und");
  };

  /** A stated collation: a database's name for one, or the comparison. */
  export const of = (stated: string | Collation): Collation =>
    typeof stated === "string" ? named(stated) : stated;

  /** What `pg_database` says about the connected database
   * (`to_jsonb(pg_database)`), as its comparison. The locale provider
   * decides how the name reads: `b` (builtin) is always code point; `i`
   * (ICU) names a language tag (`daticulocale` in 15 and 16, `datlocale`
   * from 17); `c` (the C library) names a locale in `datcollate`. */
  export const postgresDatabase = (info: {
    readonly datlocprovider?: unknown;
    readonly datcollate?: unknown;
    readonly datlocale?: unknown;
    readonly daticulocale?: unknown;
  }): Collation => {
    if (info.datlocprovider === "b") return codePoint;
    if (info.datlocprovider === "i") {
      const tag = info.datlocale ?? info.daticulocale;
      const collation = typeof tag === "string" ? locale(tag) : locale("und");
      // A database's own collation is always deterministic in Postgres:
      // whatever strength the locale names, `=` is "the same bytes". So
      // the order is kept (ties broken by code point) and equality is not.
      return collation.equal === undefined
        ? collation
        : { compare: (a, b) => collation.compare(a, b) || codePoint.compare(a, b) };
    }
    return typeof info.datcollate === "string" ? named(info.datcollate) : locale("und");
  };

  /** SQLite's own setup: `BINARY` order and equality, and a `LIKE` that
   * ignores the case of the 26 ASCII letters whatever the collation. */
  const sqlite: Collation = {
    compare: codePoint.compare,
    fold: (text) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase()),
  };

  /** A dialect's usual setup: what an adapter compares by before it has
   * read its database's collation, and when it cannot.
   * Postgres: a language collation (the root locale stands in for it);
   * MySQL 8: `utf8mb4_0900_ai_ci`; SQLite: `BINARY`. */
  export const usual = (dialect: "postgres" | "mysql" | "sqlite"): Collation =>
    dialect === "sqlite" ? sqlite : dialect === "mysql" ? named("utf8mb4_0900_ai_ci") : locale("und");

  /** What MySQL's `@@collation_database` names. A name this table does
   * not read keeps MySQL's usual setup (case- and accent-insensitive),
   * never exact equality. */
  export const mysqlDatabase = (name: string): Collation => mysql(name.toLowerCase()) ?? usual("mysql");
}

export default Collation;
