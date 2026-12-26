import { describe, expect, it } from "vitest";

import { readAgent } from "../../agents/index.js";
import { makeSessionTestDatabase } from "../database/index.js";

import { disableTestAgent, seedTestAgent } from "./index.js";

const agentId = `agent_${"a".repeat(32)}`;

describe("seeds", () => {
  it("seeds an active Agent and appends its disabling revision", () => {
    const database = makeSessionTestDatabase();
    seedTestAgent(database, { agentId, projectId: "project_01" });
    expect(readAgent(database, agentId)).toMatchObject({
      revision: "1",
      state: "active",
    });

    disableTestAgent(database, agentId, "2026-08-10T09:00:00.000Z");
    expect(readAgent(database, agentId)).toMatchObject({
      revision: "2",
      state: "disabled",
    });
  });
});
