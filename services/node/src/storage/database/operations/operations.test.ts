import { describe, expectTypeOf, it } from "vitest";

import type { NodeDatabaseResource } from "../index.js";

import type { NodeDatabaseOperations } from "./index.js";

describe("the Node database operations", () => {
  it("are the part of the Node database resource that needs no application code", () => {
    expectTypeOf<NodeDatabaseResource>().toExtend<NodeDatabaseOperations>();
  });

  it("leave the run ledger and the health reader to the resource", () => {
    expectTypeOf<NodeDatabaseResource>().toHaveProperty("runLedger");
    expectTypeOf<NodeDatabaseResource>().toHaveProperty("health");
    expectTypeOf<NodeDatabaseOperations>().not.toHaveProperty("runLedger");
    expectTypeOf<NodeDatabaseOperations>().not.toHaveProperty("health");
  });
});
