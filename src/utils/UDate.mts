import Chainable from "./Chainable.mts";
import Duration, { msIn } from "./Duration.mts";
import Ordinality from "./Ordinality.mts";
import Range from "./Range.mts";
import Result from "./Result.mts";
import UNumber from "./UNumber.mts";
import UObject from "./UObject.mts";
import UString from "./UString.mts";

const timeZoneOffsets = {
  UTC: 0,
  PST: -8,
};

type TimeZone = keyof typeof timeZoneOffsets;

declare global {
  interface Date {
    getUTCDate(): Range<1, 32>[number];
    getUTCDay(): Range<0, 7>[number];
    getUTCMonth(): Range<0, 12>[number];
    getDate(): Range<1, 32>[number];
    getDay(): Range<0, 7>[number];
    getMonth(): Range<0, 12>[number];
  }
}

namespace UDate {
  export namespace GlobalMod {
    export const Original = Date;

    export function reset() {
      globalThis.Date = Original;
    }

    export function shift(offsetMs: number) {
      // In case multiple offsets are stacked, we'll keep a local reference to each original
      const Original = Date;
      globalThis.Date = class extends Date {
        static now() {
          return Original.now() + offsetMs;
        }
        constructor(value = Date.now()) {
          super(value);
        }
        static [Symbol.hasInstance](value: Date) {
          return (
            Function.prototype[Symbol.hasInstance].call(Date, value) ||
            value instanceof Original
          );
        }
      } as typeof Date;
    }
  }

  export const isToday = (date: Date) => isSame.day(date, new Date());

  export const isValid = (date: Date | undefined) =>
    !!date && !isNaN(date.getTime());

  export namespace mut {
    export const startOf = {
      hour(date = new Date()) {
        date.setMinutes(0, 0, 0);
        return date;
      },
      day(date = new Date()) {
        date.setHours(0, 0, 0, 0);
        return date;
      },
      week(date = new Date()) {
        date.setDate(date.getDate() - date.getDay());
        return startOf.day(date);
      },
      month(date = new Date()) {
        date.setDate(1);
        return startOf.day(date);
      },
      year(date = new Date()) {
        date.setMonth(0);
        return startOf.month(date);
      },
    };
    export const endOf = UObject.transform(startOf, ([unit, startOfUnit]) => [
      unit,
      (date?: Date) => {
        date = add[`${unit}s`](startOfUnit(date && new Date(date)), 1);
        date.setMilliseconds(-1);
        return date;
      },
    ]);
    export const add = Object.assign(
      (date: Date, duration: Duration.String) => {
        const { count, unit } = Duration.String.parts(duration);
        return add[`${unit}s`](date, count);
      },
      {
        milliseconds(date: Date, milliseconds: number) {
          date.setMilliseconds(date.getMilliseconds() + milliseconds);
          return date;
        },
        seconds(date: Date, seconds: number) {
          date.setSeconds(date.getSeconds() + seconds);
          return date;
        },
        minutes(date: Date, minutes: number) {
          date.setMinutes(date.getMinutes() + minutes);
          return date;
        },
        hours(date: Date, hours: number) {
          date.setHours(date.getHours() + hours);
          return date;
        },
        days(date: Date, days: number) {
          date.setDate(date.getDate() + days);
          return date;
        },
        weeks(date: Date, weeks: number) {
          date.setDate(date.getDate() + weeks * 7);
          return date;
        },
        months(date: Date, months: number) {
          const original = new Date(date);

          date.setMonth(date.getMonth() + months);

          // If day overflows, we'll fall back to the last day of the target month.
          // For example 01/31 01:23 + 1 month = 02/28 01:23 (or 02/29 01:23 on leap year)
          if (diff.months(date, original) > months) {
            date.setDate(1);
            add.days(date, -1);
          }

          return date;
        },
        years(date: Date, years: number) {
          date.setFullYear(date.getFullYear() + years);
          return date;
        },
      },
    );
    export const applyTime = (date: Date, time: TimeOnly) => {
      const [withoutMs, ms] = UString.split(time, ".");
      const [hours, minutes, seconds] = UString.split(withoutMs, ":");
      date.setHours(+hours, +minutes, +seconds, +ms);
      return date;
    };
  }

