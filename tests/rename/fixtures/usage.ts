import Model from "../../../src/Model.js";
import Preload from "../../../src/model/Preload.js";
import Author from "./Author.js";
import Book from "./Book.js";
import Tag from "./Tag.js";

// A shared preload spec: scope refs + combinators + nesting. The `satisfies`
// is what links the literal's keys to the association declarations for
// rename — a free-floating object literal has no contextual type otherwise.
export const spec = {
  books: Model.scoped(
    Model.or(Book.scopes.recent, Book.scopes.byGenre("fiction")),
    { author: {} },
  ),
} satisfies Model.Includes<Author>;

export const loadAuthors = () => Author.includes(spec).all();

export const plainInclude = () =>
  Author.includes({ books: { author: {} } }).all();

export type AuthorWithBooks = Preload.Resolved<typeof Author, typeof spec>;

export const query = () =>
  Book.where({ title: "t", genre: "fiction" })
    .recent()
    .all();

export const serialize = (
  author: Preload.Resolved<typeof Author, { books: {} }>,
) => author;

export const polymorphicInclude = () => Book.includes({ owner: {} }).all();

// The stored reference read off the unloaded handle: the member is a
// property access, `ref` the handle's own reader.
export const coverReference = async () => {
  const book = (await Book.first())!;
  return book.cover.ref;
};

// A through include: the key is the association member, same as any branch.
export const throughInclude = () => Book.includes({ tags: {} }).all();

// Existence filters reference associations as property accesses in the
// expression builder — they co-rename with the member declaration.
export const authorsWithRecentBooks = () =>
  Author.where((a) => a.books.some(Book.scopes.recent)).all();

// Correlated filters close over the outer builder's refs — the outer column
// is a property access too, so it co-renames with the column definition.
export const selfTitledAuthors = () =>
  Author.where((a) => a.books.some((b) => b.title.eq(a.fullName))).all();

// Column refs for hand-written native queries: property accesses against the
// homomorphic cols projection, so they co-rename with the column definitions
// (a raw "books.title" string never would).
export const titleRef = Book.cols.title;
export const aliasedNameRef = Author.alias("a").cols.fullName;

// A column with a stated name (Column.name): its criteria key, ref and cols
// entry are the property, so they co-rename; the stored name is the column's.
export const shelfMarkRef = Book.cols.shelfMark;
export const byShelfMark = () => Book.where({ shelfMark: "A1" }).where((b) => b.shelfMark.isNull()).all();

// Json path pickers: property accesses over the schema's own fields, so a
// struct field renames through every picker (a path string never would).
export const longBooks = () => Book.where((b) => b.stats.at((f) => f.pages).gt(300)).all();
export const byPressRuns = () => Book.order((b) => b.stats.at((f) => f.press.runs)).all();

// The composable-spec pattern: specs built and merged by Preload.
export const composedSpec = Preload.spec(Author, { books: {} }, spec);
export const serializeComposed = (
  author: Preload.Resolved<typeof composedSpec>,
) => author;

// Trait surfaces on the hosts: a scope call, a scope ref, a scoped preload
// ref, an include literal for a trait association, and members and a
// static on host records (traits.md, the rename gate).
export const deletedBooks = () => Book.deleted().all();
export const deletedRef = Book.scopes.deleted;
export const authorsWithDeletedBooks = () => Author.includes({ books: Model.scoped(Book.scopes.deleted, {}) }).all();
export const taggedAuthors = () => Author.includes({ taggings: {} }).all();
export const restoreBook = async () => {
  const book = (await Book.first())!;
  return book.isDeleted() ? book.restore() : undefined;
};
export const restoreBooks = () => Book.restoreAll();
export const authorLabel = async () => (await Author.first())!.trashLabel();

// The list form of record.include: a tree and an array of trees, on both
// surfaces (immutable-records.md "A list of records").
export const includeList = async () => Author.include(await Author.all(), { books: { author: {} } });
export const includeListKept = async () =>
  Author.include.keepColumns(await Author.all(), [{ latestBook: {} }, { books: {} }]);

// A hasOne whose target is a relation (has-one-relation-target.md): the member in
// an include literal, a spec, a where path, an order path and an existence
// filter.
export const topBooks = () => Author.includes({ topBook: { author: {} } }).all();
export const topBookSpec = Preload.spec(Author, { topBook: {} });
export const byTopBook = () =>
  Author.where((a) => a.topBook.title.eq("x"))
    .order((a) => a.topBook.rating)
    .all();
export const withTopBook = () => Author.where((a) => a.topBook.some((b) => b.rating.gte(4))).all();
export const lazyTopBook = async () => (await (await Author.first())!.topBook)?.title;

// One target of a polymorphic member (polymorphic-narrowing.md): the class
// passed to `is` and `Preload.is`, the member, the target's columns, and a
// child inside an entry.
export const heldByAuthor = () =>
  Book.where((b) => b.holder.is(Author).some((a) => a.fullName.eq("x")))
    .order((b) => b.holder.is(Author).slug)
    .all();
export const narrowedInclude = () => Book.includes({ holder: Preload.is(Author, { latestBook: {} }) }).all();
export const narrowedIncludes = () =>
  Book.includes({ holder: [Preload.is(Author, { topBook: {} }), Preload.is(Tag, {})] }).all();
export const narrowedRead = async () => (await narrowedInclude())[0]!.holder?.is(Author)?.fullName;
export const coveredByAuthor = () =>
  Book.where((b) => b.cover.is(Author).some((a) => a.fullName.eq("x")))
    .order((b) => b.cover.is(Author).slug)
    .all();
export const pinnedOwner = async () =>
  (await Book.where({ holderType: Tag.modelName, ownerType: Author.modelName }).includes({ owner: {} }).first())!.owner
    .slug;

// An ordered hasMany (ordered-has-many.md): the member in an include
// literal, a spec, an existence filter, an aggregate and a write through it.
export const rankedBooks = () => Author.includes({ rankedBooks: { author: {} } }).all();
export const rankedSpec = Preload.spec(Author, { rankedBooks: {} });
export const withRanked = () => Author.where((a) => a.rankedBooks.some((b) => b.rating.gte(4))).all();
export const lazyRanked = async () => (await (await Author.first())!.rankedBooks).map((b) => b.title);
