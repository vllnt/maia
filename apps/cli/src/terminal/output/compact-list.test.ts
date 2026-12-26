import assert from "node:assert/strict";
import test from "node:test";

import type {
  TerminalEventsListResult,
  TerminalListResult,
  TerminalReadResult,
  TerminalShowResult,
} from "@maiaos/sdk";
import {
  terminalEventsListResultSchema,
  terminalListResultSchema,
  terminalReadResultSchema,
  terminalShowResultSchema,
} from "@maiaos/sdk";

import {
  projectTerminalEvent,
  projectTerminalEventsResult,
} from "./compact-events.js";
import {
  projectTerminalChunk,
  projectTerminalListItem,
  projectTerminalListResult,
  projectTerminalReadResult,
  projectTerminalShowResult,
} from "./compact-list.js";
import {
  formatTerminalEvents,
  formatTerminalList,
  formatTerminalRead,
  formatTerminalShow,
} from "./human.js";

const recordedAt = "2026-08-11T22:00:00.000Z";
const HARD_LIST_BYTES = 64 * 1024;
const DEFAULT_PAGE_BYTES = 2048;
const HUMAN_DEFAULT_BYTES = 256;
const DEFAULT_LIST_COMPACT_BYTES = 402;
const DEFAULT_LIST_PRIOR_BYTES = 1983;
const MAX_LIST_COMPACT_BYTES = 15_301;
const MAX_LIST_PRIOR_BYTES = 94_496;
const SHOW_COMPACT_BYTES = 249;
const SHOW_PRIOR_BYTES = 1040;
const READ_DEFAULT_COMPACT_BYTES = 241;
const READ_DEFAULT_PRIOR_BYTES = 1545;
const READ_MAX_COMPACT_BYTES = 595;
const READ_MAX_PRIOR_BYTES = 5733;
const EVENTS_DEFAULT_COMPACT_BYTES = 182;
const EVENTS_DEFAULT_PRIOR_BYTES = 1605;

const capability = {
  assumption: "cooperative_unsandboxed_local_user_code_may_include_automation",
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
} as const;

