import assert from "node:assert/strict";

import { describe, test } from "vitest";

import {
  MAX_TERMINAL_CHUNK_BYTES,
  terminalChunkSchema,
  terminalCreateParametersSchema,
  terminalCreateResultSchema,
  terminalEventSchema,
  terminalEventsListResultSchema,
  terminalListResultSchema,
  terminalReadResultSchema,
  terminalSchema,
  terminalScreenParametersSchema,
  terminalScreenResultSchema,
  terminalShowResultSchema,
  terminalWaitParametersSchema,
  terminalWaitResultSchema,
} from "./contract.js";
import { compileTerminalWaitRegex } from "./policy.js";

const recordedAt = "2026-08-11T18:00:00.000Z";
const terminal = {
  chunkHead: "0",
  createdAt: recordedAt,
  id: "terminal_01",
  projectId: "project_01",
  revision: "1",
  schemaVersion: 1,
  state: "unavailable",
  unavailability: {
    code: "terminal_containment_unsupported",
    platform: "darwin",
  },
  updatedAt: recordedAt,
  workspaceId: "workspace_01",
  workspaceRevision: "1",
} as const;
const receipt = {
  actorId: "actor_local_user",
  aggregateRevision: "1",
  commandId: "command_01",
  createdAt: recordedAt,
  eventCursor: "1",
  method: "terminal.create",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "terminal_01", type: "terminal" },
  updatedAt: recordedAt,
} as const;

