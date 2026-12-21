import Model from "../../../src/Model.js";
import Column from "../../../src/model/Column.js";

// Traits in their own fixture (traits.md, the rename gate): a scope, a
// member, a static, a parameter slot, each declared once here and reached
// from the hosts.
export interface SoftDeleteParams extends Model.Trait.Params {
  readonly cascade?: boolean;
}

export class SoftDelete extends Model.trait({ deletedAt: Column.Nullable(Column.Instant) })
  .params<SoftDeleteParams>({})
  .scope({
    active: (q) => q.where({ deletedAt: null }),
    deleted: (q) => q.where((r) => r.deletedAt.isNotNull()),
  })
  .base() {
  isDeleted() {
    return this.deletedAt !== null;
  }
  restore() {
    return Model.record<SoftDelete>(this).update({ deletedAt: null });
  }
  static restoreAll() {
    return this.deleted().updateAll({ deletedAt: null });
  }
}

// A second trait colliding with SoftDelete on a member and a scope: the
// host's `.override` picker names them.
export class Archivable extends Model.trait({ archivedAt: Column.Nullable(Column.Instant) })
  .scope({ active: (q) => q.where({ archivedAt: null }) })
  .base() {
  isDeleted() {
    return this.archivedAt !== null;
  }
}

// A requirement across `.extends`: the host declares the member itself.
export abstract class Trashable extends Model.trait().extends<Trashable.Abstract>().base() {
  trashLabel() {
    return `trash:${this.trashName()}`;
  }
}
export namespace Trashable {
  export abstract class Abstract {
    abstract trashName(): string;
  }
}
