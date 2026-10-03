import assert from "node:assert/strict";
import test from "node:test";

import type { OrchestrationRun, OrchestrationRunListResult } from "@maiaos/sdk";
import { orchestrationRunListResultSchema } from "@maiaos/sdk";

import {
  projectRunListItem,
  projectRunListResult,
} from "./compact-run-list.js";
import { formatRunList } from "./human.js";

const recordedAt = "2026-08-11T20:00:00.000Z";
const schemaVersion = "maia.orchestration/v1" as const;
const HARD_LIST_BYTES = 64 * 1024;
const EMPTY_PAGE_BYTES = 512;
const DEFAULT_PAGE_BYTES = 2048;
const HUMAN_DEFAULT_BYTES = 256;

const listedRun = {
  coordinator: { actorId: "actor_local_user" as const, epoch: 1 as const },
  createdAt: recordedAt,
  dispatchTaskId: "task_dispatch",
  id: "run_01",
  revision: "1",
  rootTaskId: "task_root",
  schemaVersion,
  state: "active" as const,
  terminalId: "terminal_01",
  updatedAt: recordedAt,
  workspaceId: "workspace_01",
} as const satisfies OrchestrationRun;

const protocolPage = (
  items: readonly OrchestrationRun[],
  nextCursor?: string,
): OrchestrationRunListResult => ({
  items,
  method: "run.list",
  ...(nextCursor === undefined ? {} : { nextCursor }),
});

const typicalRuns = (count: number): OrchestrationRun[] =>
  Array.from({ length: count }, (_, index) => ({
    ...listedRun,
    id: `run_${String(index + 1).padStart(2, "0")}`,
  }));

const wrapFat = (value: OrchestrationRunListResult): string =>
  `${JSON.stringify({
    ok: true,
    result: { command: "run.list", result: value },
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

void test("projects alphabetical compact keys and omits protocol noise", () => {
  const withCursor = projectRunListResult(
    protocolPage([listedRun], "2"),
    "workspace_01",
  );
  const withoutCursor = projectRunListResult(
    protocolPage([listedRun]),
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
    "dispatchTaskId",
    "id",
    "revision",
    "rootTaskId",
    "state",
    "terminalId",
  ]);
  assertAlphabetical(withCursor);
  assertAlphabetical(withoutCursor);
  assert.doesNotMatch(
    JSON.stringify(withCursor),
    /schemaVersion|createdAt|updatedAt|coordinator|"method"|actor_local_user|"result":\{"items"/u,
  );
  assert.doesNotMatch(JSON.stringify(withCursor), /"objective"|"tasks"/u);
  assert.equal("workspaceId" in (withCursor.items[0] ?? {}), false);
  assert.equal(withCursor.nextCursor, "2");
  assert.equal("nextCursor" in withoutCursor, false);
});

void test("keeps recovery fields needed to compose later commands", () => {
  const compact = projectRunListResult(
    protocolPage([listedRun], "2"),
    "workspace_01",
  );
  assert.equal(compact.command, "run.list");
  assert.equal(compact.count, 1);
  assert.equal(compact.workspaceId, "workspace_01");
  assert.equal(compact.nextCursor, "2");
  assert.deepEqual(compact.items[0], {
    dispatchTaskId: "task_dispatch",
    id: "run_01",
    revision: "1",
    rootTaskId: "task_root",
    state: "active",
    terminalId: "terminal_01",
  });
});

void test("lifts workspaceId from items or the request without inventing a second workspace", () => {
  const empty = projectRunListResult(protocolPage([]), "workspace_01");
  assert.deepEqual(empty, {
    command: "run.list",
    count: 0,
    items: [],
    workspaceId: "workspace_01",
  });
  const lifted = projectRunListResult(
    protocolPage([listedRun]),
    "workspace_01",
  );
  assert.equal(lifted.workspaceId, listedRun.workspaceId);
  const mixed = projectRunListResult(
    protocolPage([
      listedRun,
      { ...listedRun, id: "run_02", workspaceId: "workspace_02" },
    ]),
    "workspace_01",
  );
  assert.equal(mixed.workspaceId, "workspace_01");
  assert.equal(mixed.items.length, 2);
});

void test("meets empty, default, same-Maia, and hard page-byte budgets", () => {
  const emptyProtocol = protocolPage([]);
  const empty = projectRunListResult(emptyProtocol, "workspace_01");
  const emptyBytes = utf8Bytes(wrapCompact(empty));
  assert.equal(emptyBytes <= EMPTY_PAGE_BYTES, true);
  assert.equal(emptyBytes, 94);

  const defaultProtocol = protocolPage(typicalRuns(2), "2");
  const defaultPage = projectRunListResult(defaultProtocol, "workspace_01");
  const defaultBytes = utf8Bytes(wrapCompact(defaultPage));
  const defaultFatBytes = utf8Bytes(wrapFat(defaultProtocol));
  assert.equal(defaultBytes <= DEFAULT_PAGE_BYTES, true);
  assert.equal(defaultBytes <= Math.floor(defaultFatBytes * 0.75), true);

  const oneProtocol = protocolPage([listedRun], "2");
  const one = projectRunListResult(oneProtocol, "workspace_01");
  const oneBytes = utf8Bytes(wrapCompact(one));
  const oneFatBytes = utf8Bytes(wrapFat(oneProtocol));
  assert.equal(oneBytes <= Math.floor(oneFatBytes * 0.75), true);
  assert.equal(oneBytes, 243);

  const maxProtocol = protocolPage(typicalRuns(100));
  const maxPage = projectRunListResult(maxProtocol, "workspace_01");
  const maxBytes = utf8Bytes(wrapCompact(maxPage));
  const maxFatBytes = utf8Bytes(wrapFat(maxProtocol));
  assert.equal(maxBytes > DEFAULT_PAGE_BYTES, true);
  assert.equal(maxBytes <= HARD_LIST_BYTES, true);
  assert.equal(maxBytes <= Math.floor(maxFatBytes * 0.75), true);
});

void test("prints human TSV without JSON or protocol timestamps", () => {
  const empty = formatRunList(
    projectRunListResult(protocolPage([]), "workspace_01"),
  );
  assert.equal(empty, "No runs.\n");
  const one = formatRunList(
    projectRunListResult(protocolPage([listedRun], "2"), "workspace_01"),
  );
  assert.equal(
    one,
    [
      "RUN     STATE   REVISION  TERMINAL     ROOT TASK  DISPATCH TASK",
      "run_01  active  1         terminal_01  task_root  task_dispatch",
      "next: --after 2",
      "",
    ].join("\n"),
  );
  const two = formatRunList(
    projectRunListResult(protocolPage(typicalRuns(2)), "workspace_01"),
  );
  assert.equal(utf8Bytes(two) <= HUMAN_DEFAULT_BYTES, true);
  assert.doesNotMatch(two, /\{|schemaVersion|createdAt|updatedAt|coordinator/u);
  assert.equal(two.includes("{"), false);
});

void test("is a CLI-only projector and leaves the protocol list schema lossless", () => {
  const protocol = protocolPage([listedRun], "2");
  assert.equal(
    orchestrationRunListResultSchema.safeParse(protocol).success,
    true,
  );
  const compact = projectRunListResult(protocol, "workspace_01");
  assert.equal(
    orchestrationRunListResultSchema.safeParse(compact).success,
    false,
  );
  assert.deepEqual(projectRunListItem(listedRun), compact.items[0]);
  assert.equal("method" in compact, false);
});
