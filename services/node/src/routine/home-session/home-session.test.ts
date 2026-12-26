import type { DatabaseSync } from "node:sqlite";

import type { RoutineTemplate } from "@maiaos/protocol";
import { beforeEach, describe, expect, it } from "vitest";

import { readAgent } from "../../agents/record/index.js";
import { makeSessionTestDatabase } from "../../testing/database/index.js";
import {
  seedTestAgent,
  seedTestAgentSession,
} from "../../testing/seeds/index.js";

import {
  agentDisabled,
  homeSessionOf,
  homeSessionUnavailable,
  lacksHomeSession,
} from "./index.js";

const agentId = `agent_${"a".repeat(32)}`;
const otherAgentId = `agent_${"b".repeat(32)}`;
const projectId = "project_01";
const homeSessionId = "session_home_01";

const homeOf = (database: DatabaseSync, id = agentId) =>
  homeSessionOf(database, readAgent(database, id)).sessionId;

describe("the home Session of an Agent", () => {
  let database: DatabaseSync;

  beforeEach(() => {
    database = makeSessionTestDatabase();
  });

  it("is the Session the Agent's revision names, while the Session is live", () => {
    seedTestAgent(database, { agentId, homeSessionId, projectId });
    seedTestAgentSession(database, { agentId, sessionId: homeSessionId });

    expect(homeOf(database)).toBe(homeSessionId);
  });

  it("is none when the Agent names no home Session", () => {
    seedTestAgent(database, { agentId, projectId });

    expect(homeOf(database)).toBeUndefined();
  });

  it("is none when the named Session does not exist", () => {
    seedTestAgent(database, { agentId, homeSessionId, projectId });

    expect(homeOf(database)).toBeUndefined();
  });

  it("is none when the named Session is archived or failed", () => {
    seedTestAgent(database, { agentId, homeSessionId, projectId });
    seedTestAgentSession(database, {
      agentId,
      archivedAt: "2026-08-10T09:00:00.000Z",
      sessionId: homeSessionId,
    });
    expect(homeOf(database)).toBeUndefined();

    seedTestAgent(database, {
      agentId: otherAgentId,
      homeSessionId: "session_home_02",
      projectId,
    });
    seedTestAgentSession(database, {
      agentId: otherAgentId,
      sessionId: "session_home_02",
      state: "failed",
    });
    expect(homeOf(database, otherAgentId)).toBeUndefined();
  });

  it("is none when the named Session belongs to another Agent", () => {
    seedTestAgent(database, { agentId, homeSessionId, projectId });
    seedTestAgent(database, { agentId: otherAgentId, projectId });
    seedTestAgentSession(database, {
      agentId: otherAgentId,
      sessionId: homeSessionId,
    });

    expect(homeOf(database)).toBeUndefined();
  });
});

const templateOf = (mode: RoutineTemplate["mode"]): RoutineTemplate => ({
  agentId,
  executor: "codex-cli",
  mode,
  projectId,
  prompt: "Triage the queue.",
});

describe("a routine that needs a home Session", () => {
  it.each([
    ["continue", undefined, true],
    ["continue", homeSessionId, false],
    ["new", undefined, false],
  ] as const)(
    "a %s routine with home Session %s lacks one: %s",
    (mode, home, lacks) => {
      expect(lacksHomeSession(templateOf(mode), home)).toBe(lacks);
    },
  );

  it("names the Agent in its refusals", () => {
    expect(agentDisabled(agentId)).toMatchObject({ code: "agent_disabled" });
    expect(agentDisabled(agentId).message).toContain(agentId);
    expect(homeSessionUnavailable(agentId)).toMatchObject({
      code: "home_session_unavailable",
    });
    expect(homeSessionUnavailable(agentId).message).toContain(agentId);
  });
});
