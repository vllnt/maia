import { EXECUTOR_IDS } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  isSameBinding,
  switchDigest,
  switchedExecutor,
  switchProofBinding,
} from "./switch.js";

const source = {
  connectionId: "connection_a",
  effort: "high",
  kind: EXECUTOR_IDS.codex,
  model: "model-a",
} as const;

describe("switched executor", () => {
  it("lays a model over the Session's own account and effort", () => {
    expect(switchedExecutor(source, { model: "model-b" })).toEqual({
      connectionId: "connection_a",
      effort: "high",
      kind: EXECUTOR_IDS.codex,
      model: "model-b",
    });
  });

  it("drops the model of another account, since the old account served it, and keeps the effort", () => {
    expect(switchedExecutor(source, { connectionId: "connection_b" })).toEqual({
      connectionId: "connection_b",
      effort: "high",
      kind: EXECUTOR_IDS.codex,
    });
  });

  it("leaves a new executor's account to the Node and keeps none of the old settings", () => {
    expect(
      switchedExecutor(source, { executor: EXECUTOR_IDS.claudeCode }),
    ).toEqual({ kind: EXECUTOR_IDS.claudeCode });
  });

  it("takes the account a target names on a new executor", () => {
    expect(
      switchedExecutor(source, {
        connectionId: "connection_c",
        executor: EXECUTOR_IDS.claudeCode,
      }),
    ).toEqual({ connectionId: "connection_c", kind: EXECUTOR_IDS.claudeCode });
  });
});

describe("same binding", () => {
  it("is the executor, account and model the Session already has", () => {
    expect(
      isSameBinding(source, switchedExecutor(source, { model: "model-a" })),
    ).toBe(true);
  });

  it("differs by executor, account or model", () => {
    [
      { executor: EXECUTOR_IDS.claudeCode },
      { connectionId: "connection_b" },
      { model: "model-b" },
    ].forEach((target) => {
      expect(isSameBinding(source, switchedExecutor(source, target))).toBe(
        false,
      );
    });
  });
});

describe("switch digest", () => {
  const input = {
    commandId: "command_switch",
    expectedRevision: "3",
    sessionId: "session_a",
    target: { connectionId: "connection_b", model: "model-b" },
  };

  it("is 64 hex digits and ignores key order", () => {
    const digest = switchDigest("actor_local_user", input);
    expect(digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(
      switchDigest("actor_local_user", {
        ...input,
        target: { connectionId: "connection_b", model: "model-b" },
      }),
    ).toBe(digest);
  });

  it("binds the actor, command, revision, Session and target", () => {
    const digest = switchDigest("actor_local_user", input);
    const changed = [
      switchDigest("actor_other", input),
      switchDigest("actor_local_user", {
        ...input,
        commandId: "command_other",
      }),
      switchDigest("actor_local_user", { ...input, expectedRevision: "4" }),
      switchDigest("actor_local_user", { ...input, sessionId: "session_b" }),
      switchDigest("actor_local_user", {
        ...input,
        target: { model: "model-b" },
      }),
    ];
    expect(new Set([digest, ...changed]).size).toBe(changed.length + 1);
  });

  it("seals the digest with the instant the preview expires", () => {
    expect(switchProofBinding("abc", "2026-11-19T10:00:30.000Z")).toBe(
      "abc\n2026-11-19T10:00:30.000Z",
    );
  });
});
