import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { unavailableTerminalClient } from "../client/index.ts";
import type { TerminalOutputBatch } from "../output/index.ts";

import type { TerminalSessionRecoveryReason } from "./recovery.ts";
import { resetTerminalSessionResources } from "./resources.ts";
import { controlledResources } from "./testing/session.ts";
import {
  initialPollCursor,
  type PollCursor,
  type PollPage,
  projectPollPage,
} from "./use-connection.ts";

const gap = {
  oldestAvailableCursor: "7",
  reason: "cursor_expired",
  recovery: "resync-required",
};

const pageOf = (
  withGap: boolean,
  exited: boolean,
  cursors: {
    readonly nextTerminalCursor?: string;
    readonly oldestRetainedCursor?: string;
  },
): PollPage => {
  const { nextTerminalCursor, oldestRetainedCursor } = cursors;
  return {
    events: {
      headTerminalCursor: "3",
      ...(nextTerminalCursor === undefined ? {} : { nextTerminalCursor }),
      ...(oldestRetainedCursor === undefined ? {} : { oldestRetainedCursor }),
      items: exited ? [{ type: "exit" }] : [],
      method: "terminal.events.list",
      terminalId: "terminal_01",
    },
    read: {
      ...(withGap ? { gap } : {}),
      headChunkCursor: "9",
      items: [{ bytesBase64: "aGk=", cursor: "9" }],
      method: "terminal.read",
      terminalId: "terminal_01",
    },
  } as never;
};

const project = (
  withGap: boolean,
  chunk: string,
  options: {
    readonly event?: string;
    readonly exited?: boolean;
    readonly nextTerminalCursor?: string;
    readonly oldestRetainedCursor?: string;
    readonly resources?: ReturnType<typeof controlledResources>;
  } = {},
) => {
  const {
    event = "0",
    exited = false,
    nextTerminalCursor,
    oldestRetainedCursor,
    resources = controlledResources(),
  } = options;
  const outputs: TerminalOutputBatch[] = [];
  const recoveries: TerminalSessionRecoveryReason[] = [];
  const cursor: PollCursor = { chunk, event, exited: false };
  const calls: string[] = [];
  const record = (name: string) => () => {
    calls.push(name);
  };
  const input = {
    clearOutput: record("clearOutput"),
    connectionKey: 1,
    enabled: true,
    onRecoveryRequired: (reason: TerminalSessionRecoveryReason) => {
      recoveries.push(reason);
    },
    release: record("release"),
    resources: { current: resources },
    run: record("run"),
    send: record("send"),
    service: unavailableTerminalClient,
    setDetail: record("setDetail"),
    setOutput: (output: TerminalOutputBatch) => {
      outputs.push(output);
      output.accept();
    },
    terminalId: "terminal_01",
  };
  const result = Effect.runPromise(
    projectPollPage(
      {
        cursor,
        generation: resources.generation,
        input,
        service: unavailableTerminalClient,
        signal: new AbortController().signal,
      },
      pageOf(withGap, exited, { nextTerminalCursor, oldestRetainedCursor }),
    ),
  );
  return { outputs, recoveries, resources, result };
};

const text = (bytes: readonly Uint8Array[]): string =>
  bytes.map((chunk) => new TextDecoder().decode(chunk)).join("");

void test("a read gap after output was rendered stops delivery, asks for a resync and revokes control", async () => {
  const run = project(true, "5");
  const result = await run.result;
  assert.equal(typeof result, "symbol");
  assert.deepEqual(run.outputs, []);
  assert.deepEqual(run.recoveries, ["output-resync-required"]);
  assert.equal(run.resources.controller, undefined);
});

void test("a read gap on a fresh view shows a notice, delivers the kept output and advances", async () => {
  const run = project(true, "0");
  const result = await run.result;
  assert.deepEqual(run.recoveries, []);
  assert.equal(run.outputs.length, 1);
  const delivered = text(run.outputs[0]?.bytes ?? []);
  assert.match(delivered, /Earlier output was dropped/);
  assert.ok(delivered.endsWith("hi"));
  assert.equal(typeof result, "object");
  assert.equal((result as PollCursor).chunk, "9");
});

void test("a page without a gap is delivered as is", async () => {
  const run = project(false, "5");
  const result = await run.result;
  assert.deepEqual(run.recoveries, []);
  assert.equal(text(run.outputs[0]?.bytes ?? []), "hi");
  assert.equal((result as PollCursor).chunk, "9");
});

void test("a reconnect resumes after the last rendered chunk, so a gap there fences the pane", async () => {
  const resources = controlledResources();
  await project(false, "0", { resources }).result;
  resetTerminalSessionResources(resources);
  assert.equal(resources.outputCursor?.chunk, "9");
  const resumed = initialPollCursor(
    { resources: { current: resources }, terminalId: "terminal_01" } as never,
    false,
  );
  assert.equal(resumed.chunk, "9");
  const run = project(true, resumed.chunk, { resources });
  assert.equal(typeof (await run.result), "symbol");
  assert.deepEqual(run.outputs, []);
  assert.deepEqual(run.recoveries, ["output-resync-required"]);
  assert.equal(resources.controller, undefined);
  assert.equal(resources.outputCursor, undefined);
});

void test("a drained exited terminal still records its cursor, so a retry does not repeat the last page", async () => {
  const resources = controlledResources();
  const run = project(false, "5", { exited: true, resources });
  assert.equal(typeof (await run.result), "symbol");
  assert.equal(text(run.outputs[0]?.bytes ?? []), "hi");
  assert.equal(resources.outputCursor?.chunk, "9");
});

void test("a pruned-history marker on a fresh view shows a notice and advances to the page's next cursor", async () => {
  const resources = controlledResources();
  const first = project(false, "0", {
    nextTerminalCursor: "2",
    oldestRetainedCursor: "2",
    resources,
  });
  const advanced = (await first.result) as PollCursor;
  assert.deepEqual(first.recoveries, []);
  assert.match(
    text(first.outputs[0]?.bytes ?? []),
    /Earlier output was dropped/,
  );
  // The cursor moves to the page's next position, not its head (3).
  assert.equal(advanced.event, "2");
  // The following poll reads after that cursor and meets no marker.
  const following = project(false, advanced.chunk, {
    event: advanced.event,
    resources,
  });
  assert.equal(typeof (await following.result), "object");
  assert.deepEqual(following.recoveries, []);
});

void test("a pruned-history marker mid-stream stops delivery and asks for a resync", async () => {
  const run = project(false, "5", { event: "2", oldestRetainedCursor: "6" });
  assert.equal(typeof (await run.result), "symbol");
  assert.deepEqual(run.outputs, []);
  assert.deepEqual(run.recoveries, ["event-resync-required"]);
  assert.equal(run.resources.controller, undefined);
});
