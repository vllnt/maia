import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type {
  Connection,
  SessionStreamRecord,
  SessionTurnStatus,
  Turn,
} from "@maiaos/protocol";
import { Effect, FileSystem, type Scope, Semaphore } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { makeTestProcessResourceManager } from "../../../runtime/process/resource/index.js";
import {
  makeSessionStreamDatabaseOperations,
  makeSessionStreamHub,
  type SessionItemSink,
} from "../../../session/stream/index.js";
import { makeSessionTestDatabase } from "../../../testing/database/index.js";
import { workspaceWorkerCli } from "../../../testing/executor-node/index.js";
import { sessionStreamOrderingViolations } from "../../../testing/session-stream-ordering.js";
import type { ExecutorSessionActivationInput } from "../../conversation/index.js";
import { openCodexConversation } from "../session/index.js";
import { classifyCodexRecord } from "../session-channel/index.js";

import { CodexItemStream, CodexTurnUsage } from "./items.js";

const fileSystem = Effect.runSync(
  FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
);

const FIXTURES = fileURLToPath(
  new URL("../testing/app-server/", import.meta.url),
);
const SENTINELS = ["RAW-REASONING-SENTINEL", "ENCRYPTED-REASONING-SENTINEL"];

type Recording = {
  readonly header: { readonly scenario: string; readonly version: string };
  readonly lines: readonly string[];
};

const loadFixture = async (name: string): Promise<Recording> => {
  const text = await readFile(join(FIXTURES, `${name}.jsonl`), "utf8");
  const [header = "{}", ...lines] = text.trim().split("\n");
  return { header: JSON.parse(header) as Recording["header"], lines };
};

const takeTurn = (
  take: Effect.Effect<readonly SessionStreamRecord[], unknown>,
): Effect.Effect<SessionStreamRecord[], unknown> =>
  take.pipe(
    Effect.flatMap((records) =>
      records.some((record) => record.type === "turn.completed")
        ? Effect.succeed([...records])
        : takeTurn(take).pipe(Effect.map((rest) => [...records, ...rest])),
    ),
  );

/** Streams one turn through the real hub and returns what a viewer receives. */
const streamTurn = (
  drive: (
    items: SessionItemSink,
  ) => Effect.Effect<SessionTurnStatus, unknown, Scope.Scope>,
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = makeSessionStreamDatabaseOperations(
          makeSessionTestDatabase(),
          yield* Semaphore.make(1),
        );
        const hub = yield* makeSessionStreamHub({
          epoch: "instance_codex",
          store,
        });
        const viewer = yield* hub.attach("session_codex");
        const ingest = yield* hub.openIngest("session_codex");
        ingest.turnStarted("turn_fixture");
        const status = yield* drive(ingest.items);
        ingest.turnCompleted(status);
        return yield* takeTurn(viewer.take);
      }),
    ),
  );

/** Where Maia starts a turn, before Codex's own turn/started record. */
const BEGIN = { begin: true } as const;

/**
 * Feeds raw records as a Codex conversation does: Maia begins each turn's
 * usage count, then every record reaches the count and the item stream.
 */
const observeAll = (items: SessionItemSink, records: readonly unknown[]) => {
  const usage = new CodexTurnUsage();
  const stream = new CodexItemStream(items, usage);
  records.forEach((raw) => {
    if (raw === BEGIN) {
      usage.begin();
      return;
    }
    const record = classifyCodexRecord(raw);
    usage.observe(record);
    stream.observe(record);
  });
};

const replay = (recording: Recording, status: SessionTurnStatus) =>
  streamTurn((items) =>
    Effect.sync(() => {
      observeAll(items, [
        BEGIN,
        ...recording.lines.map((line): unknown => JSON.parse(line)),
      ]);
      return status;
    }),
  );

const types = (records: readonly SessionStreamRecord[]) =>
  records.map((record) =>
    "item" in record ? `${record.type}:${record.item.kind}` : record.type,
  );

const completedItems = (records: readonly SessionStreamRecord[]) =>
  records.flatMap((record) =>
    record.type === "item.completed" ? [record] : [],
  );

const deltaText = (records: readonly SessionStreamRecord[], itemId: string) =>
  records
    .flatMap((record) =>
      record.type === "item.delta" && record.itemId === itemId
        ? [record.delta]
        : [],
    )
    .join("");

