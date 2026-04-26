import { Frequency, RRule, Weekday as RRuleWeekday, WeekdayStr } from "rrule";

import Chainable from "./Chainable.mts";
import Ordinality from "./Ordinality.mts";
import UArray from "./UArray.mts";
import UDate from "./UDate.mts";
import UnreachableCaseError from "./UnreachableCaseError.mts";
import UString from "./UString.mts";

namespace URRule {
  export const daily = new RRule({ freq: RRule.DAILY });
  export const weekdays = new RRule({
    freq: RRule.WEEKLY,
    byweekday: [RRule.MO, RRule.TU, RRule.WE, RRule.TH, RRule.FR],
  });
  export const weekends = new RRule({
    freq: RRule.WEEKLY,
    byweekday: [RRule.SA, RRule.SU],
  });

  type Weekday = RRuleWeekday;

  export namespace Weekday {
    export const fromDate = (date: Date) =>
      fromDayOfWeek(UDate.daysOfWeek[date.getDay()]);

    export const fromDayOfWeek = (day: UDate.DayOfWeek) =>
      RRule[day.slice(0, 2).toUpperCase() as WeekdayStr];
  }

  export const hasWeekday = (
    rrule: RRule,
    weekday: Weekday | UDate.DayOfWeek,
  ) =>
    [rrule.origOptions.byweekday]
      .flat()!
      .includes(
        typeof weekday === "string" ? Weekday.fromDayOfWeek(weekday) : weekday,
      );

  export const format = Chainable.create(
    Chainable.wrapFactory(
      ({ withoutEnd: _withoutEnd = false }) =>
        (rrule: RRule) => {
          const withoutEnd = (() => {
            const frequency = Frequency[rrule.options.freq].toLowerCase();
            const base = () =>
              rrule.options.interval === 1
                ? frequency === "yearly"
                  ? "Annually"
                  : UString.capitalize(frequency)
                : `Every ${
                    rrule.options.interval
                  } ${frequency === "daily" ? "days" : `${frequency.slice(0, -2)}s`}`;

            switch (rrule.options.freq) {
              case RRule.WEEKLY: {
                const byweekday = rrule.options.byweekday;
                if (byweekday.length === 0) return base();
                if (byweekday.length === 7) return `${base()} on all days`;
                if (
                  UArray.equals.unordered(byweekday, weekdays.options.byweekday)
                )
                  if (rrule.options.interval === 1)
                    return "Every weekday (Monday to Friday)";
                  else return `${base()} on weekdays`;
                if (
                  UArray.equals.unordered(byweekday, weekends.options.byweekday)
                )
                  if (rrule.options.interval === 1)
                    return "Every weekend (Saturday and Sunday)";
                  else return `${base()} on weekends`;
                if (byweekday.length >= 5)
                  return `${base()} on all days except ${UArray.set
                    .difference(
                      UDate.daysOfWeek,
                      byweekday.map(
                        (weekday) =>
                          UDate.daysOfWeek[
                            new RRuleWeekday(weekday).getJsWeekday()
                          ],
                      ),
                    )
                    .join(", ")}`;
                return `${base()} on ${
                  // Intersection will order by first array
                  UArray.set
                    .intersection(
                      UDate.daysOfWeek,
                      byweekday.map(
                        (weekday) =>
                          UDate.daysOfWeek[
                            new RRuleWeekday(weekday).getJsWeekday()
                          ],
                      ),
                    )
                    .join(", ")
                }`;
              }
              case RRule.MONTHLY: {
                const { options } = rrule;
                if (options.bymonthday.length === 1)
                  return `${base()} on the ${Ordinality.abbreviated(options.bymonthday[0]!)}`;
                if (options.bynmonthday.length === 1) {
                  const dayFromEnd = options.bynmonthday[0]!;
                  if (dayFromEnd === -1) return `${base()} on the last day`;
                  return `${base()} on the ${Ordinality.abbreviated(-dayFromEnd)} to last day`;
                }
                const bynweekday = options.bynweekday?.[0] as
                  | [number, number]
                  | undefined;
                if (bynweekday) {
                  const [weekday, nth] = bynweekday;
                  if (nth > 0)
                    return `${base()} on the ${Ordinality.word(nth)} ${
                      UDate.daysOfWeek[new RRuleWeekday(weekday).getJsWeekday()]
                    }`;
                  else if (nth === -1)
                    return `${base()} on the last ${
                      UDate.daysOfWeek[new RRuleWeekday(weekday).getJsWeekday()]
                    }`;
                  else
                    return `${base()} on the ${Ordinality.word(-nth)} to last ${
                      UDate.daysOfWeek[new RRuleWeekday(weekday).getJsWeekday()]
                    }`;
                }

                throw new UnreachableCaseError();
              }
              case RRule.YEARLY: {
                return `${base()} on ${
                  UDate.months[rrule.options.bymonth[0]! - 1]
                } ${Ordinality.abbreviated(rrule.options.bymonthday[0]!)}`;
              }
              default:
                return base();
            }
          })();
          if (_withoutEnd) return withoutEnd;
          if (rrule.options.until)
            return `${withoutEnd}, until ${UDate.format(rrule.options.until, "Mmmm d, yyyy")}`;
          if (rrule.options.count != null)
            return `${withoutEnd}, ${rrule.options.count} time${rrule.options.count! === 1 ? "" : "s"}`;
          return withoutEnd;
        },
    ),
    { withoutEnd: { withoutEnd: true } },
  );
}

export default URRule;
