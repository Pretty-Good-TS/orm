import Model from "../../../src/Model.js";
import Condition from "../../../src/model/Condition.js";
import Preload from "../../../src/model/Preload.js";
import Author from "./Author.js";
import Book from "./Book.js";
import { longerThan, Money, twice } from "./columns.js";
import { spec } from "./usage.js";

// Every query-side surface that names a column, an association, a scope, or
// an alias key by property access or by a contextually typed literal key.

// order / pluck / whole-relation aggregates: picker property accesses
export const byRating = () => Book.order((b) => b.rating, "desc").all();
export const titles = () => Book.pluck((b) => b.title);
export const lowest = () => Book.min((b) => b.rating);
export const highest = () => Book.max((b) => b.rating);
export const total = () => Book.sum((b) => b.rating);
export const mean = () => Book.avg((b) => b.rating);

// group keys: a column pick, and an alias key read back through groups.get
export const byGenre = async () => {
  const groups = await Book.groupBy((b) => b.genre).all();
  return groups.get("fiction");
};
export const byKeyedGenre = async () => {
  const groups = await Book.groupBy((b) => ({ g: b.genre })).all();
  return groups.get({ g: "fiction" });
};

// aggregate alias keys read back on the row; having over an aggregate pick
export const genreStats = async () => {
  const rows = await Book.groupBy((b) => b.genre)
    .aggregate((g) => ({ n: g.count(), top: g.max((b) => b.rating) }))
    .having((g) => g.sum((b) => b.rating).gt(0))
    .all();
  const fiction = rows.get("fiction")!;
  return [fiction.n, fiction.top];
};
export const keyedStats = async () => {
  const rows = await Book.groupBy((b) => ({ k: b.genre })).aggregate((g) => ({ n: g.count() })).all();
  return rows.get({ k: "fiction" });
};

// projection: entry keys read back on the row; a scalar entry over a plural
export const projected = async () => {
  const rows = await Book.select((b) => ({ x: b.title, taggingCount: b.taggings.count() })).all();
  return rows.map((row) => [row.x, row.taggingCount]);
};

// criteria doors beyond where
export const bump = () => Book.updateAll({ rating: 1 });
export const findTitled = () => Book.findBy({ title: "t" });

// scalar paths through singular associations, and a plural aggregate with a filter
export const byAuthorName = () => Book.where((b) => b.author.fullName.eq("x")).all();
export const wellRated = () =>
  Author.where((a) => a.books.count((b) => b.rating.gt(3)).gte(2)).all();

// composite rows and derived refs over column refs
export const afterCursor = () =>
  Book.where((b) => Condition.composite(b.rating, b.id).gt([1, 1])).all();
export const doubled = () => Book.where((b) => twice(b.rating, { by: 2 }).gt(1)).all();

// custom column classes as values
export const priced = () => Book.where({ price: new Money(100) }).all();
export const pricedAbove = () => Book.where((b) => b.price.gt(new Money(100))).all();

// aggregate preloads: the demand and the served verb on the loaded record
export const aggregateSpec = {
  books: Preload.aggregate(Book, (p) => p.max((b) => b.rating)),
} satisfies Model.Includes<Author>;
export const topRating = async () => {
  const author = (await Author.includes(aggregateSpec).first())!;
  return author.books.max((b) => b.rating).value;
};

// loaded branches read through a resolved type, and through Preload.fn
export const loadedBooks = (author: Preload.Resolved<typeof Author, typeof spec>) => author.books;
export const bookCount = Preload.fn(Preload.spec(Author, { books: {} }), (author) => author.books.length);

// toJSON keys mirror the columns
export const serialized = async () => (await Book.first())!.toJSON().title;

// includes at depth, through a through-association and a nested belongsTo
export const deepInclude = () =>
  Author.includes({ books: { tags: {}, taggings: { tag: {} } } }).all();

// narrowed scope and scope args
export const fictionOnly = () => Book.fiction().all();
export const ratedAbove = () => Book.ratedAbove({ floor: 3 }).all();
export const bumpRecent = () => Book.recent().updateAll({ rating: 2 });

// scope calls inside an aggregate demand and on the loaded branch
export const recentCountSpec = {
  books: Preload.aggregate(Book, (p) => p.recent().count()),
} satisfies Model.Includes<Author>;
export const recentCount = async () =>
  (await Author.includes(recentCountSpec).first())!.books.recent().count().value;

// nested include keys under a scoped branch
export const scopedDeep = () =>
  Author.includes({ books: Model.scoped(Book.scopes.recent, { tags: {} }) }).all();

// record reads narrowed by a scope and by criteria, and a nested loaded read
export const narrowedGenre = async () => (await Book.fiction().first())!.genre;
export const criteriaGenre = async () => (await Book.where({ genre: "fiction" }).first())!.genre;
export const nestedLoaded = async () =>
  (await Author.includes({ books: { author: {} } }).first())!.books[0]!.author;

// toJSON through a json column: the schema's encoded side
export const serializedPages = async () => (await Book.first())!.toJSON().stats.pages;

// custom condition args, and a json path pick inside pluck
export const longTitles = () => Book.where(longerThan({ min: 3 })).all();
export const pageCounts = () => Book.pluck((b) => b.stats.at((f) => f.pages));

// A json path through a singular association: the same picker, the
// derivation pushed inside the path's scalar select.
export const authorsOfLongLatest = () =>
  Author.where((a) => a.latestBook.stats.at((f) => f.press.runs).gt(1)).all();
export const statsPages = async () => (await Book.first())!.stats.pages;

// the array overload of the include door: every element must rename
export const arrayDoor = () => Author.includes([{ latestBook: {} }, { books: {} }]).all();
// a nested ARRAY branch value: the second element must rename too
export const nestedArray = () => Author.includes({ books: [{ tags: {} }, { author: {} }] }).all();

// a nested ARRAY branch value inside a Preload.spec literal, and inside a
// scoped value's children: the second element must rename in both
export const specNestedArray = Preload.spec(Author, { books: [{ tags: {} }, { author: {} }] });
export const scopedNestedArray = () =>
  Author.includes({
    books: Model.scoped(Book.scopes.recent, { taggings: [{ tag: {} }, { book: {} }] }),
  }).all();

// an annotation spec: the pick's ref renames, and the member key is the
// author's own (read back on the record)
export const annotated = async () => {
  const author = (await Author.includes(
    Preload.annotate(Author, (a) => ({ d: a.fullName, n: a.books.count() })),
  ).first())!;
  return [author.d, author.n];
};
