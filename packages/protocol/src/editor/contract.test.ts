import { describe, expect, it } from "vitest";

import { COORDINATOR_TOOL_OPERATIONS } from "../coordinator-tool/index.js";
import { localNodeRequestPayloadSchema } from "../local-node/index.js";

import {
  editorListResultSchema as listResult,
  editorOpenParametersSchema as open,
  editorOpenResultSchema as openResult,
} from "./contract.js";
import { EDITOR_FEATURE_OPERATIONS } from "./feature.js";
import { isEditorPath } from "./policy.js";

const receipt = (target: string) => ({
  actorId: "actor_operator_01",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: "2026-12-07T12:00:00.000Z",
  eventCursor: "9",
  method: "editor.open",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: target, type: "editor" },
  updatedAt: "2026-12-07T12:00:00.000Z",
});

describe("editor.open parameters", () => {
  it("takes a relative path inside the worktree and refuses one that leaves it", () => {
    ["src/app.ts", "README.md", "a/b/c.d.ts", "dir with space/x"].forEach(
      (path) => {
        expect(isEditorPath(path)).toBe(true);
      },
    );
    [
      "",
      "/etc/hosts",
      "../secrets",
      "src/../../x",
      "./src",
      "a//b",
      "src/",
      String.raw`src\app.ts`,
      "src/\u0007bell",
      "a".repeat(1025),
    ].forEach((path) => {
      expect(isEditorPath(path)).toBe(false);
      expect(
        open.safeParse({ commandId: "c1", path, sessionId: "session_01" })
          .success,
      ).toBe(false);
    });
  });

  it("names exactly one of a Session and a Project, and a line only with a path", () => {
    const ok = [
      { commandId: "c1", sessionId: "session_01" },
      { commandId: "c1", projectId: "project_01" },
      { commandId: "c1", line: 12, path: "src/a.ts", sessionId: "session_01" },
      { commandId: "c1", editorId: "com.example.editor", sessionId: "s1" },
    ];
    const refused = [
      { commandId: "c1" },
      { commandId: "c1", projectId: "p1", sessionId: "s1" },
      { commandId: "c1", line: 12, sessionId: "session_01" },
      { commandId: "c1", line: 0, path: "a.ts", sessionId: "session_01" },
      { commandId: "c1", editorId: "not an id", sessionId: "session_01" },
      { sessionId: "session_01" },
    ];
    ok.forEach((value) => {
      expect(open.safeParse(value).success).toBe(true);
    });
    refused.forEach((value) => {
      expect(open.safeParse(value).success).toBe(false);
    });
  });

  it("reaches the Node API as a request", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "editor.open",
        parameters: { commandId: "c1", sessionId: "session_01" },
      }).success,
    ).toBe(true);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "editor.list",
        parameters: {},
      }).success,
    ).toBe(true);
  });
});

describe("editor results", () => {
  it("binds an open to its receipt on the opened target", () => {
    const result = {
      commandId: "command_01",
      delivery: "new",
      editor: { id: "configured", label: "my-editor" },
      method: "editor.open",
      path: "src/a.ts",
      receipt: receipt("session_01"),
      target: { id: "session_01", kind: "session" },
    };
    expect(openResult.safeParse(result).success).toBe(true);
    expect(
      openResult.safeParse({ ...result, receipt: receipt("session_02") })
        .success,
    ).toBe(false);
  });

  it("lists editors with where each comes from", () => {
    expect(
      listResult.safeParse({
        defaultEditorId: "configured",
        editors: [
          {
            available: true,
            id: "configured",
            label: "my-editor",
            source: "configured",
          },
          {
            available: true,
            id: "com.example.editor",
            label: "Example Editor",
            source: "detected",
          },
        ],
        method: "editor.list",
      }).success,
    ).toBe(true);
    expect(
      listResult.safeParse({
        editors: [{ available: true, id: "x", label: "", source: "detected" }],
        method: "editor.list",
      }).success,
    ).toBe(false);
  });
});

describe("editor exposure", () => {
  it("is never a Session, coordinator, agent, voice or mobile operation, and answers on loopback alone", () => {
    EDITOR_FEATURE_OPERATIONS.forEach(({ method, projections }) => {
      expect(projections.coordinator).toBe(false);
      expect("session" in projections).toBe(false);
      expect(projections.agent.access).toBe("human-only");
      expect(projections.voice).toBe(false);
      expect(projections.mobile).toBe(false);
      expect(projections.loopbackOnly).toBe(true);
      expect(COORDINATOR_TOOL_OPERATIONS).not.toContain(method);
    });
  });
});
