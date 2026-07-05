import Model from "../../../src/Model.js";
import Author from "./Author.js";
import Book from "./Book.js";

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

export type AuthorWithBooks = Model.Preloaded<typeof Author, typeof spec>;

export const query = () =>
  Book.where({ title: "t", genre: "fiction" })
    .recent()
    .all();

export const serialize = (
  author: Model.Preloaded<typeof Author, { books: {} }>,
) => author;
