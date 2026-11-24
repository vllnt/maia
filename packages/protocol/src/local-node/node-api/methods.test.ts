import { describe, expect, it } from "vitest";

import {
  agentExposureOf,
  MAIA_FEATURE_OPERATIONS,
} from "../../feature/index.js";

import {
  AGENT_REQUEST_OPERATION_IDS,
  LOCAL_NODE_REQUEST_METHODS,
} from "./methods.js";

describe("canonical Agent request eligibility", () => {
  it("explicitly classifies every method in the registry without adding operation IDs", () => {
    expect(
      new Set(
        LOCAL_NODE_REQUEST_METHODS.map(
          (method) => agentExposureOf(method).access,
        ),
      ),
    ).toEqual(new Set(["eligible", "human-only", "unsupported"]));
  });

  it("projects reviewed requests, not implemented Agent tools", () => {
    expect(AGENT_REQUEST_OPERATION_IDS).toEqual([
      "node.status",
      "session.list",
      "session.show",
      "turn.show",
      "voice.managed-turn.preview",
    ]);
    expect(Object.isFrozen(AGENT_REQUEST_OPERATION_IDS)).toBe(true);
    expect(AGENT_REQUEST_OPERATION_IDS).toEqual(
      MAIA_FEATURE_OPERATIONS.filter(
        ({ projections }) => projections.agent.access === "eligible",
      )
        .map(({ method }) => method)
        .toSorted(),
    );
    expect(agentExposureOf("voice.managed-turn.confirm").access).toBe(
      "human-only",
    );
    expect(agentExposureOf("execution.command.run").access).toBe("unsupported");
  });

  it("preserves explicit denial for context and spawn and human grant review", () => {
    (
      [
        "project.context.list",
        "project.context.record",
        "project.context.show",
        "session.spawn",
      ] as const
    ).forEach((method) => {
      expect(agentExposureOf(method).access).toBe("unsupported");
    });
    expect(agentExposureOf("session.agent-permission.preview").access).toBe(
      "human-only",
    );
    expect(agentExposureOf("session.agent-permission.confirm").access).toBe(
      "human-only",
    );
  });
});
