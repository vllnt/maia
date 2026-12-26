import type { DatabaseSync } from "node:sqlite";

import { beforeEach, describe, expect, it } from "vitest";

import { NodeRuntimeError } from "../../runtime/errors/index.js";
import { makeSessionTestDatabase } from "../../testing/database/index.js";
import { disableTestAgent, seedTestAgent } from "../../testing/seeds/index.js";

import { readAgent, readAgentRevision, sessionHarness } from "./index.js";

const agentId = `agent_${"a".repeat(32)}`;
const projectId = "project_01";

const refusal = (body: () => unknown): NodeRuntimeError => {
  try {
    body();
  } catch (error) {
    if (error instanceof NodeRuntimeError) return error;
    throw error;
  }
  throw new Error("expected the call to fail");
};

describe("Agent record", () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = makeSessionTestDatabase();
    seedTestAgent(database, { agentId, projectId });
  });

  it("reads the latest revision, and any earlier revision by number", () => {
    disableTestAgent(database, agentId, "2026-08-10T09:00:00.000Z");

    expect(readAgent(database, agentId)).toMatchObject({
      revision: "2",
      state: "disabled",
    });
    expect(readAgentRevision(database, agentId, "1")).toMatchObject({
      revision: "1",
      state: "active",
    });
  });

  it("refuses an Agent or revision that does not exist", () => {
    expect(refusal(() => readAgent(database, "agent_missing")).code).toBe(
      "resource_not_found",
    );
    expect(refusal(() => readAgentRevision(database, agentId, "9")).code).toBe(
      "resource_not_found",
    );
  });
});

const agentOn = (
  harness: "claude-code" | "codex-cli" | "maia-agent" | "pi",
) => {
  const database = makeSessionTestDatabase();
  seedTestAgent(database, { agentId, harness, projectId });
  return readAgent(database, agentId);
};

describe("Agent session harness", () => {
  it.each(["claude-code", "codex-cli"] as const)(
    "starts a Session on the %s vendor harness",
    (harness) => {
      expect(sessionHarness(agentOn(harness))).toBe(harness);
    },
  );

  it.each(["maia-agent", "pi"] as const)(
    "refuses an Agent on the %s runtime, which cannot start a Session yet",
    (harness) => {
      const error = refusal(() => sessionHarness(agentOn(harness)));

      expect(error.code).toBe("configuration_invalid");
      expect(error.message).toContain(
        `A ${harness} Agent cannot start a Session yet`,
      );
    },
  );
});