const liveTerminal = {
  capability,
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

const unavailableTerminal = {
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

const disconnectedTerminal = {
  ...liveTerminal,
  cleanup: {
    reason: "node_restarted",
    semantic: "known_identity_members",
    state: "unknown",
  },
  exit: { code: 1, observedAt: recordedAt },
  id: "terminal_live_disconnected",
  state: "disconnected",
} as const;

const outputChunk = {
  bytesBase64: Buffer.from("ready\r\n").toString("base64"),
  capability,
  cursor: "1",
  generation: 1,
  recordedAt,
  schemaVersion: "maia.terminal-observer-event/v1alpha1",
  terminalId: liveTerminal.id,
} as const;

const outputEvent = {
  bytesBase64: outputChunk.bytesBase64,
  capability,
  cursor: "1",
  recordedAt,
  schemaVersion: "maia.terminal-observer-event/v1alpha1",
  terminalGeneration: 1,
  terminalId: liveTerminal.id,
  type: "output",
} as const;

const cleanupEvent = {
  capability,
  cleanup: disconnectedTerminal.cleanup,
  cursor: "2",
  recordedAt,
  schemaVersion: "maia.terminal-observer-event/v1alpha1",
  terminalGeneration: 1,
  terminalId: liveTerminal.id,
  type: "cleanup",
} as const;

const exitEvent = {
  capability,
  cursor: "3",
  exit: { code: 0, observedAt: recordedAt, signal: "terminate" },
  recordedAt,
  schemaVersion: "maia.terminal-observer-event/v1alpha1",
  terminalGeneration: 1,
  terminalId: liveTerminal.id,
  type: "exit",
} as const;

const gapEvent = {
  capability,
  cursor: "4",
  headCursor: "8",
  oldestAvailableCursor: "5",
  reason: "backpressure",
  recordedAt,
  recovery: "resync-required",
  requestedAfterCursor: "3",
  schemaVersion: "maia.terminal-observer-event/v1alpha1",
  terminalGeneration: 1,
  terminalId: liveTerminal.id,
  type: "gap",
} as const;

const rejectedEvent = {
  commandId: "command_terminal_01",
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
  terminalId: unavailableTerminal.id,
} as const;

const controllerRevokedEvent = {
  capability,
  cursor: "6",
  leaseId: "lease_01",
  reason: "released",
  recordedAt,
  schemaVersion: "maia.terminal-observer-event/v1alpha1",
  terminalGeneration: 1,
  terminalId: liveTerminal.id,
  type: "controller-revoked",
} as const;

const lifecycleEvent = {
  capability,
  cursor: "5",
  previousCleanup: { semantic: "known_identity_members", state: "pending" },
  previousGeneration: 1,
  previousRevision: "1",
  previousState: "running",
  recordedAt,
  schemaVersion: "maia.terminal-observer-event/v1alpha1",
  terminal: disconnectedTerminal,
  terminalGeneration: 1,
  terminalId: disconnectedTerminal.id,
  transition: "state-changed",
  type: "lifecycle-transition",
} as const;

const protocolList = (
  items: TerminalListResult["items"],
  nextCursor?: string,
): TerminalListResult => ({
  items,
  method: "terminal.list",
  ...(nextCursor === undefined ? {} : { nextCursor }),
});

const typicalLiveTerminals = (count: number): TerminalListResult["items"] =>
  Array.from({ length: count }, (_, index) => ({
    ...liveTerminal,
    id: `terminal_live_${String(index + 1).padStart(2, "0")}`,
  }));

const wrapFat = (command: string, value: unknown): string =>
  `${JSON.stringify({
    ok: true,
    result: { command, result: value },
  })}\n`;

const wrapCompact = (value: unknown): string =>
  `${JSON.stringify({ ok: true, result: value })}\n`;

const utf8Bytes = (value: string): number => Buffer.byteLength(value, "utf8");

const assertAlphabetical = (value: unknown): void => {
  if (Array.isArray(value)) {
    value.forEach((item) => {
      assertAlphabetical(item);
    });
    return;
  }
  if (value === null || typeof value !== "object") return;
  const keys = Object.keys(value);
  assert.deepEqual(keys, [...keys].sort());
  keys.forEach((key) => {
    assertAlphabetical((value as Record<string, unknown>)[key]);
  });
};

void test("projects alphabetical compact list keys and omits protocol noise", () => {
  const withCursor = projectTerminalListResult(
    protocolList([liveTerminal], "2"),
    "workspace_01",
  );
  const withoutCursor = projectTerminalListResult(
    protocolList([liveTerminal]),
    "workspace_01",
  );
  assert.deepEqual(Object.keys(withCursor), [
    "command",
    "count",
    "items",
    "nextCursor",
    "workspaceId",
  ]);
  assert.deepEqual(Object.keys(withoutCursor), [
    "command",
    "count",
    "items",
    "workspaceId",
  ]);
  assert.deepEqual(Object.keys(withCursor.items[0] ?? {}), [
    "generation",
    "id",
    "projectId",
    "revision",
    "state",
    "workspaceId",
    "workspaceRevision",
  ]);
  assertAlphabetical(withCursor);
  assertAlphabetical(withoutCursor);
  assert.doesNotMatch(
    JSON.stringify(withCursor),
    /capability|schemaVersion|createdAt|updatedAt|recordedAt|"method"|assumption|hardContainment|sourceCandidate|viewport|chunkHead|eventHead|mutationHead/u,
  );
  assert.equal("cleanup" in (withCursor.items[0] ?? {}), false);
  assert.equal(withCursor.nextCursor, "2");
  assert.equal("nextCursor" in withoutCursor, false);
});

void test("keeps recovery fields and nontrivial cleanup, exit, and unavailability", () => {
  const compact = projectTerminalListResult(
    protocolList(
      [liveTerminal, disconnectedTerminal, unavailableTerminal],
      "3",
    ),
    "workspace_01",
  );
  assert.equal(compact.command, "terminal.list");
  assert.equal(compact.count, 3);
  assert.equal(compact.workspaceId, "workspace_01");
  assert.deepEqual(compact.items[0], {
    generation: 1,
    id: "terminal_live_01",
    projectId: "project_01",
    revision: "1",
    state: "running",
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  });
  assert.deepEqual(compact.items[1], {
    cleanup: { reason: "node_restarted", state: "unknown" },
    exit: { code: 1, observedAt: recordedAt },
    generation: 1,
    id: "terminal_live_disconnected",
    projectId: "project_01",
    revision: "1",
    state: "disconnected",
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  });
  assert.deepEqual(compact.items[2], {
    id: "terminal_01",
    projectId: "project_01",
    revision: "1",
    state: "unavailable",
    unavailability: {
      code: "terminal_containment_unsupported",
      platform: "darwin",
    },
    workspaceId: "workspace_01",
    workspaceRevision: "1",
  });
  assert.equal("capability" in (compact.items[2] ?? {}), false);
  assertAlphabetical(compact);
});

void test("show keeps viewport and omits capability, timestamps, and boring cleanup", () => {
  const live = projectTerminalShowResult({
    method: "terminal.show",
    terminal: liveTerminal,
  });
  const unavailable = projectTerminalShowResult({
    method: "terminal.show",
    terminal: unavailableTerminal,
  });
  assert.deepEqual(Object.keys(live.terminal), [
    "generation",
    "id",
    "projectId",
    "revision",
    "state",
    "viewport",
    "workspaceId",
    "workspaceRevision",
  ]);
  assert.deepEqual(
    "viewport" in live.terminal ? live.terminal.viewport : undefined,
    { columns: 120, rows: 40 },
  );
  assert.doesNotMatch(
    JSON.stringify(live),
    /capability|schemaVersion|createdAt|updatedAt|"method"|cleanup/u,
  );
  assert.equal(unavailable.terminal.state, "unavailable");
  assert.deepEqual(
    unavailable.terminal.state === "unavailable"
      ? unavailable.terminal.unavailability
      : undefined,
    {
      code: "terminal_containment_unsupported",
      platform: "darwin",
    },
  );
  assert.equal("capability" in unavailable.terminal, false);
  assertAlphabetical(live);
  assertAlphabetical(unavailable);
});

void test("show keeps the host's failure of a disconnected Terminal and prints it as a row", () => {
  const failure = {
    message:
      "The native process host could not join the helper unit's cgroup: the helper is not a member after the move.",
    step: "launch",
  } as const;
  const failed: TerminalShowResult = {
    method: "terminal.show",
    terminal: {
      ...disconnectedTerminal,
      cleanup: {
        ...disconnectedTerminal.cleanup,
        failure,
        reason: "host_failed",
      },
    },
  };
  assert.equal(terminalShowResultSchema.safeParse(failed).success, true);
  const compact = projectTerminalShowResult(failed);
  assert.deepEqual(
    "cleanup" in compact.terminal ? compact.terminal.cleanup : undefined,
    { failure, reason: "host_failed", state: "unknown" },
  );
  assert.equal(
    formatTerminalShow(projectTerminalShowResult(failed, "human")),
    "terminal_live_disconnected\tdisconnected\tlocal_user_interactive_terminal\tworkspace_01\n" +
      `failure\tlaunch\t${failure.message}\n`,
  );
  assertAlphabetical(compact);
});

void test("read keeps bytesBase64, cursors, and generation without per-chunk capability", () => {
  const two: TerminalReadResult = {
    headChunkCursor: "2",
    items: [outputChunk, { ...outputChunk, cursor: "2" }],
    method: "terminal.read",
    terminalId: liveTerminal.id,
  };
  const compact = projectTerminalReadResult(two);
  assert.deepEqual(Object.keys(compact), [
    "command",
    "count",
    "headChunkCursor",
    "items",
    "terminalId",
  ]);
  assert.deepEqual(compact.items[0], {
    bytesBase64: outputChunk.bytesBase64,
    cursor: "1",
    generation: 1,
  });
  assert.doesNotMatch(
    JSON.stringify(compact),
    /capability|schemaVersion|recordedAt|"method"/u,
  );
  assertAlphabetical(compact);
  const eight = projectTerminalReadResult({
    ...two,
    headChunkCursor: "8",
    items: Array.from({ length: 8 }, (_, index) => ({
      ...outputChunk,
      cursor: String(index + 1),
    })),
    nextChunkCursor: "8",
  });
  assert.equal(eight.items.length, 8);
  assert.equal(eight.nextChunkCursor, "8");
  assert.equal(
    eight.items.every((chunk) => chunk.bytesBase64 === outputChunk.bytesBase64),
    true,
  );
  assert.doesNotMatch(JSON.stringify(eight), /capability/u);
});

void test("read keeps a gap and leads its human rows with it", () => {
  const gap = {
    oldestAvailableCursor: "2",
    reason: "cursor_expired",
    recovery: "resync-required",
  } as const;
  const compact = projectTerminalReadResult({
    gap,
    headChunkCursor: "2",
    items: [{ ...outputChunk, cursor: "2" }],
    method: "terminal.read",
    terminalId: liveTerminal.id,
  });
  assert.deepEqual(compact.gap, gap);
  assertAlphabetical(compact);
  assert.equal(
    formatTerminalRead(compact),
    `gap\tcursor_expired\t2\n2\t${outputChunk.bytesBase64}\n`,
  );
});

void test("events keep type, cursor, and gap/cleanup/exit discriminators", () => {
  const protocol: TerminalEventsListResult = {
    headTerminalCursor: "4",
    items: [outputEvent, cleanupEvent, exitEvent, gapEvent],
    method: "terminal.events.list",
    nextTerminalCursor: "4",
    terminalId: liveTerminal.id,
  };
  const compact = projectTerminalEventsResult(protocol);
  assert.deepEqual(compact.items, [
    { cursor: "1", type: "output" },
    {
      cleanup: { reason: "node_restarted", state: "unknown" },
      cursor: "2",
      type: "cleanup",
    },
    {
      cursor: "3",
      exit: { code: 0, observedAt: recordedAt, signal: "terminate" },
      type: "exit",
    },
    {
      cursor: "4",
      headCursor: "8",
      oldestAvailableCursor: "5",
      reason: "backpressure",
      recovery: "resync-required",
      requestedAfterCursor: "3",
      type: "gap",
    },
  ]);
  assert.equal(compact.headCursor, "4");
  assert.equal(compact.nextCursor, "4");
  assert.doesNotMatch(
    JSON.stringify(compact),
    /capability|schemaVersion|recordedAt|"method"|bytesBase64/u,
  );
  assertAlphabetical(compact);
  const rejected = projectTerminalEvent(rejectedEvent);
  assert.deepEqual(rejected, {
    cursor: "1",
    type: "terminal.create.rejected",
    unavailability: {
      code: "terminal_containment_unsupported",
      platform: "darwin",
    },
  });
  assert.equal("globalCursor" in rejected, false);
});

void test("projects controller-revoked without capability constants", () => {
  const compact = projectTerminalEvent(controllerRevokedEvent);
  assert.deepEqual(compact, {
    cursor: "6",
    leaseId: "lease_01",
    reason: "released",
    type: "controller-revoked",
  });
  assert.deepEqual(Object.keys(compact), [
    "cursor",
    "leaseId",
    "reason",
    "type",
  ]);
  assert.doesNotMatch(
    JSON.stringify(compact),
    /capability|schemaVersion|recordedAt|local_user_interactive_terminal/u,
  );
  assertAlphabetical(compact);
});

void test("projects lifecycle-transition with compact nested terminal", () => {
  const compact = projectTerminalEvent(lifecycleEvent);
  assert.deepEqual(compact, {
    cursor: "5",
    previousCleanup: { state: "pending" },
    previousGeneration: 1,
    previousRevision: "1",
    previousState: "running",
    terminal: {
      cleanup: { reason: "node_restarted", state: "unknown" },
      exit: { code: 1, observedAt: recordedAt },
      generation: 1,
      id: "terminal_live_disconnected",
      projectId: "project_01",
      revision: "1",
      state: "disconnected",
      workspaceId: "workspace_01",
      workspaceRevision: "1",
    },
    transition: "state-changed",
    type: "lifecycle-transition",
  });
  assert.equal("capability" in compact, false);
  assert.equal(
    compact.type === "lifecycle-transition" && "capability" in compact.terminal,
    false,
  );
  assert.doesNotMatch(
    JSON.stringify(compact),
    /capability|schemaVersion|recordedAt|local_user_interactive_terminal|chunkHead|eventHead|mutationHead/u,
  );
  assertAlphabetical(compact);
});

void test("keeps gap recovery cursors and resync reason", () => {
  const compact = projectTerminalEvent(gapEvent);
  assert.deepEqual(compact, {
    cursor: "4",
    headCursor: "8",
    oldestAvailableCursor: "5",
    reason: "backpressure",
    recovery: "resync-required",
    requestedAfterCursor: "3",
    type: "gap",
  });
  const {
    requestedAfterCursor: _omitRequestedAfterCursor,
    ...gapWithoutRequested
  } = gapEvent;
  const withoutRequested = projectTerminalEvent(gapWithoutRequested);
  assert.equal("requestedAfterCursor" in withoutRequested, false);
  assert.equal(
    withoutRequested.type === "gap" ? withoutRequested.recovery : undefined,
    "resync-required",
  );
  assert.doesNotMatch(
    JSON.stringify(compact),
    /capability|schemaVersion|recordedAt|bytesBase64|local_user_interactive_terminal/u,
  );
  assertAlphabetical(compact);
  assertAlphabetical(withoutRequested);
});

void test("meets default, max, and reduction byte budgets", () => {
  const defaultProtocol = protocolList(typicalLiveTerminals(2));
  const defaultPage = projectTerminalListResult(
    defaultProtocol,
    "workspace_01",
  );
  const defaultBytes = utf8Bytes(wrapCompact(defaultPage));
  const defaultFatBytes = utf8Bytes(wrapFat("terminal.list", defaultProtocol));
  assert.equal(defaultFatBytes, DEFAULT_LIST_PRIOR_BYTES);
  assert.equal(defaultBytes, DEFAULT_LIST_COMPACT_BYTES);
  assert.equal(defaultBytes <= DEFAULT_PAGE_BYTES, true);
  assert.equal(defaultBytes <= Math.floor(defaultFatBytes * 0.25), true);

  const maxProtocol = protocolList(typicalLiveTerminals(100));
  const maxPage = projectTerminalListResult(maxProtocol, "workspace_01");
  const maxBytes = utf8Bytes(wrapCompact(maxPage));
  const maxFatBytes = utf8Bytes(wrapFat("terminal.list", maxProtocol));
  assert.equal(maxFatBytes, MAX_LIST_PRIOR_BYTES);
  assert.equal(maxBytes, MAX_LIST_COMPACT_BYTES);
  assert.equal(maxBytes > DEFAULT_PAGE_BYTES, true);
  assert.equal(maxBytes <= HARD_LIST_BYTES, true);
  assert.equal(maxBytes <= Math.floor(maxFatBytes * 0.25), true);

  const showProtocol: TerminalShowResult = {
    method: "terminal.show",
    terminal: liveTerminal,
  };
  const showBytes = utf8Bytes(
    wrapCompact(projectTerminalShowResult(showProtocol)),
  );
  const showFatBytes = utf8Bytes(wrapFat("terminal.show", showProtocol));
  assert.equal(showFatBytes, SHOW_PRIOR_BYTES);
  assert.equal(showBytes, SHOW_COMPACT_BYTES);
  assert.equal(showBytes <= Math.floor(showFatBytes * 0.25), true);

  const readProtocol: TerminalReadResult = {
    headChunkCursor: "2",
    items: [outputChunk, { ...outputChunk, cursor: "2" }],
    method: "terminal.read",
    terminalId: liveTerminal.id,
  };
  const readBytes = utf8Bytes(
    wrapCompact(projectTerminalReadResult(readProtocol)),
  );
  const readFatBytes = utf8Bytes(wrapFat("terminal.read", readProtocol));
  assert.equal(readFatBytes, READ_DEFAULT_PRIOR_BYTES);
  assert.equal(readBytes, READ_DEFAULT_COMPACT_BYTES);
  assert.equal(readBytes <= Math.floor(readFatBytes * 0.25), true);

  const readMaxProtocol: TerminalReadResult = {
    headChunkCursor: "8",
    items: Array.from({ length: 8 }, (_, index) => ({
      ...outputChunk,
      cursor: String(index + 1),
    })),
    method: "terminal.read",
    terminalId: liveTerminal.id,
  };
  const readMaxBytes = utf8Bytes(
    wrapCompact(projectTerminalReadResult(readMaxProtocol)),
  );
  const readMaxFatBytes = utf8Bytes(wrapFat("terminal.read", readMaxProtocol));
  assert.equal(readMaxFatBytes, READ_MAX_PRIOR_BYTES);
  assert.equal(readMaxBytes, READ_MAX_COMPACT_BYTES);
  assert.equal(readMaxBytes <= Math.floor(readMaxFatBytes * 0.25), true);

  const eventsProtocol: TerminalEventsListResult = {
    headTerminalCursor: "2",
    items: [outputEvent, { ...outputEvent, cursor: "2" }],
    method: "terminal.events.list",
    terminalId: liveTerminal.id,
  };
  const eventsBytes = utf8Bytes(
    wrapCompact(projectTerminalEventsResult(eventsProtocol)),
  );
  const eventsFatBytes = utf8Bytes(wrapFat("terminal.events", eventsProtocol));
  assert.equal(eventsFatBytes, EVENTS_DEFAULT_PRIOR_BYTES);
  assert.equal(eventsBytes, EVENTS_DEFAULT_COMPACT_BYTES);
  assert.equal(eventsBytes <= Math.floor(eventsFatBytes * 0.25), true);
});

void test("prints byte-identical legacy human TSV for live rows and events", () => {
  const empty = formatTerminalList(
    projectTerminalListResult(protocolList([]), "workspace_01", "human"),
  );
  assert.equal(empty, "No terminals.\n");
  const one = formatTerminalList(
    projectTerminalListResult(
      protocolList([liveTerminal], "2"),
      "workspace_01",
      "human",
    ),
  );
  assert.equal(
    one,
    "terminal_live_01\trunning\tlocal_user_interactive_terminal\tworkspace_01\n",
  );
  const mixed = formatTerminalList(
    projectTerminalListResult(
      protocolList([liveTerminal, unavailableTerminal]),
      "workspace_01",
      "human",
    ),
  );
  assert.equal(
    mixed,
    [
      "terminal_live_01\trunning\tlocal_user_interactive_terminal\tworkspace_01",
      "terminal_01\tunavailable\tterminal_containment_unsupported\tworkspace_01",
      "",
    ].join("\n"),
  );
  const two = formatTerminalList(
    projectTerminalListResult(
      protocolList(typicalLiveTerminals(2)),
      "workspace_01",
      "human",
    ),
  );
  assert.equal(utf8Bytes(two) <= HUMAN_DEFAULT_BYTES, true);
  assert.doesNotMatch(two, /\{|schemaVersion|createdAt|updatedAt/u);
  const hostile = formatTerminalList(
    projectTerminalListResult(
      protocolList([{ ...liveTerminal, id: "terminal_\u0007live" }]),
      "workspace_01",
      "human",
    ),
  );
  assert.equal(hostile.includes("\u0007"), false);
  assert.match(hostile, /terminal_�live/u);
  assert.equal(
    formatTerminalShow(
      projectTerminalShowResult(
        {
          method: "terminal.show",
          terminal: liveTerminal,
        },
        "human",
      ),
    ),
    "terminal_live_01\trunning\tlocal_user_interactive_terminal\tworkspace_01\n",
  );
  assert.equal(
    formatTerminalShow(
      projectTerminalShowResult(
        {
          method: "terminal.show",
          terminal: unavailableTerminal,
        },
        "human",
      ),
    ),
    "terminal_01\tunavailable\tterminal_containment_unsupported\tworkspace_01\n",
  );
  assert.equal(
    formatTerminalEvents(
      projectTerminalEventsResult(
        {
          headTerminalCursor: "1",
          items: [outputEvent],
          method: "terminal.events.list",
          terminalId: liveTerminal.id,
        },
        "human",
      ),
    ),
    "1\toutput\n",
  );
  assert.equal(
    formatTerminalEvents(
      projectTerminalEventsResult(
        {
          headTerminalCursor: "1",
          items: [rejectedEvent],
          method: "terminal.events.list",
          terminalId: unavailableTerminal.id,
        },
        "human",
      ),
    ),
    "1\tterminal.create.rejected\t1\n",
  );
  assert.equal(
    formatTerminalEvents(
      projectTerminalEventsResult(
        {
          headTerminalCursor: "6",
          items: [
            outputEvent,
            gapEvent,
            controllerRevokedEvent,
            lifecycleEvent,
          ],
          method: "terminal.events.list",
          terminalId: liveTerminal.id,
        },
        "human",
      ),
    ),
    [
      "1\toutput",
      "4\tgap",
      "6\tcontroller-revoked",
      "5\tlifecycle-transition",
      "",
    ].join("\n"),
  );
  assert.equal(
    formatTerminalRead(
      projectTerminalReadResult({
        headChunkCursor: "1",
        items: [outputChunk],
        method: "terminal.read",
        terminalId: liveTerminal.id,
      }),
    ),
    `1\t${outputChunk.bytesBase64}\n`,
  );
  assert.doesNotMatch(
    JSON.stringify(
      projectTerminalListResult(protocolList([liveTerminal]), "workspace_01"),
    ),
    /capability|local_user_interactive_terminal/u,
  );
  assert.equal("globalCursor" in projectTerminalEvent(rejectedEvent), false);
});

void test("is a CLI-only projector and leaves protocol schemas lossless", () => {
  const list = protocolList([liveTerminal], "2");
  const show: TerminalShowResult = {
    method: "terminal.show",
    terminal: liveTerminal,
  };
  const read: TerminalReadResult = {
    headChunkCursor: "1",
    items: [outputChunk],
    method: "terminal.read",
    terminalId: liveTerminal.id,
  };
  const events: TerminalEventsListResult = {
    headTerminalCursor: "1",
    items: [outputEvent],
    method: "terminal.events.list",
    terminalId: liveTerminal.id,
  };
  assert.equal(terminalListResultSchema.safeParse(list).success, true);
  assert.equal(terminalShowResultSchema.safeParse(show).success, true);
  assert.equal(terminalReadResultSchema.safeParse(read).success, true);
  assert.equal(terminalEventsListResultSchema.safeParse(events).success, true);
  assert.equal(
    terminalListResultSchema.safeParse(
      projectTerminalListResult(list, "workspace_01"),
    ).success,
    false,
  );
  assert.equal(
    terminalShowResultSchema.safeParse(projectTerminalShowResult(show)).success,
    false,
  );
  assert.equal(
    terminalReadResultSchema.safeParse(projectTerminalReadResult(read)).success,
    false,
  );
  assert.equal(
    terminalEventsListResultSchema.safeParse(
      projectTerminalEventsResult(events),
    ).success,
    false,
  );
  assert.deepEqual(
    projectTerminalListItem(liveTerminal),
    projectTerminalListResult(list, "workspace_01").items[0],
  );
  assert.deepEqual(projectTerminalChunk(outputChunk), {
    bytesBase64: outputChunk.bytesBase64,
    cursor: "1",
    generation: 1,
  });
  assert.equal("method" in projectTerminalShowResult(show), false);
});

void test("projects the pruned-history marker only when the page carries it", () => {
  const base = {
    headTerminalCursor: "4",
    items: [],
    method: "terminal.events.list",
    terminalId: liveTerminal.id,
  } as const;
  assert.equal(
    "oldestRetainedCursor" in projectTerminalEventsResult(base),
    false,
  );
  assert.equal(
    projectTerminalEventsResult({ ...base, oldestRetainedCursor: "3" })
      .oldestRetainedCursor,
    "3",
  );
});

void test("leads the human terminal events with where pruned history now starts", () => {
  const page = {
    headTerminalCursor: "5",
    items: [],
    method: "terminal.events.list",
    terminalId: liveTerminal.id,
  } as const;
  assert.equal(
    formatTerminalEvents(
      projectTerminalEventsResult(
        { ...page, oldestRetainedCursor: "3" },
        "human",
      ),
    ),
    "Earlier history was pruned.\n",
  );
  assert.equal(
    formatTerminalEvents(projectTerminalEventsResult(page, "human")),
    "",
  );
});

void test("projects optional live block summaries and events in JSON and sanitized TSV", () => {
  const closedBlock = {
    cwd: "/tmp/dir\twith\nspaces",
    endCursor: "4",
    endedAt: "2026-08-12T00:00:02.000Z",
    exitCode: 7,
    id: "blk_1_2_0",
    startCursor: "2",
    startedAt: "2026-08-12T00:00:01.000Z",
    type: "block",
  } as const;
  const runningBlock = {
    id: "blk_1_5_0",
    startCursor: "5",
    startedAt: "2026-08-12T00:00:03.000Z",
    type: "block",
  } as const;
  const listWithLive: TerminalListResult = {
    items: [liveTerminal],
    live: [{ block: runningBlock, generation: 1, terminalId: liveTerminal.id }],
    method: "terminal.list",
  };
  const showWithLive: TerminalShowResult = {
    live: { block: closedBlock, generation: 1, terminalId: liveTerminal.id },
    method: "terminal.show",
    terminal: liveTerminal,
  };
  const eventsWithLive: TerminalEventsListResult = {
    headTerminalCursor: "1",
    items: [],
    live: {
      events: [closedBlock, runningBlock],
      generation: 1,
      truncated: true,
    },
    method: "terminal.events.list",
    terminalId: liveTerminal.id,
  };

  assert.deepEqual(
    projectTerminalListResult(listWithLive, "workspace_01").live,
    listWithLive.live,
  );
  assert.deepEqual(
    projectTerminalShowResult(showWithLive).live,
    showWithLive.live,
  );
  assert.deepEqual(
    projectTerminalEventsResult(eventsWithLive).live,
    eventsWithLive.live,
  );
  assert.match(
    formatTerminalList(
      projectTerminalListResult(listWithLive, "workspace_01", "human"),
    ),
    /\tblock=running\n$/u,
  );
  assert.match(
    formatTerminalShow(projectTerminalShowResult(showWithLive, "human")),
    /\tblock=exit:7\n$/u,
  );
  const eventsText = formatTerminalEvents(
    projectTerminalEventsResult(eventsWithLive, "human"),
  );
  assert.equal(
    eventsText,
    "Live blocks truncated.\n" +
      "block\tblk_1_2_0\t2..4\texit=7\t/tmp/dir\uFFFDwith\uFFFDspaces\n" +
      "block\tblk_1_5_0\t5..\trunning\n",
  );
});
