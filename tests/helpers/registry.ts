import type { KyselyAdapter } from "../../src/adapters/kysely.js";
import type Adapter from "../../src/query/Adapter.js";
import Orm from "../../src/Orm.js";

// The MAIN test program registers the kysely adapter as its reference
// implementation: every typed surface the Registry drives (`Model.query`,
// `relation.query`/`.filter`, handle anchors, `Orm.adapter()`,
// `Orm.transaction`) is fully typed against `TestDatabase` suite-wide, so
// type tests assert the real surface instead of the unregistered error
// types. The negative spaces live in their own tsc programs (augmentations
// merge program-wide): tests/registry/unregistered pins the error types an
// app sees BEFORE registering; tests/registry/fixture keeps a deliberately
// NARROW Database for absent-table gating.
//
// This file rides into the program via the root tsconfig include — no
// import is needed for the augmentation to apply (and the isolated fixture
// programs must NOT include it, or the two augmentations would collide).

/** The reference schema: one table per model in tests/helpers/models.ts,
 * snake-cased — what the model ↔ schema seam check compares against. */
export interface TestDatabase {
  users: { id: number; email: string; role: string };
  profiles: { id: number; user_id: number; bio: string | null };
  payment_methods: {
    id: number;
    user_id: number;
    kind: string;
    status: string;
    charges_count: number;
  };
  charges: { id: number; payment_method_id: number; amount: number };
  notes: {
    id: number;
    subject_type: string | null;
    subject_id: number | null;
    body: string;
  };
  organizations: { id: number; name: string; plan: string };
  memberships: {
    id: number;
    user_id: number;
    organization_id: number;
    role: string;
  };
}

// The metadata channels are declared here too, so the suite type-tests the
// DECLARED half of the contract (authoring checked, reads typed, unknown keys
// refused). tests/registry/unregistered pins the undeclared half, where both
// bags stay open.
declare module "../../src/index.js" {
  interface Registry {
    adapter: KyselyAdapter<TestDatabase, "postgres">;
    scopeMeta: { title?: string; expose?: boolean };
    columnMeta: { label?: string; expose?: boolean };
  }
}

/** The main suite's deliberate type/runtime split: FakeAdapter EXECUTES
 * while the registered type stays the kysely reference, so `configure`'s
 * registry check (which would correctly reject a FakeAdapter) is opted out
 * of here — in exactly one place — for runtime tests that exercise ambient
 * resolution. */
export const configureAdapter = (adapter: Adapter | undefined): void =>
  Orm.configure({ adapter: adapter as Orm.DefaultAdapter | undefined });

/** The same opt-out for the Effect edge: `Orm.layer` over a FakeAdapter,
 * cast through the structural interface. */
export const layerOf = (adapter: Adapter) => Orm.layer(adapter as Orm.DefaultAdapter);