describe("Codex app-server item adapter (recorded fixtures)", () => {
  it("records each fixture from a qualified app-server", async () => {
    const recordings = await Promise.all(
      ["command", "failure", "file-change", "interrupt", "message"].map(
        loadFixture,
      ),
    );
    expect(recordings.map((recording) => recording.header.version)).toEqual(
      Array.from({ length: 5 }, () => "0.160.0"),
    );
  });

  it("keeps a streamed answer's deltas and the visible reasoning summary only", async () => {
    const records = await replay(await loadFixture("message"), "completed");
    expect(sessionStreamOrderingViolations(records)).toEqual([]);
    expect(types(records)).toEqual([
      "turn.started",
      "item.started:message",
      "item.completed:message",
      "item.started:reasoning",
      "item.delta",
      "item.completed:reasoning",
      "item.started:message",
      "item.delta",
      "item.completed:message",
      "item.started:usage",
      "item.completed:usage",
      "turn.completed",
    ]);
    const [user, summary, answer, usage] = completedItems(records);
    expect(user?.item).toEqual({
      kind: "message",
      role: "user",
      text: "Say hello.",
    });
    expect(summary?.item).toEqual({
      kind: "reasoning",
      text: "**Reading** the README",
    });
    expect(answer?.item).toEqual({
      kind: "message",
      role: "assistant",
      text: "Hello from Codex.",
    });
    expect(deltaText(records, answer?.itemId ?? "")).toBe("Hello from Codex.");
    expect(usage?.item).toEqual({
      cachedInputTokens: 20,
      inputTokens: 120,
      kind: "usage",
      modelCallCount: 1,
      outputTokens: 18,
      reasoningOutputTokens: 6,
      totalTokens: 138,
    });
    expect(answer?.extension).toEqual({
      data: { itemType: "agentMessage" },
      namespace: "codex",
    });
    const encoded = JSON.stringify(records);
    expect(SENTINELS.filter((sentinel) => encoded.includes(sentinel))).toEqual(
      [],
    );
  });

  it("streams command output and keeps the command's full result", async () => {
    const records = await replay(await loadFixture("command"), "completed");
    expect(sessionStreamOrderingViolations(records)).toEqual([]);
    const command = completedItems(records).find(
      (record) => record.item.kind === "command",
    );
    expect(command).toMatchObject({
      item: {
        command:
          "/bin/zsh -lc 'for line in one two three; do echo $line; sleep 0.3; done'",
        exitCode: 0,
        kind: "command",
        output: "one\ntwo\nthree\n",
      },
      status: "completed",
    });
    expect(deltaText(records, command?.itemId ?? "")).toBe("two\nthree\n");
    expect(
      completedItems(records).find((record) => record.item.kind === "usage")
        ?.item,
    ).toMatchObject({ inputTokens: 240, modelCallCount: 2, totalTokens: 276 });
  });

  it("reports a patch as a file change and a model failure as an error item", async () => {
    const patch = await replay(await loadFixture("file-change"), "completed");
    expect(
      completedItems(patch).find((record) => record.item.kind === "file_change")
        ?.item,
    ).toEqual({
      changes: [
        { change: "add", diff: "first note\n", path: "/workspace/notes.txt" },
      ],
      kind: "file_change",
    });
    const failure = await replay(await loadFixture("failure"), "failed");
    expect(sessionStreamOrderingViolations(failure)).toEqual([]);
    expect(completedItems(failure).map((record) => record.item)).toEqual([
      { kind: "message", role: "user", text: "Say hello." },
      {
        kind: "error",
        message: "Codex ended the turn as failed.",
        retrying: false,
      },
    ]);
  });

  it("closes the answer an interrupt cuts off with its partial text", async () => {
    const records = await replay(await loadFixture("interrupt"), "interrupted");
    expect(sessionStreamOrderingViolations(records)).toEqual([]);
    expect(completedItems(records).at(-1)).toMatchObject({
      item: { kind: "message", role: "assistant", text: "This answer is " },
      status: "interrupted",
    });
    expect(records.at(-1)).toMatchObject({
      status: "interrupted",
      type: "turn.completed",
    });
  });
});

const usage = (total: number, last: number, window?: unknown) => ({
  method: "thread/tokenUsage/updated",
  params: {
    tokenUsage: {
      last: {
        cachedInputTokens: 0,
        inputTokens: last,
        outputTokens: 0,
        reasoningOutputTokens: 0,
        totalTokens: last,
      },
      ...(window === undefined ? {} : { modelContextWindow: window }),
      total: {
        cachedInputTokens: 0,
        inputTokens: total,
        outputTokens: 0,
        reasoningOutputTokens: 0,
        totalTokens: total,
      },
    },
  },
});

const usageItems = async (records: readonly unknown[]) =>
  completedItems(
    await streamTurn((items) =>
      Effect.sync(() => {
        observeAll(items, records);
        return "completed" as const;
      }),
    ),
  ).flatMap((record) => (record.item.kind === "usage" ? [record.item] : []));

