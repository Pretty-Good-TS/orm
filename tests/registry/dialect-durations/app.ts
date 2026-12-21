import { Schema } from "effect";
import { Association, Column, Condition, Model } from "../../../src/index.js";
import type { KyselyAdapter } from "../../../src/adapters/kysely.js";

// The dialect capability, NEGATIVE half. Duration comparison is gated on the
// registered adapter's dialect: Postgres orders intervals, MySQL and SQLite
// store durations as text and cannot. Here the program registers the "mysql"
// dialect, so the comparison surface (gt/lt/order/min/max) must be blocked at
// compile time, while storage and by-value equality stay available. The
// positive half (a "postgres" registration lighting the surface up) is in the
// main suite, tests/types/columns.test-d.ts. tsc fails on unused
// `@ts-expect-error`, so a vacuous pass here is impossible.

interface MysqlDatabase {
  jobs: { id: number; ran: string };
}

declare module "../../../src/index.js" {
  interface Registry {
    adapter: KyselyAdapter<MysqlDatabase, "mysql">;
  }
}

class Detail extends Model.define("Detail", "details", {
  id: Column.Int32,
  jobId: Column.Int32,
  span: Column.Duration,
})
  .associations(
    (Base) =>
      class extends Base {
        job = Association.belongsTo(Job);
      },
  )
  .base() {}

class Job extends Model.define("Job", "jobs", {
  id: Column.Int32,
  ran: Column.Duration,
})
  .associations(
    (Base) =>
      class extends Base {
        detail = Association.hasOne(Detail, { inverse: (d) => d.job });
      },
  )
  .base() {}

declare const d: Temporal.Duration;

// Storage and by-value equality are available on every dialect.
void Job.where({ ran: d });
void Job.where((j) => j.ran.eq(d));
void Job.where((j) => j.ran.neq(d));
void Job.where((j) => j.ran.in([d]));

// Comparison is BLOCKED on the own column: the mysql dialect cannot order durations.
// @ts-expect-error — gt is not offered without a duration-ordering dialect
void Job.where((j) => j.ran.gt(d));
// @ts-expect-error — order is gated the same way (the unorderable marker)
void Job.order((j) => j.ran);
// @ts-expect-error — min needs an orderable domain
void Job.min((j) => j.ran);
// @ts-expect-error — max likewise
void Job.max((j) => j.ran);

// ...and equally on a duration reached through a singular association path
// (the scalar gate — same capability, same block).
void Job.where((j) => j.detail.span.eq(d)); // equality still fine
// @ts-expect-error — a path-reached duration scalar has no gt without the dialect
void Job.where((j) => j.detail.span.gt(d));
// @ts-expect-error — ordering by a path duration is gated too
void Job.order((j) => j.detail.span);

// A custom column over a Duration base follows the same dialect gate: it
// orders as its base, and its base does not order here.
class Span {
  constructor(readonly text: string) {}
}
const SpanColumn = Column.Duration.pipe(
  Column.decodeTo(Schema.instanceOf(Span), {
    decode: (duration) => new Span(duration.toString()),
    encode: (span) => Temporal.Duration.from(span.text),
  }),
);
class Task extends Model.define("Task", "tasks", { id: Column.Int32, span: SpanColumn }).base() {}
void Task.where((t) => t.span.eq(new Span("PT1H")));
// @ts-expect-error gt follows the Duration base, which the mysql dialect cannot order
void Task.where((t) => t.span.gt(new Span("PT1H")));
// @ts-expect-error order likewise
void Task.order((t) => t.span);

// A duration the dialect cannot order is not a composite component either,
// own or through a path: the component floor is the order floor.
// @ts-expect-error a non-orderable duration fails the component floor
void Job.where((j) => Condition.composite(j.ran, j.id).gt([d, 1]));
// @ts-expect-error the same through a singular path
void Job.where((j) => Condition.composite(j.detail.span, j.id).gt([d, 1]));
