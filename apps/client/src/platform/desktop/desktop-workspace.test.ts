import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/sdk";
import { Effect } from "effect";

import type { DesktopTerminalInvoke } from "./desktop-terminal.ts";
import { desktopTerminalBridgePolicy } from "./desktop-terminal.ts";
import { makeDesktopWorkspaceScopeService } from "./desktop-workspace.ts";

const recordedAt = "2026-08-09T20:00:00.000Z";
const workspace = {
  createdAt: recordedAt,
  id: "workspace_01",
  kind: "local-main",
  name: "main",
  projectId: "project_01",
  revision: "2",
  schemaVersion: 1,
  state: "ready",
  updatedAt: recordedAt,
} as const;
const context = {
  contextRevision: "2",
  schemaVersion: 1,
  systemPromptInput: {
    contextRevision: "2",
    focus: { projectId: "project_01", repositoryId: "repository_01" },
    members: [
      {
        projectId: "project_01",
        projectRevision: "1",
        repositoryId: "repository_01",
        repositoryRevision: "1",
      },
    ],
    schemaVersion: 1,
    workspaceId: workspace.id,
    workspaceRevision: workspace.revision,
  },
  updatedAt: recordedAt,
  workspaceId: workspace.id,
  workspaceRevision: workspace.revision,
} as const;

void test("Desktop Workspace scope uses only the bounded SDK terminal transport", async () => {
  const calls: {
    readonly command: string;
    readonly parameters: Record<string, unknown>;
  }[] = [];
  const invokeNative: DesktopTerminalInvoke = <T>(
    command: "terminal_cancel" | "terminal_request",
    parameters: Record<string, unknown>,
  ) => {
    calls.push({ command, parameters });
    assert.equal(command, "terminal_request");
    const envelope = parameters.envelope as {
      readonly messageId: string;
      readonly payload: {
        readonly method: string;
        readonly parameters: unknown;
      };
    };
    assert.equal(envelope.payload.method, "workspace.context.show");
    assert.deepEqual(envelope.payload.parameters, {});
    return Promise.resolve({
      correlationId: envelope.messageId,
      kind: "response",
      messageId: "response_workspace_context",
      payload: {
        ok: true,
        result: { context, method: "workspace.context.show", workspace },
      },
      protocolVersion: MAIA_PROTOCOL_VERSION,
    } as T);
  };

  const scope = await Effect.runPromise(
    makeDesktopWorkspaceScopeService(invokeNative).refresh(),
  );
  assert.equal(scope.context.workspaceId, workspace.id);
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0]?.parameters.deadlineMs,
    desktopTerminalBridgePolicy.deadlineMs,
  );
  assert.match(String(calls[0]?.parameters.requestId), /^renderer_/u);
});