const started = { method: "turn/started", params: {} };
const completed = { method: "turn/completed", params: {} };

describe("Codex token usage", () => {
  it("counts only the current turn after a turn that never completed", async () => {
    expect(
      await usageItems([
        BEGIN,
        started,
        usage(100, 100),
        BEGIN,
        started,
        usage(130, 30),
        completed,
      ]),
    ).toEqual([
      expect.objectContaining({ inputTokens: 30, modelCallCount: 1 }),
    ]);
  });

  it("keeps a turn's earlier calls when Codex reports the turn started again", async () => {
    expect(
      await usageItems([
        BEGIN,
        started,
        usage(100, 100),
        started,
        usage(130, 30),
        completed,
      ]),
    ).toEqual([
      expect.objectContaining({ inputTokens: 130, modelCallCount: 2 }),
    ]);
  });

  it("counts a model call per raised total and none for a repeated one", async () => {
    expect(
      await usageItems([
        BEGIN,
        started,
        usage(100, 100),
        completed,
        BEGIN,
        started,
        usage(100, 100),
        usage(130, 30),
        usage(130, 30),
        usage(150, 20),
        completed,
      ]),
    ).toEqual([
      expect.objectContaining({ inputTokens: 100, modelCallCount: 1 }),
      expect.objectContaining({ inputTokens: 50, modelCallCount: 2 }),
    ]);
  });

  it("reports no usage for a turn Codex reported none for", async () => {
    expect(await usageItems([BEGIN, started, completed])).toEqual([]);
  });
});

/** The turn's recorded usage after these notifications, as the Session stores it. */
const settlementOf = (records: readonly unknown[]) => {
  const counter = new CodexTurnUsage();
  counter.begin();
  records.forEach((raw) => {
    counter.observe(classifyCodexRecord(raw));
  });
  return counter.settlement();
};

describe("Codex turn context", () => {
  it("reports the last call's input against the model's window", () => {
    expect(
      settlementOf([usage(100, 100, 1000), usage(260, 160, 1000)]),
    ).toMatchObject({
      contextTokens: 160,
      contextWindow: 1000,
      inputTokens: 260,
    });
  });

  it("reports no context without a usable window", () => {
    [undefined, JSON.parse("null"), 0].forEach((window: unknown) => {
      const settled = settlementOf([usage(100, 100, window)]);
      expect(settled).toMatchObject({ inputTokens: 100 });
      expect(settled).not.toHaveProperty("contextTokens");
      expect(settled).not.toHaveProperty("contextWindow");
    });
  });

  it("keeps the context out of the item stream's usage", async () => {
    const [item] = await usageItems([
      BEGIN,
      started,
      usage(100, 100, 1000),
      completed,
    ]);
    expect(item).toMatchObject({ inputTokens: 100 });
    expect(item).not.toHaveProperty("contextTokens");
  });
});

// Replays a recording as `codex app-server`: the handshake, then the fixture's
// turn notifications after turn/start, and the rest after turn/interrupt.
const REPLAY_DRIVER = `
const { readFileSync } = await import("node:fs");
const [fixture] = process.argv.slice(2);
const lines = readFileSync(fixture, "utf8").trim().split("\\n").slice(1).map((line) => JSON.parse(line));
const responses = lines.filter((line) => line.id !== undefined && line.method === undefined);
const notifications = (from, to) => lines.slice(from, to).filter((line) => line.method !== undefined && line.id === undefined);
const turnStart = lines.findIndex((line) => line.method === "turn/started");
const interruptAt = lines.findIndex((line) => line.id === 4 && line.method === undefined);
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const parts = buffer.split("\\n");
  buffer = parts.pop() ?? "";
  for (const line of parts) {
    const message = JSON.parse(line);
    if (message.method === "initialize") send({ id: message.id, result: responses[0].result });
    else if (message.method === "account/read") send({ id: message.id, result: { account: { type: "apiKey" }, requiresOpenaiAuth: false } });
    else if (message.method === "config/read") send({ id: message.id, result: { config: {}, origins: {} } });
    else if (message.method === "thread/start") send({ id: message.id, result: responses[1].result });
    else if (message.method === "turn/start") {
      send({ id: message.id, result: responses[2].result });
      for (const notification of notifications(turnStart, interruptAt === -1 ? undefined : interruptAt)) send(notification);
    } else if (message.method === "turn/interrupt") {
      send({ id: message.id, result: {} });
      for (const notification of notifications(interruptAt)) send(notification);
    }
  }
});
`;

let directory = "";
let driverPath = "";