describe("terminal contract", () => {
  test("bounds a durable unavailable terminal without accepting argv", () => {
    assert.deepEqual(terminalSchema.parse(terminal), terminal);
    assert.deepEqual(
      terminalCreateParametersSchema.parse({
        commandId: "command_01",
        expectedRevision: "0",
        workspaceId: "workspace_01",
      }),
      {
        commandId: "command_01",
        expectedRevision: "0",
        workspaceId: "workspace_01",
      },
    );
    assert.throws(() =>
      terminalCreateParametersSchema.parse({
        argv: ["/bin/sh"],
        commandId: "command_01",
        expectedRevision: "0",
        workspaceId: "workspace_01",
      }),
    );
  });

  test("returns a typed durable rejection with its receipt", () => {
    assert.deepEqual(
      terminalCreateResultSchema.parse({
        accepted: false,
        delivery: "new",
        method: "terminal.create",
        receipt,
        terminal,
      }),
      {
        accepted: false,
        delivery: "new",
        method: "terminal.create",
        receipt,
        terminal,
      },
    );
    assert.throws(() =>
      terminalCreateResultSchema.parse({
        accepted: true,
        delivery: "new",
        method: "terminal.create",
        receipt,
        terminal,
      }),
    );
  });

  test("rejects platform and unavailability pairs that cannot occur", () => {
    (
      [
        { code: "platform_unsupported", platform: "darwin" },
        { code: "terminal_containment_unsupported", platform: "win32" },
      ] as const
    ).forEach((unavailability) => {
      assert.equal(
        terminalSchema.safeParse({ ...terminal, unavailability }).success,
        false,
      );
      assert.equal(
        terminalEventSchema.safeParse({
          commandId: "command_01",
          eventType: "terminal.create.rejected",
          globalCursor: "1",
          payload: {
            ...unavailability,
            projectId: "project_01",
            workspaceId: "workspace_01",
            workspaceRevision: "1",
          },
          recordedAt,
          schemaVersion: 1,
          terminalCursor: "1",
          terminalId: "terminal_01",
        }).success,
        false,
      );
    });
  });

  test("accepts the optional pruned-history marker as a bounded cursor", () => {
    const page = {
      headTerminalCursor: "5",
      items: [],
      method: "terminal.events.list",
      terminalId: "terminal_01",
    };
    assert.equal(terminalEventsListResultSchema.safeParse(page).success, true);
    assert.equal(
      terminalEventsListResultSchema.parse({
        ...page,
        oldestRetainedCursor: "3",
      }).oldestRetainedCursor,
      "3",
    );
    assert.equal(
      terminalEventsListResultSchema.safeParse({
        ...page,
        oldestRetainedCursor: "-1",
      }).success,
      false,
    );
  });

  test("keeps event and chunk cursors separate and bounded", () => {
    assert.equal(
      terminalEventsListResultSchema.parse({
        headTerminalCursor: "1",
        items: [
          {
            commandId: "command_01",
            eventType: "terminal.create.rejected",
            globalCursor: "1",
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
            terminalId: "terminal_01",
          },
        ],
        method: "terminal.events.list",
        terminalId: "terminal_01",
      }).headTerminalCursor,
      "1",
    );
    assert.deepEqual(
      terminalReadResultSchema.parse({
        headChunkCursor: "0",
        items: [],
        method: "terminal.read",
        terminalId: "terminal_01",
      }).items,
      [],
    );
    assert.equal(
      terminalChunkSchema.safeParse({
        bytesBase64: Buffer.alloc(MAX_TERMINAL_CHUNK_BYTES).toString("base64"),
        cursor: "1",
        recordedAt,
        schemaVersion: 1,
        terminalId: "terminal_01",
      }).success,
      true,
    );
    assert.equal(
      terminalChunkSchema.safeParse({
        bytesBase64: Buffer.alloc(MAX_TERMINAL_CHUNK_BYTES + 1).toString(
          "base64",
        ),
        cursor: "1",
        recordedAt,
        schemaVersion: 1,
        terminalId: "terminal_01",
      }).success,
      false,
    );
    assert.equal(
      terminalChunkSchema.safeParse({
        bytesBase64: "",
        cursor: "1",
        recordedAt,
        schemaVersion: 1,
        terminalId: "terminal_01",
      }).success,
      false,
    );
  });

  test("reports output the Node no longer holds as an exact read gap", () => {
    const page = {
      headChunkCursor: "9",
      items: [],
      method: "terminal.read",
      terminalId: "terminal_01",
    } as const;
    const gap = {
      oldestAvailableCursor: "7",
      reason: "cursor_expired",
      recovery: "resync-required",
    } as const;

    assert.deepEqual(terminalReadResultSchema.parse({ ...page, gap }).gap, gap);
    assert.equal(terminalReadResultSchema.parse(page).gap, undefined);
    [
      { ...gap, reason: "backpressure" },
      { ...gap, recovery: "resume" },
      { ...gap, oldestAvailableCursor: "-1" },
      { oldestAvailableCursor: "7", reason: "cursor_expired" },
      { ...gap, requestedAfterCursor: "1" },
    ].forEach((invalid) => {
      assert.equal(
        terminalReadResultSchema.safeParse({ ...page, gap: invalid }).success,
        false,
      );
    });
  });

  test("validates terminal.wait parameters, safe regexes, and bounded results", () => {
    assert.deepEqual(
      terminalWaitParametersSchema.parse({
        terminalId: "terminal_01",
        until: "exit",
      }),
      { terminalId: "terminal_01", until: "exit" },
    );
    assert.equal(
      terminalWaitParametersSchema.safeParse({
        afterCursor: "4",
        pattern: "listening on :(\\d+)",
        patternMode: "regex",
        terminalId: "terminal_01",
        timeoutMs: 30_000,
        until: "pattern",
      }).success,
      true,
    );
    assert.equal(
      terminalWaitParametersSchema.safeParse({
        pattern: "(a+)+",
        terminalId: "terminal_01",
        until: "pattern",
      }).success,
      true,
    );
    assert.equal(
      terminalWaitParametersSchema.safeParse({
        quietMs: 100,
        terminalId: "terminal_01",
        timeoutMs: 30_000,
        until: "quiet",
      }).success,
      true,
    );
    [
      { terminalId: "terminal_01", until: "pattern" },
      { pattern: "", terminalId: "terminal_01", until: "pattern" },
      { pattern: "x".repeat(257), terminalId: "terminal_01", until: "pattern" },
      { pattern: "ok", terminalId: "terminal_01", until: "exit" },
      { quietMs: 500, terminalId: "terminal_01", until: "exit" },
      { quietMs: 99, terminalId: "terminal_01", until: "quiet" },
      { quietMs: 30_001, terminalId: "terminal_01", until: "quiet" },
      { terminalId: "terminal_01", timeoutMs: 0, until: "exit" },
      { terminalId: "terminal_01", timeoutMs: 30_001, until: "exit" },
      ...(
        [
          "(a)\\1",
          "(?<x>a)\\k<x>",
          "(?=a)",
          "(?!a)",
          "(?<=a)",
          "(?<!a)",
          "a{1,500}",
          "(a{60}){10}",
          "[unclosed",
        ] as const
      ).map((pattern) => ({
        pattern,
        patternMode: "regex",
        terminalId: "terminal_01",
        until: "pattern",
      })),
    ].forEach((invalid) => {
      assert.equal(
        terminalWaitParametersSchema.safeParse(invalid).success,
        false,
        JSON.stringify(invalid),
      );
    });
    assert.equal(
      terminalWaitResultSchema.safeParse({
        cursor: "2",
        excerpt: "ok\n",
        exitCode: 0,
        method: "terminal.wait",
        reason: "exit",
        terminalId: "terminal_01",
      }).success,
      true,
    );
    assert.equal(
      terminalWaitResultSchema.safeParse({
        cursor: "2",
        excerpt: "a".repeat(4097),
        method: "terminal.wait",
        reason: "quiet",
        terminalId: "terminal_01",
      }).success,
      false,
    );
    assert.equal(
      terminalWaitResultSchema.safeParse({
        cursor: "2",
        excerpt: "ok",
        exitCode: 0,
        method: "terminal.wait",
        reason: "timeout",
        terminalId: "terminal_01",
      }).success,
      false,
    );
  });

  test("executes adversarial regex patterns in linear time with zero backtracking", () => {
    const evilInput = `${"a".repeat(2000)}!`;
    (["(a+)+$", "(a|a)+$", "(a|ab)+$"] as const).forEach((pattern) => {
      const match = compileTerminalWaitRegex(pattern);
      assert.ok(match !== undefined, pattern);
      const started = performance.now();
      assert.equal(match(evilInput), false);
      const elapsedMs = performance.now() - started;
      assert.ok(elapsedMs < 50, `${pattern} took ${String(elapsedMs)}ms`);
      assert.equal(match("aaaa"), true);
    });
    const anchored = compileTerminalWaitRegex("^ready:\\s+[0-9]{2,4}$");
    assert.ok(anchored !== undefined);
    assert.equal(anchored("ready: 8080"), true);
    assert.equal(anchored("x ready: 8080"), false);

    // Nested nullable repetitions simplify to empty in O(1) without stalling.
    const startedEmpty = performance.now();
    const emptyNested = compileTerminalWaitRegex("(((()?){64}){64}){64}");
    assert.ok(emptyNested !== undefined);
    assert.ok(performance.now() - startedEmpty < 25);
    assert.equal(emptyNested(""), true);

    // Non-empty combinatorial repetitions hit the compile step/state budget fast.
    const startedBoom = performance.now();
    assert.equal(compileTerminalWaitRegex("((a?){64}){64}"), undefined);
    assert.ok(performance.now() - startedBoom < 25);

    // Any over-budget alternation branch rejects the entire pattern.
    assert.equal(compileTerminalWaitRegex("ok|(a{60}){10}"), undefined);
    assert.equal(compileTerminalWaitRegex("(a{60}){10}|ok"), undefined);

    // Shorthand class escapes cannot form character-class ranges.
    assert.equal(compileTerminalWaitRegex("[\\d-z]"), undefined);
    assert.equal(compileTerminalWaitRegex("[a-\\d]"), undefined);
    assert.equal(compileTerminalWaitRegex("[\\w-\\s]"), undefined);
    const trailingHyphen = compileTerminalWaitRegex("^[\\d-]+$");
    assert.ok(trailingHyphen !== undefined);
    assert.equal(trailingHyphen("42-7"), true);
    assert.equal(trailingHyphen("a"), false);
  });

  test("validates terminal.screen parameters and bounded screen results", () => {
    assert.deepEqual(
      terminalScreenParametersSchema.parse({ terminalId: "terminal_01" }),
      { terminalId: "terminal_01" },
    );
    const valid = {
      altScreen: false,
      cols: 80,
      cursor: { col: 79, row: 1, visible: true },
      cursorSeq: "4",
      method: "terminal.screen",
      rows: ["prompt$", ""],
      rowsCount: 2,
      terminalId: "terminal_01",
      title: "shell",
      truncated: false,
    } as const;
    assert.deepEqual(terminalScreenResultSchema.parse(valid), valid);
    assert.equal(
      terminalScreenResultSchema.safeParse({ ...valid, rowsCount: 3 }).success,
      false,
    );
    assert.equal(
      terminalScreenResultSchema.safeParse({
        ...valid,
        cursor: { col: 80, row: 1, visible: true },
      }).success,
      false,
    );
    assert.equal(
      terminalScreenResultSchema.safeParse({
        ...valid,
        title: "a".repeat(513),
      }).success,
      false,
    );
  });

  test("validates optional live block projections on terminal.events.list, terminal.list and terminal.show", () => {
    const liveRow = {
      capability: {
        assumption:
          "cooperative_unsandboxed_local_user_code_may_include_automation",
        hardContainment: false,
        limits: {
          cpuTime: "unavailable",
          memory: "unavailable",
          processCount: "unavailable",
          survivorCleanup: "unavailable",
          wallTime: "cooperative",
        },
        measurementSources: {
          host: "process_host",
          knownMembers: "darwin_descendant_snapshot",
        },
        releaseQualified: false,
        revocationPolicyRevision: "adr-009-local-user-interactive-terminal/v1",
        sourceCandidate: true,
        tier: "local_user_interactive_terminal",
      },
      chunkHead: "0",
      cleanup: { semantic: "known_identity_members", state: "pending" },
      createdAt: recordedAt,
      eventHead: "1",
      generation: 2,
      id: "terminal_live_01",
      mutationHead: "1",
      projectId: "project_01",
      revision: "2",
      schemaVersion: "maia.terminal-session/v1alpha1",
      state: "running",
      updatedAt: recordedAt,
      viewport: { columns: 80, rows: 24 },
      workspaceId: "workspace_01",
      workspaceRevision: "1",
    } as const;
    const closedBlock = {
      cwd: "/tmp/caf\u00E9",
      endCursor: "12",
      endedAt: recordedAt,
      exitCode: 0,
      id: "blk_2_10_4",
      startCursor: "10",
      startedAt: recordedAt,
      type: "block",
    } as const;
    const openBlock = {
      id: "blk_2_13_0",
      startCursor: "13",
      startedAt: recordedAt,
      type: "block",
    } as const;
    const unknownExitBlock = {
      endCursor: "14",
      endedAt: recordedAt,
      id: "blk_2_14_0",
      startCursor: "14",
      startedAt: recordedAt,
      type: "block",
    } as const;

    const eventsPage = {
      headTerminalCursor: "1",
      items: [],
      live: {
        events: [closedBlock, unknownExitBlock, openBlock],
        generation: 2,
        truncated: true,
      },
      method: "terminal.events.list",
      terminalId: liveRow.id,
    } as const;
    assert.deepEqual(
      terminalEventsListResultSchema.parse(eventsPage),
      eventsPage,
    );
    assert.equal(
      terminalEventsListResultSchema.safeParse({
        ...eventsPage,
        live: {
          events: Array.from({ length: 257 }, (_, index) => ({
            ...openBlock,
            id: `blk_2_${String(index)}_0`,
          })),
          generation: 2,
        },
      }).success,
      false,
    );
    [
      { ...closedBlock, exitCode: 256 },
      { ...closedBlock, exitCode: -1 },
      { ...openBlock, endedAt: recordedAt },
      { ...openBlock, endCursor: "13" },
      { ...openBlock, exitCode: 0 },
      { ...closedBlock, endCursor: "9" },
      { ...closedBlock, cwd: "relative/path" },
      { ...closedBlock, cwd: `/${"a".repeat(512)}` },
      { ...closedBlock, cwd: "/tmp/\u202Ebad" },
    ].forEach((bad) => {
      assert.equal(
        terminalEventsListResultSchema.safeParse({
          ...eventsPage,
          live: { events: [bad], generation: 2 },
        }).success,
        false,
      );
    });

    const summary = {
      block: closedBlock,
      generation: 2,
      terminalId: liveRow.id,
    } as const;
    assert.deepEqual(
      terminalShowResultSchema.parse({
        live: summary,
        method: "terminal.show",
        terminal: liveRow,
      }).live,
      summary,
    );
    assert.equal(
      terminalShowResultSchema.safeParse({
        live: { ...summary, generation: 1 },
        method: "terminal.show",
        terminal: liveRow,
      }).success,
      false,
    );
    assert.equal(
      terminalShowResultSchema.safeParse({
        live: { generation: 1, terminalId: terminal.id },
        method: "terminal.show",
        terminal,
      }).success,
      false,
    );
    assert.deepEqual(
      terminalListResultSchema.parse({
        items: [liveRow, terminal],
        live: [summary],
        method: "terminal.list",
      }).live,
      [summary],
    );
    assert.equal(
      terminalListResultSchema.safeParse({
        items: [liveRow],
        live: [summary, summary],
        method: "terminal.list",
      }).success,
      false,
    );
    assert.equal(
      terminalListResultSchema.safeParse({
        items: [liveRow],
        live: [{ ...summary, terminalId: "terminal_other" }],
        method: "terminal.list",
      }).success,
      false,
    );
    // Keep live block fields off the shared Terminal schema.
    assert.equal(
      terminalSchema.safeParse({ ...liveRow, live: summary }).success,
      false,
    );
  });
});
