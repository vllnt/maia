import { describe, expect, it } from "vitest";

import { MAIA_FEATURE_OPERATIONS } from "../feature/registry.js";

import {
  AGENT_REQUEST_OPERATION_IDS,
  LOCAL_NODE_METHOD_EXPOSURE,
  LOCAL_NODE_REQUEST_METHODS,
} from "./methods.js";

describe("canonical Agent request eligibility", () => {
  it("explicitly classifies every method without adding operation IDs", () => {
    expect(Object.keys(LOCAL_NODE_METHOD_EXPOSURE).sort()).toEqual(
      [...LOCAL_NODE_REQUEST_METHODS].sort(),
    );
    expect(new Set(Object.values(LOCAL_NODE_METHOD_EXPOSURE))).toEqual(
      new Set(["eligible", "human-only", "unsupported"]),
    );
    expect(Object.isFrozen(LOCAL_NODE_METHOD_EXPOSURE)).toBe(true);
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
      LOCAL_NODE_REQUEST_METHODS.filter(
        (method) => LOCAL_NODE_METHOD_EXPOSURE[method] === "eligible",
      ),
    );
    expect(
      MAIA_FEATURE_OPERATIONS.every((entry) => !entry.projections.agent),
    ).toBe(true);
    expect(LOCAL_NODE_METHOD_EXPOSURE["voice.managed-turn.confirm"]).toBe(
      "human-only",
    );
    expect(LOCAL_NODE_METHOD_EXPOSURE["execution.command.run"]).toBe(
      "unsupported",
    );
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
      expect(LOCAL_NODE_METHOD_EXPOSURE[method]).toBe("unsupported");
    });
    expect(LOCAL_NODE_METHOD_EXPOSURE["session.agent-permission.preview"]).toBe(
      "human-only",
    );
    expect(LOCAL_NODE_METHOD_EXPOSURE["session.agent-permission.confirm"]).toBe(
      "human-only",
    );
  });
});