beforeAll(async () => {
  directory = await realpath(
    await mkdtemp(join(tmpdir(), "maia-codex-items-")),
  );
  driverPath = join(directory, "replay.mjs");
  await writeFile(driverPath, REPLAY_DRIVER, { encoding: "utf8", mode: 0o600 });
});

afterAll(async () => {
  await rm(directory, { force: true, recursive: true });
});

const connection: Connection = {
  configRoot: { kind: "maia-managed", path: "/never/used" },
  connectionId: "connection_01",
  createdAt: "2026-10-02T10:00:00.000Z",
  executor: "codex-cli",
  limitedUntil: JSON.parse("null") as null,
  maxConcurrentSessions: 2,
  name: "codex-work",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-10-02T10:00:00.000Z",
};

const noTurns: Turn[] = [];

const activation = (root: string): ExecutorSessionActivationInput => ({
  access: "read",
  activationAttemptId: "launching:attempt",
  commandId: "command_codex_items",
  executor: { connectionId: "connection_01", kind: "codex-cli" },
  nodePrivateRoot: join(root, "state"),
  onFailed: () => Effect.void,
  onStarted: () => Effect.void,
  request: { kind: "start" },
  runtimeDirectory: join(root, "run", "maia", "0".repeat(16)),
  sessionId: "session_codex",
  turns: {
    beforeDispatch: () => Effect.void,
    claimNext: () => Effect.sync(() => noTurns.shift()),
    onCompleted: () => Effect.void,
    onFailed: () => Effect.void,
    onInterrupted: () => Effect.void,
    onStarted: () => Effect.void,
  },
  workingDirectory: directory,
  workspaceId: "workspace_codex",
});

/** One turn through the real transport, channel and route into the stream. */
const throughAppServer = (name: string, interrupt: boolean) =>
  streamTurn((items) =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() =>
        mkdtemp(join(directory, `${name}-`)),
      );
      const conversation = yield* openCodexConversation({
        activation: activation(root),
        dependencies: {
          environment: Object.fromEntries([["PATH", "/usr/bin:/bin"]]),
          fileSystem,
          maiaVersion: "0.0.0",
          manager: makeTestProcessResourceManager().manager,
          readConnection: () =>
            Effect.succeed({
              ...connection,
              configRoot: { kind: "maia-managed", path: join(root, "account") },
            }),
          recordLimit: () => Effect.void,
          resolveExecutable: () =>
            Effect.succeed({
              executable: process.execPath,
              prefixArguments: [driverPath, join(FIXTURES, `${name}.jsonl`)],
            }),
          sessionCredential: () =>
            Effect.succeed({
              credentialFile: "/state/session-credentials/session/credential",
              origin: "http://127.0.0.1:41999",
            }),
          workerCli: workspaceWorkerCli(),
        },
        items,
      });
      const run = yield* conversation.prompt({
        message: "fixture",
        requestId: `codex.turn.${name}`,
        turnId: `turn_${name}`,
      });
      if (interrupt) yield* run.interrupt ?? Effect.void;
      const settled = yield* Effect.result(run.settled);
      if (interrupt) return "interrupted";
      return settled._tag === "Success" ? "completed" : "failed";
    }),
  );

/**
 * The record types with each run of deltas as one: the stream sends the
 * deltas that wait together as one record, so the records a run takes
 * depend on how the transport's reads split it.
 */
const shapes = (records: readonly SessionStreamRecord[]) =>
  types(records).filter(
    (type, index, all) =>
      type !== "item.delta" || all[index - 1] !== "item.delta",
  );

/** Each completed item's streamed text, in the order the items completed. */
const streamedTexts = (records: readonly SessionStreamRecord[]) =>
  completedItems(records).map(({ itemId }) => deltaText(records, itemId));

describe("Codex item adapter through the app-server transport", () => {
  it("delivers the same records as the direct replay", async () => {
    const [direct, transported] = await Promise.all([
      loadFixture("message").then((recording) =>
        replay(recording, "completed"),
      ),
      throughAppServer("message", false),
    ]);
    expect(sessionStreamOrderingViolations(transported)).toEqual([]);
    expect(shapes(transported)).toEqual(shapes(direct));
    expect(streamedTexts(transported)).toEqual(streamedTexts(direct));
    expect(completedItems(transported).map((record) => record.item)).toEqual(
      completedItems(direct).map((record) => record.item),
    );
  });

  it("closes the interrupted answer when Maia interrupts the turn", async () => {
    const records = await throughAppServer("interrupt", true);
    expect(sessionStreamOrderingViolations(records)).toEqual([]);
    expect(completedItems(records).at(-1)).toMatchObject({
      item: { kind: "message", text: "This answer is " },
      status: "interrupted",
    });
  });
});
