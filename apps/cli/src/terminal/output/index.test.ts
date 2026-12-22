import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";

import { makeTestCli } from "../../testing/cli.js";
import {
  createIo,
  liveCapability,
  makeDependencies,
  recordedAt,
  terminal,
} from "../testing/node.js";

void test("projects compact list, show, read, and events JSON", async () => {
  const live = {
    capability: liveCapability,
    chunkHead: "0",
    cleanup: { semantic: "known_identity_members", state: "pending" },
    createdAt: recordedAt,
    eventHead: "1",
    generation: 1,
    id: "terminal_live_01",
    mutationHead: "1",
    projectId: "project_01",
    revision: "1",
    schemaVersion: "maia.terminal-session/v1alpha1",
    state: "running",
    updatedAt: recordedAt,
    viewport: { columns: 120, rows: 40 },
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  } as const;
  const chunk = {
    bytesBase64: Buffer.from("ready\r\n").toString("base64"),
    capability: liveCapability,
    cursor: "1",
    generation: 1,
    recordedAt,
    schemaVersion: "maia.terminal-observer-event/v1alpha1",
    terminalId: live.id,
  } as const;
  const outputEvent = {
    bytesBase64: chunk.bytesBase64,
    capability: liveCapability,
    cursor: "1",
    recordedAt,
    schemaVersion: "maia.terminal-observer-event/v1alpha1",
    terminalGeneration: 1,
    terminalId: live.id,
    type: "output",
  } as const;
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      listTerminalEvents: () =>
        Effect.succeed({
          ok: true,
          value: {
            headTerminalCursor: "1",
            items: [outputEvent],
            method: "terminal.events.list",
            terminalId: live.id,
          },
        }),
      listTerminals: () =>
        Effect.succeed({
          ok: true,
          value: {
            items: [live, { ...live, id: "terminal_live_02" }],
            method: "terminal.list",
          },
        }),
      readTerminal: () =>
        Effect.succeed({
          ok: true,
          value: {
            headChunkCursor: "1",
            items: [chunk],
            method: "terminal.read",
            terminalId: live.id,
          },
        }),
      showTerminal: () =>
        Effect.succeed({
          ok: true,
          value: { method: "terminal.show", terminal: live },
        }),
    }),
  );

  assert.equal(
    await cli(
      ["terminal", "list", "--workspace", live.workspaceId, "--json"],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  const listed = JSON.parse(capture.stdout[0] ?? "");
  assert.deepEqual(listed, {
    ok: true,
    result: {
      command: "terminal.list",
      count: 2,
      items: [
        {
          generation: 1,
          id: "terminal_live_01",
          projectId: "project_01",
          revision: "1",
          state: "running",
          workspaceId: "workspace_01",
          workspaceRevision: "1",
        },
        {
          generation: 1,
          id: "terminal_live_02",
          projectId: "project_01",
          revision: "1",
          state: "running",
          workspaceId: "workspace_01",
          workspaceRevision: "1",
        },
      ],
      workspaceId: live.workspaceId,
    },
  });
  assert.equal(
    Buffer.byteLength(capture.stdout[0] ?? "", "utf8") <= 2048,
    true,
  );
  assert.doesNotMatch(capture.stdout[0] ?? "", /capability|schemaVersion/u);

  assert.equal(
    await cli(["terminal", "show", live.id, "--json"], "0.0.0", capture.io),
    0,
  );
  assert.deepEqual(JSON.parse(capture.stdout[1] ?? ""), {
    ok: true,
    result: {
      command: "terminal.show",
      terminal: {
        generation: 1,
        id: live.id,
        projectId: live.projectId,
        revision: live.revision,
        state: live.state,
        viewport: live.viewport,
        workspaceId: live.workspaceId,
        workspaceRevision: live.workspaceRevision,
      },
    },
  });

  assert.equal(
    await cli(["terminal", "read", live.id, "--json"], "0.0.0", capture.io),
    0,
  );
  assert.deepEqual(JSON.parse(capture.stdout[2] ?? ""), {
    ok: true,
    result: {
      command: "terminal.read",
      count: 1,
      headChunkCursor: "1",
      items: [
        {
          bytesBase64: chunk.bytesBase64,
          cursor: "1",
          generation: 1,
        },
      ],
      terminalId: live.id,
    },
  });

  assert.equal(
    await cli(
      ["terminal", "events", "list", "--terminal", live.id, "--json"],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.deepEqual(JSON.parse(capture.stdout[3] ?? ""), {
    ok: true,
    result: {
      command: "terminal.events",
      count: 1,
      headCursor: "1",
      items: [{ cursor: "1", type: "output" }],
      terminalId: live.id,
    },
  });
  assert.deepEqual(capture.stderr, []);
});

void test("prints legacy human TSV for live list, show, and events", async () => {
  const live = {
    capability: liveCapability,
    chunkHead: "0",
    cleanup: { semantic: "known_identity_members", state: "pending" },
    createdAt: recordedAt,
    eventHead: "1",
    generation: 1,
    id: "terminal_live_01",
    mutationHead: "1",
    projectId: "project_01",
    revision: "1",
    schemaVersion: "maia.terminal-session/v1alpha1",
    state: "running",
    updatedAt: recordedAt,
    viewport: { columns: 120, rows: 40 },
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  } as const;
  const rejectedEvent = {
    commandId: "command_terminal_01",
    eventType: "terminal.create.rejected",
    globalCursor: "7",
    payload: {
      code: "terminal_containment_unsupported",
      platform: "darwin",
      projectId: "project_01",
      workspaceId: "workspace_01",
      workspaceRevision: "1",
    },
    recordedAt,
    schemaVersion: 1,
    terminalCursor: "1",
    terminalId: terminal.id,
  } as const;
  const capture = createIo();
  const cli = makeTestCli(
    makeDependencies({
      listTerminalEvents: () =>
        Effect.succeed({
          ok: true,
          value: {
            headTerminalCursor: "1",
            items: [rejectedEvent],
            method: "terminal.events.list",
            terminalId: terminal.id,
          },
        }),
      listTerminals: () =>
        Effect.succeed({
          ok: true,
          value: {
            items: [live, terminal],
            method: "terminal.list",
          },
        }),
      showTerminal: () =>
        Effect.succeed({
          ok: true,
          value: { method: "terminal.show", terminal: live },
        }),
    }),
  );

  assert.equal(
    await cli(
      ["terminal", "list", "--workspace", live.workspaceId],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.equal(
    capture.stdout[0],
    [
      "terminal_live_01\trunning\tlocal_user_interactive_terminal\tworkspace_01",
      "terminal_01\tunavailable\tterminal_containment_unsupported\tworkspace_01",
      "",
    ].join("\n"),
  );
  assert.equal(
    await cli(["terminal", "show", live.id], "0.0.0", capture.io),
    0,
  );
  assert.equal(
    capture.stdout[1],
    "terminal_live_01\trunning\tlocal_user_interactive_terminal\tworkspace_01\n",
  );
  assert.equal(
    await cli(
      ["terminal", "events", "list", "--terminal", terminal.id],
      "0.0.0",
      capture.io,
    ),
    0,
  );
  assert.equal(capture.stdout[2], "1\tterminal.create.rejected\t7\n");
  assert.deepEqual(capture.stderr, []);
});
