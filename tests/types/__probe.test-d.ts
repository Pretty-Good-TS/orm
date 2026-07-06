import type Class from "../../src/model/Class.js";
import Model from "../../src/Model.js";

// A direct-reference hasMany/belongsTo signature (probe only).
declare const hasManyDirect: <T extends Class>(target: T) => Model.HasMany<T>;
declare const belongsToDirect: <T extends Class>(target: T) => Model.BelongsTo<T>;

// 1. Same-file FORWARD reference in a field initializer — does TS allow it?
class Author extends Model.define("Author", "authors", {
  id: Model.Number,
}).base() {
  books = hasManyDirect(Book); // Book is declared BELOW
}

// 2. Mutual direct references — any circular-inference (TS7022) fallout?
class Book extends Model.define("Book", "books", {
  id: Model.Number,
}).base() {
  author = belongsToDirect(Author);
}

const probe = (a: Author, b: Book) => {
  const bookTarget: Model.RecordType<Book> = null! as Awaited<
    Model.RecordType<Author>["books"]
  >[number];
  void bookTarget;
  void a;
  void b;
};
void probe;
