import Model from "../../../src/Model.js";
import Author from "./Author.js";
import Book from "./Book.js";
import { Money } from "./columns.js";

// Every write-side surface that names a column or an association by a
// contextually typed literal key or a property access: payload keys on
// the verbs, association slot keys, the branded `Target.values` and
// `Target.changes` forms, handle `create`, the upsert pickers, and the
// criteria of `findOrCreateBy`.

const stats = { pages: 1, press: { runs: 1 } };

export const createBook = () =>
  Book.create({ title: "t", genre: "fiction", rating: 1, price: new Money(100), stats, authorId: 1, ownerType: "Author", ownerId: 1 });

// a nested payload: the slot key is the association, the branded inline
// form carries the child's own keys
export const createAuthorWithBooks = () =>
  Author.create({
    fullName: "a",
    books: [Book.values({ title: "nested", genre: "fiction", rating: 1, price: new Money(1), stats, ownerType: "Author", ownerId: 1 })],
  });

// a nested update: the slot key is the association, `changes` carries
// the target's keys
export const retitle = async () =>
  (await Book.first())!.update({ title: "u", author: Author.changes({ fullName: "b" }) });

// handle create: the routing column is injected, the rest are the payload's
export const addBook = async () =>
  (await Author.first())!.books.create({ title: "h", genre: "fiction", rating: 1, price: new Money(1), stats, ownerType: "Author", ownerId: 1 });

// upsert pickers over the columns
export const upsertBook = () =>
  Book.upsert(
    { id: 1, title: "t", genre: "fiction", rating: 1, price: new Money(1), stats, authorId: 1, ownerType: "Author", ownerId: 1 },
    { update: (b) => [b.rating] },
  );

// findOrCreateBy: criteria keys and the extra values
export const findOrCreateAuthor = () => Author.findOrCreateBy({ fullName: "a" }, { slug: "a" });
export const insertAuthors = () => Author.insertAll([{ fullName: "a", slug: "a" }], { onConflict: "skip" });
