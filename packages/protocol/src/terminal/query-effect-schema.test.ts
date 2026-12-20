import assert from "node:assert/strict";

import { describe, test } from "vitest";

import {
  terminalEventsListResultSchema,
  terminalListResultSchema,
  terminalReadResultSchema,
  terminalSchema,
  terminalScreenParametersSchema,
  terminalScreenResultSchema,
  terminalShowResultSchema,
} from "./contract.js";
import { recordedAt, terminal } from "./testing/unavailable-terminal.js";

describe("terminal contract", () => {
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
