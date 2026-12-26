import type { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../../../runtime/errors/index.js";
import { makeSessionTestDatabase } from "../../../testing/database/index.js";
import {
  disableTestAgent,
  seedTestAgent,
} from "../../../testing/seeds/index.js";

import { requireSessionAgent } from "./agent.js";

const agentId = `agent_${"a".repeat(32)}`;
const projectId = "project_01";

const refusal = (body: () => unknown) => {
  try {
    body();
  } catch (error) {
    if (error instanceof NodeRuntimeError)
      return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("Expected the Session start to be refused.");
};

describe("the Agent a Session starts from", () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = makeSessionTestDatabase();
    seedTestAgent(database, { agentId, projectId });
  });

  it("is the latest revision of an active Agent of the Session's Project", () => {
    expect(requireSessionAgent(database, { agentId, projectId })).toMatchObject(
      { id: agentId, revision: "1", state: "active" },
    );
  });

  it("refuses an Agent whose latest revision is disabled", () => {
    disableTestAgent(database, agentId, "2026-08-10T09:00:00.000Z");
    expect(
      refusal(() => requireSessionAgent(database, { agentId, projectId })),
    ).toEqual({
      code: "storage_conflict",
      message: "The Agent is disabled; start the Session from an active Agent.",
    });
  });

  it("refuses an active Agent of another Project", () => {
    expect(
      refusal(() =>
        requireSessionAgent(database, { agentId, projectId: "project_02" }),
      ),
    ).toEqual({
      code: "configuration_invalid",
      message: "The Agent belongs to another Project.",
    });
  });
});
