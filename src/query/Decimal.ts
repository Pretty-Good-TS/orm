/** Decimal text as Postgres `numeric` reads and prints it: digits and a
 * scale, with an exponent folded into the scale (`1e2` prints `100`,
 * `1.50e1` prints `15.0`, `1e-2` prints `0.01`), a zero without a sign.
 * Core needs this in two places: the matcher's ordering of a `numeric`
 * kind, which is decimal text on the wire, and the json path read, where
 * jsonb hands a number to the cast in this rendering. */
namespace Decimal {
  export type Parsed = {
    readonly negative: boolean;
    /** Significant digits, no leading zeros ("0" for zero). */
    readonly digits: string;
    /** The value is `digits` times ten to the minus `scale`. */
    readonly scale: number;
  };

  const pattern = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;

  export const parse = (text: string): Parsed | undefined => {
    const match = pattern.exec(text.trim());
    if (match === null) return undefined;
    const [, sign, int = "", frac = "", exp = "0"] = match;
    if (int === "" && frac === "") return undefined;
    const digits = (int + frac).replace(/^0+(?=\d)/, "");
    const zero = /^0+$/.test(digits);
    return {
      negative: sign === "-" && !zero,
      digits: zero ? "0" : digits,
      scale: frac.length - Number(exp),
    };
  };

  export const render = ({ negative, digits, scale }: Parsed): string => {
    const body =
      digits === "0"
        ? scale > 0
          ? `0.${"0".repeat(scale)}`
          : "0"
        : scale <= 0
          ? digits + "0".repeat(-scale)
          : digits.length > scale
            ? `${digits.slice(0, digits.length - scale)}.${digits.slice(digits.length - scale)}`
            : `0.${"0".repeat(scale - digits.length)}${digits}`;
    return negative ? `-${body}` : body;
  };

  /** The text re-rendered the way numeric prints it, or undefined when it
   * is not decimal text. */
  export const normalize = (text: string): string | undefined => {
    const parsed = parse(text);
    return parsed === undefined ? undefined : render(parsed);
  };

  /** Numeric order over two decimal texts; UNKNOWN when either is not one. */
  export const compare = (a: string, b: string): number | undefined => {
    const left = parse(a);
    const right = parse(b);
    if (left === undefined || right === undefined) return undefined;
    // Zero has no sign and no magnitude: its digits are "0" whatever the
    // scale, so compare it as the empty digit string before padding.
    const zero = (digits: string) => /^0*$/.test(digits);
    if (zero(left.digits) && zero(right.digits)) return 0;
    if (zero(left.digits)) return right.negative ? 1 : -1;
    if (zero(right.digits)) return left.negative ? -1 : 1;
    if (left.negative !== right.negative) return left.negative ? -1 : 1;
    const scale = Math.max(left.scale, right.scale);
    const da = left.digits + "0".repeat(scale - left.scale);
    const db = right.digits + "0".repeat(scale - right.scale);
    const magnitude =
      da.length !== db.length ? (da.length < db.length ? -1 : 1) : da === db ? 0 : da < db ? -1 : 1;
    return left.negative ? -magnitude : magnitude;
  };
}

export default Decimal;
