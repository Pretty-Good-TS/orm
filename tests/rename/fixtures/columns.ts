import { Schema } from "effect";
import Column from "../../../src/model/Column.js";
import Condition from "../../../src/model/Condition.js";
import Derivation from "../../../src/model/Derivation.js";

// A custom column class: the decoded domain is a class, so a record's value
// and every comparison value is a `Money`, never the wire number.
export class Money {
  constructor(readonly cents: number) {}
}

export const Cents = Column.Int32.pipe(
  Column.decodeTo(Schema.instanceOf(Money), {
    decode: (cents) => new Money(cents),
    encode: (money) => money.cents,
  }),
);

// A derivation over int columns; its args object is typed at the definition
// and contextually typed at every application.
export const twice = Derivation.define("rename.twice", Column.Int32)<{ by: number }>(
  (value) => value,
).output(Column.Int32);

// A custom condition; like a derivation, its args object is typed at the
// definition and contextually typed at every application.
export const longerThan = Condition.custom("rename.longerThan")<{ min: number }>({
  matches: () => undefined,
});