  export const startOf = UObject.transform(mut.startOf, ([unit, fn]) => [
    unit,
    (date?: Date) => fn(date && new Date(date)),
  ]);
  export const endOf = UObject.transform(mut.endOf, ([unit, fn]) => [
    unit,
    (date?: Date) => fn(date && new Date(date)),
  ]);
  export const add = Object.assign(
    (date: Date, duration: Duration.String) =>
      mut.add(new Date(date), duration),
    UObject.transform(mut.add, ([unit, fn]) => [
      unit,
      (date: Date, amount: number) => fn(new Date(date), amount),
    ]),
  );
  export const isSame = UObject.transform(startOf, ([unit, fn]) => [
    unit,
    (left: Date, right: Date) => fn(left).getTime() === fn(right).getTime(),
  ]);

  export const diff = Object.assign(
    (left: Date, right: Date): Duration.String => {
      const msDiff = left.getTime() - right.getTime();
      const reversedUnits = Duration.Unit.list.toReversed() as Duration.Unit[];
      for (const unit of reversedUnits.slice(
        msDiff < 24 * msIn.hour ? reversedUnits.indexOf("hour") : 0,
      )) {
        const diff = UDate.diff[`${unit}s`](left, right);
        if (diff && diff % 1 === 0) return `${diff} ${unit}`;
      }
      return `${UDate.diff.seconds(left, right)} second`;
    },
    {
      days(left: Date, right: Date) {
        const startOfLeft = startOf.day(left);
        const startOfRight = startOf.day(right);

        const timestampLeft =
          +startOfLeft - startOfLeft.getTimezoneOffset() * msIn.minute;
        const timestampRight =
          +startOfRight - startOfRight.getTimezoneOffset() * msIn.minute;

        // Round the number of days to the nearest integer because the number of
        // milliseconds in a day is not constant (e.g. it's different in the week
        // of the daylight saving time clock shift).
        return Math.round((timestampLeft - timestampRight) / msIn.day);
      },
      weeks(left: Date, right: Date) {
        return diff.days(left, right) / 7;
      },
      months(left: Date, right: Date) {
        return (
          (left.getFullYear() - right.getFullYear()) * 12 +
          left.getMonth() -
          right.getMonth()
        );
      },
      years(left: Date, right: Date) {
        return left.getFullYear() - right.getFullYear();
      },
      hours(left: Date, right: Date) {
        return Math.floor((left.getTime() - right.getTime()) / msIn.hour);
      },
      minutes(left: Date, right: Date) {
        return Math.floor((left.getTime() - right.getTime()) / msIn.minute);
      },
      seconds(left: Date, right: Date) {
        return Math.floor((left.getTime() - right.getTime()) / msIn.second);
      },
    },
  );

  export const daysIn = {
    month: (date: Date) =>
      new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate(),
    year: (date: Date) =>
      // Month 2 is March
      new Date(date.getFullYear(), 2, 0).getDate() === 29 ? 366 : 365,
  };

  export function dayOfYear(date: Date) {
    const startOfYear = startOf.year(date);
    const diff =
      +date -
      +startOfYear +
      (startOfYear.getTimezoneOffset() - date.getTimezoneOffset()) *
        msIn.minute;
    return Math.floor(diff / msIn.day);
  }

  export const withTime = (date: Date, time: TimeOnly) =>
    mut.applyTime(new Date(date), time);

  type Parser = (dateString: string) => {
    year: number;
    month: number;
    date: number;
    hours?: number;
    minutes?: number;
  };
  const parsers = {
    "yyyy-mm-dd": (dateString) => ({
      year: +dateString.slice(0, 4),
      month: +dateString.slice(5, 7) - 1,
      date: +dateString.slice(8, 10),
    }),
    "mm/dd/yyyy": (dateString) => ({
      month: +dateString.slice(0, 2) - 1,
      date: +dateString.slice(3, 5),
      year: +dateString.slice(6, 10),
    }),
    "dd/mm/yyyy": (dateString) => ({
      date: +dateString.slice(0, 2),
      month: +dateString.slice(3, 5) - 1,
      year: +dateString.slice(6, 10),
    }),
  } satisfies Record<string, Parser>;
  export function parse(dateString: string, pattern: keyof typeof parsers) {
    const components = (parsers[pattern] as Parser)(dateString);

    const date = new Date("1/1/2000");

    date.setHours(0, 0, 0, 0);
    date.setFullYear(components.year);
    date.setMonth(components.month);
    date.setDate(components.date);

    if (
      date.getFullYear() !== components.year ||
      date.getMonth() !== components.month ||
      date.getDate() !== components.date
    )
      date.setTime(NaN);

    return date;
  }

  export const daysOfWeek = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
  ] as const;

  export type DayOfWeek = (typeof daysOfWeek)[number];

  export const isWeekday = (date: Date) =>
    date.getDay() !== 0 && date.getDay() !== 6;

  export const months = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ] as const;

  export const format = (() => {
    const replacers = (() => {
      const makeReplacer =
        <T,>(transform: (input: Date) => T) =>
        (replacer: (input: T) => string) =>
        (input: Date, { zone = null as null | TimeZone } = {}) => {
          const offset = (() => {
            // getTimezoneOffset is in minutes
            if (!zone) return -input.getTimezoneOffset() * msIn.minute;

            const offsetHours = timeZoneOffsets[zone];
            if (offsetHours == null)
              throw new Error(
                `Invalid timezone "${zone}". Supported timzones include ${Object.keys(
                  timeZoneOffsets,
                ).join(", ")}`,
              );
            return offsetHours * msIn.hour;
          })();
          return replacer(transform(new Date(+input + offset)));
        };

      const Z = (input: Date, { zone = null as null | TimeZone } = {}) =>
        zone ||
        `GMT${UNumber.format
          .pad(2)
          .withSign(-(input.getTimezoneOffset() * msIn.minute) / msIn.hour)}`;

      const date = (() => {
        const d = makeReplacer((input) => input.getUTCDate());
        const w = makeReplacer((input) => input.getUTCDay());
        const m = makeReplacer((input) => input.getUTCMonth());
        const y = makeReplacer((input) => input.getUTCFullYear());

        return {
          d: d((n) => `${n}`),
          dd: d((n) => `${n}`.padStart(2, "0")),
          dth: d(Ordinality.abbreviated),
          W: w((n) =>
            daysOfWeek[n].slice(0, 1) === "T"
              ? daysOfWeek[n].slice(0, 2)
              : daysOfWeek[n].slice(0, 1),
          ),
          Ww: w((n) => daysOfWeek[n].slice(0, 2)),
          Www: w((n) => daysOfWeek[n].slice(0, 3)),
          Wwww: w((n) => daysOfWeek[n]),
          m: m((n) => `${n + 1}`),
          mm: m((n) => `${n + 1}`.padStart(2, "0")),
          Mmm: m((n) => months[n].slice(0, 3)),
          Mmmm: m((n) => months[n]),
          yy: y((n) => `${n}`.slice(-2)),
          yyyy: y((n) => `${n}`),
          Z,
        } as any;
      })();

      const time = (() => {
        const h = makeReplacer((input) => input.getUTCHours());
        const m = makeReplacer((input) => input.getUTCMinutes());
        const s = makeReplacer((input) => input.getUTCSeconds());
        const ms = makeReplacer((input) => input.getUTCMilliseconds());

        return {
          "h": h((n) => `${n}`),
          "hh": h((n) => `${n}`.padStart(2, "0")),
          "12h": h((n) => `${n % 12 || 12}`),
          "12hh": h((n) => `${n % 12 || 12}`.padStart(2, "0")),
          "m": m((n) => `${n}`),
          "mm": m((n) => `${n}`.padStart(2, "0")),
          "s": s((n) => `${n}`),
          "ss": s((n) => `${n}`.padStart(2, "0")),
          "ms": ms((n) => `${n}`.slice(0, 1)),
          "mss": ms((n) => `${n}`.slice(0, 2).padStart(2, "0")),
          "msss": ms((n) => `${n}`.slice(0, 3).padStart(3, "0")),
          "apm": h((n) => (n < 12 ? "am" : "pm")),
          Z,
        } as any;
      })();

      for (const replacerMap of [date, time] as any) {
        for (const [str, replacer] of Object.entries(replacerMap) as any) {
          replacerMap[str.toLowerCase()] ??= (input: any) =>
            `${replacer(input)}`.toLowerCase();
          replacerMap[str.toUpperCase()] ??= (input: any) =>
            `${replacer(input)}`.toUpperCase();
        }
      }

      return { date, time };
    })();

    const patternByType = {
      date: /dth|d+|w+|m+|y+|z/gi,
      time: /ms+|(12)?h+|m+|s+|apm|z/gi,
    };
    type Type = keyof typeof patternByType;

    const withConfig =
      ({
        zone = null as TimeZone | null,
        defaultStr = "-",
        type = "date" as Type,
      } = {}) =>
      (
        date: // Disallow strings, native Date parsing is unintuitive, use UDate.parse instead
        number | Date | undefined | null,
        pattern: string,
      ) => {
        if (!date) return defaultStr;

        if (!(date instanceof Date)) date = new Date(date);
        if (date.getTime() === 0) return defaultStr;
        if (zone) Object.assign(date, { zone });

        return pattern.replace(
          patternByType[type],
          (str) => replacers[type][str]?.(date, { zone }) || str,
        );
      };

    const chainableForType = <T extends typeof withConfig>(
      builder: T,
      type: Type,
    ) =>
      Chainable.create(
        builder,
        {
          default: (options) => (str: string) => ({
            ...options,
            defaultStr: str,
          }),
          zone: (options) => (zone: TimeZone) => ({ ...options, zone }),
          // Timezone shorthand, e.g. UDate.format.UTC
          ...(Object.fromEntries(
            Object.keys(timeZoneOffsets).map((key) => [key, { zone: key }]),
          ) as { [Zone in TimeZone]: { zone: Zone } }),
        },
        { type },
      );

    return chainableForType(
      Object.assign(withConfig, { time: chainableForType(withConfig, "time") }),
      "date",
    );
  })();

  export type Range = [from: Date, to: Date];
  export namespace Range {
    export const from = (
      resolvable: Range | { startAt: Date; endAt: Date },
    ): Range =>
      Array.isArray(resolvable)
        ? resolvable
        : [resolvable.startAt, resolvable.endAt];
    export const format = (range: Range, pattern: string) =>
      `${UDate.format(range[0], pattern)} - ${UDate.format(range[1], pattern)}`;
  }

  export namespace Relative {
    export function format(date: Date | undefined, referenceDate = new Date()) {
      if (!date) return "-";
      if (date.getTime() === 0) return "-";

      const days = UDate.diff.days(date, referenceDate);
      const months =
        Math.abs(days) <= 30 ? 0 : UDate.diff.months(date, referenceDate);
      const years =
        Math.abs(months) <= 12 ? 0 : UDate.diff.years(date, referenceDate);

      if (years > 1) return `in ${years} years`;
      if (years < -1) return `${-years} years ago`;
      if (years === 1) return "next year";
      if (years === -1) return "last year";
      if (months > 1) return `in ${months} months`;
      if (months < -1) return `${-months} months ago`;
      if (months === 1) return "next month";
      if (months === -1) return "last month";
      if (days < -1) return `${-days} days ago`;
      if (days > 1) return `in ${days} days`;
      if (days === -1) return "yesterday";
      if (days === 1) return "tomorrow";
      if (days === 0) return "today";
    }
  }

  export type NoTime = `${number}-${number}-${number}`;
  export namespace NoTime {
    export const isValid = (noTime: string): noTime is NoTime =>
      UDate.isValid(toDate(noTime as NoTime));
    export const today = () => from(new Date());
    export const from = (date: Date | NoTime) => {
      if (typeof date === "string") return date;
      if (!UDate.isValid(date)) throw new Error("Invalid date");
      return UDate.format(date, "yyyy-mm-dd") as NoTime;
    };
    export const toDate = Object.assign(
      (noTime: NoTime) => parse(noTime, "yyyy-mm-dd"),
      {
        endOfDay(noTime: NoTime) {
          const date = toDate(noTime);
          date.setHours(23, 59, 59, 999);
          return date;
        },
        withTimeFrom(noTime: NoTime, referenceDate: Date) {
          const date = toDate(noTime);
          date.setHours(
            referenceDate.getHours(),
            referenceDate.getMinutes(),
            referenceDate.getSeconds(),
            referenceDate.getMilliseconds(),
          );
          return date;
        },
      },
    );

    export const diff = Object.fromEntries(
      Object.entries(UDate.diff).map(([key, fn]) => [
        key,
        (a: NoTime, b: NoTime) => fn(toDate(a), toDate(b)),
      ]),
    );

    export const add = Object.fromEntries(
      Object.entries(UDate.mut.add).map(([key, fn]) => [
        key,
        (input: NoTime, offset: number) => from(fn(toDate(input), offset)),
      ]),
    );

    export const startOf = Object.fromEntries(
      Object.entries(UDate.mut.startOf).map(([key, fn]) => [
        key,
        (input?: NoTime) => from(fn(input && toDate(input))),
      ]),
    );

    export const endOf = Object.fromEntries(
      Object.entries(UDate.mut.endOf).map(([key, fn]) => [
        key,
        (input?: NoTime) => from(fn(input && toDate(input))),
      ]),
    );

    export const format = (date: NoTime, pattern: string) =>
      UDate.format(toDate(date), pattern);

    export type Range = `${NoTime} - ${NoTime}`;
    export namespace Range {
      export const from = (
        pair: readonly [NoTime, NoTime] | UDate.Range,
      ): Range => `${NoTime.from(pair[0])} - ${NoTime.from(pair[1])}`;
      export const toPair = (range: Range): [NoTime, NoTime] =>
        UString.split(range, " - ");
    }
  }

  export type TimeOnly = `${number}:${number}:${number}.${number}`;
  export namespace TimeOnly {
    export const fromDate = (date: Date) => {
      if (!isValid(date)) throw new Error("Invalid date");
      return UDate.format(date, "hh:mm:ss.msss");
    };
    export const applyToDate = (timeOnly: TimeOnly, date: Date) => {
      const [withoutMs, ms] = UString.split(timeOnly, ".");
      const [hours, minutes, seconds] = UString.split(withoutMs, ":");
      date.setHours(+hours, +minutes, +seconds, +ms);
      return date;
    };

    type Parser = (dateString: string) => Result<
      {
        hours: number;
        minutes: number;
        seconds?: number;
        milliseconds?: number;
      },
      string
    >;
    const parsers = {
      "h:mm? apm?": (dateString) => {
        const [time, apm] = dateString.split(" ");
        let [hours, minutes] = time.split(":");

        if (!hours) return Result.err("Hours missing");
        if (+hours > 23) return Result.err("Invalid hours");

        minutes ??= "0";
        const nMinutes = +minutes;
        if (nMinutes > 59) return Result.err("Invalid minutes");

        return Result.ok({
          hours: (+hours === 12 ? 0 : +hours) + (apm === "pm" ? 12 : 0),
          minutes: nMinutes,
        });
      },
    } satisfies Record<string, Parser>;
    export function parse(str: string, pattern: keyof typeof parsers) {
      return parse.safe(str, pattern).unwrap();
    }
    parse.safe = (str: string, pattern: keyof typeof parsers) =>
      (parsers[pattern] as Parser)(str).map((components) => {
        components.seconds ??= 0;
        components.milliseconds ??= 0;

        if (components.hours < 0 || components.hours > 23)
          return Result.err("Invalid hours");
        if (components.minutes < 0 || components.minutes > 59)
          return Result.err("Invalid minutes");
        if (components.seconds < 0 || components.seconds > 59)
          return Result.err("Invalid seconds");
        if (components.milliseconds < 0 || components.milliseconds > 999)
          return Result.err("Invalid milliseconds");

        return `${`${components.hours}`.padStart(
          2,
          "0",
        )}:${`${components.minutes}`.padStart(
          2,
          "0",
        )}:${`${components.seconds}`.padStart(
          2,
          "0",
        )}.${`${components.milliseconds}`.padStart(3, "0")}` as TimeOnly;
      });
  }
}

export default UDate;
