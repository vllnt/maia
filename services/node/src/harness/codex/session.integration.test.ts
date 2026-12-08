import { mkdir, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import type { Turn } from "@maiaos/protocol";
import { Effect, FileSystem } from "effect";
import { constVoid } from "effect/Function";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { failureDetailOf } from "../../runtime/errors/index.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import type { LaunchDirectory } from "../../runtime/start-directory/index.js";
import { FAKE_CODEX_APP_SERVER_SOURCE } from "../../testing/fake-codex-app-server.js";
import type {
  ConversationPromptRun,
  ConversationWake,
  ExecutorSessionActivationInput,
  TurnSignalReport,
} from "../conversation/index.js";
import { ownWorkerCli } from "../worker-mcp/index.js";

import { openCodexConversation } from "./session.js";
import {
  askedTurn,
  askingConversation,
  declinedRequest,
  hostAsking,
  pendingIn,
  replyTo,
} from "./testing/approval-fixture.js";
import {
  activation,
  directory,
  loggedRequest,
  received,
  receivedMethods,
  settledCode,
  setup,
  useSessionFixture,
} from "./testing/session-fixture.js";

const noQueuedTurns: Turn[] = [];
let root = "";
let driver = "";

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "maia-codex-start-")));
  driver = join(root, "driver.mjs");
  await writeFile(driver, FAKE_CODEX_APP_SERVER_SOURCE, { mode: 0o600 });
});

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

/** A `packages` folder under the root, its identity moved by `skew` to model a swap. */
const packagesDirectory = async (skew: number): Promise<LaunchDirectory> => {
  const path = join(root, "packages");
  await mkdir(path, { recursive: true });
  const info = await stat(path);
  return { dev: info.dev, ino: info.ino + skew, path: await realpath(path) };
};

/** Opens a Codex Session on the fake app-server and returns what the server received. */
const open = async (
  name: string,
  request: ExecutorSessionActivationInput["request"],
  skew: number,
) => {
  const log = join(root, `${name}.log`);
  const startDirectory = await packagesDirectory(skew);
  const run = Effect.scoped(
    openCodexConversation({
      activation: {
        access: "read",
        activationAttemptId: "launching:attempt",
        commandId: "command_codex_session",
        executor: { connectionId: "connection_01", kind: "codex-cli" },
        nodePrivateRoot: join(root, "state"),
        onFailed: () => Effect.void,
        onStarted: () => Effect.void,
        request,
        runtimeDirectory: join(root, "run", "maia", "0".repeat(16)),
        sessionId: "session_codex",
        startDirectory,
        turns: {
          beforeDispatch: () => Effect.void,
          claimNext: () => Effect.sync(() => noQueuedTurns.shift()),
          onCompleted: () => Effect.void,
          onFailed: () => Effect.void,
          onInterrupted: () => Effect.void,
          onStarted: () => Effect.void,
        },
        workingDirectory: root,
        workspaceId: "workspace_codex",
      },
      dependencies: {
        environment: Object.fromEntries([["PATH", "/usr/bin:/bin"]]),
        fileSystem: Effect.runSync(
          FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer)),
        ),
        maiaVersion: "0.0.0",
        manager: makeTestProcessResourceManager().manager,
        readConnection: () =>
          Effect.succeed({
            configRoot: { kind: "maia-managed", path: join(root, "account") },
            connectionId: "connection_01",
            createdAt: "2026-09-29T20:00:00.000Z",
            executor: "codex-cli",
            limitedUntil: JSON.parse("null") as null,
            maxConcurrentSessions: 2,
            name: "codex-work",
            revision: "1",
            schemaVersion: "maia.connection/v1",
            state: "enabled",
            updatedAt: "2026-09-29T20:00:00.000Z",
          }),
        recordLimit: () => Effect.void,
        resolveExecutable: () =>
          Effect.succeed({
            executable: process.execPath,
            prefixArguments: [driver, log, "happy"],
          }),
        sessionCredential: () =>
          Effect.succeed({
            credentialFile: "/state/session-credentials/session/credential",
            origin: "http://127.0.0.1:41999",
          }),
        workerCli: ownWorkerCli(process.execPath),
      },
    }),
  );
  const result = await Effect.runPromise(Effect.result(run));
  return { log, result, startDirectory };
};

const sent = async (log: string) => {
  const text = await readFile(log, "utf8");
  return text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { method?: string; params?: unknown });
};

describe("Codex start directory", () => {
  it("starts the thread there and keeps the sandbox on the root", async () => {
    const { log, result, startDirectory } = await open(
      "start",
      { kind: "start" },
      0,
    );
    expect(result._tag).toBe("Success");
    const messages = await sent(log);
    const start = messages.find((message) => message.method === "thread/start");
    expect(start?.params).toEqual({ cwd: startDirectory.path });
    const text = await readFile(`${log}.launch`, "utf8");
    const launch = JSON.parse(text) as { argv: string[] };
    expect(launch.argv.join(" ")).toContain('":workspace_roots"={"."="read"}');
  });

  it("resumes the thread there", async () => {
    const { log, startDirectory } = await open(
      "resume",
      {
        kind: "resume",
        runtimeSessionId: "thread_saved",
        runtimeThreadId: "thread_saved",
      },
      0,
    );
    const messages = await sent(log);
    expect(messages.at(-1)).toMatchObject({
      method: "thread/resume",
      params: { cwd: startDirectory.path, threadId: "thread_saved" },
    });
  });

  it("fails closed before it opens a thread when the folder changed", async () => {
    const { log, result } = await open("swap", { kind: "start" }, 1);
    expect(result).toMatchObject({ failure: { code: "path_invalid" } });
    const messages = await sent(log);
    expect(messages.map((message) => message.method)).not.toContain(
      "thread/start",
    );
  });
});

/**
 * The shared fake plus `turn/steer`: the fake answers a steer of the running turn,
 * and the turn then takes the input as a user message and ends with a steered
 * answer. A text that starts with "reject", or another turn ID, gets an error;
 * one that starts with "ignore" ends the turn with no answer.
 */
const STEER_DRIVER_SOURCE = `
import "./driver.mjs";
const send = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n");
  buffer = lines.pop() ?? "";
  for (const line of lines) {
    const message = JSON.parse(line);
    if (message.method !== "turn/steer") continue;
    const [{ text }] = message.params.input;
    if (text.startsWith("ignore")) {
      send({ method: "turn/completed", params: { threadId: "thread_01", turn: { id: "turn_native", status: "completed" } } });
      continue;
    }
    if (message.params.expectedTurnId !== "turn_native" || text.startsWith("reject")) {
      send({ id: message.id, error: { code: -32600, message: "no active turn to steer" } });
      continue;
    }
    const user = { content: [{ text, type: "text" }], id: "item_steer", type: "userMessage" };
    send({ id: message.id, result: { turnId: "turn_native" } });
    send({ method: "item/started", params: { item: user } });
    send({ method: "item/completed", params: { item: user } });
    send({ method: "item/completed", params: { item: { id: "item_2", text: "steered answer", type: "agentMessage" } } });
    send({ method: "turn/completed", params: { threadId: "thread_01", turn: { id: "turn_native", status: "completed" } } });
  }
});
`;

const STEER_DRIVER_FILE = "steer-driver.mjs";

useSessionFixture({ [STEER_DRIVER_FILE]: STEER_DRIVER_SOURCE });

/** Runs `use` on a Session's running turn, on the fake that also takes `turn/steer`, keeping the stream's messages. */
const withSteerableTurn = <TValue>(
  mode: string,
  use: (run: ConversationPromptRun) => Effect.Effect<TValue, unknown>,
) =>
  setup(mode, STEER_DRIVER_FILE).then(({ dependencies, harness }) => {
    const messages: string[] = [];
    return Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: activation(harness.root),
          dependencies,
          items: {
            itemCompleted: constVoid,
            itemDelta: constVoid,
            itemStarted: ({ item }) => {
              if (item.kind === "message")
                messages.push(`${item.role}: ${item.text}`);
            },
          },
        }).pipe(
          Effect.flatMap((conversation) =>
            conversation
              .prompt({
                message: "long work",
                requestId: "codex.turn.steer",
                turnId: "turn_steer",
              })
              .pipe(Effect.flatMap(use)),
          ),
        ),
      ),
    ).then((value) => ({ harness, messages, value }));
  });

const steerRun = (run: ConversationPromptRun, message: string) =>
  run.steer === undefined
    ? Effect.die(new Error("The Codex turn must be steerable."))
    : run.steer(message);

const turnMethods = async (log: string) => {
  const methods = await receivedMethods(log);
  return methods.filter((method) => method?.startsWith("turn/"));
};

describe("Codex native steer", () => {
  it("hands the message to the running turn: one turn/steer, no interrupt, one settlement", async () => {
    const { harness, messages, value } = await withSteerableTurn(
      "interrupt",
      (run) =>
        steerRun(run, "also add tests").pipe(Effect.andThen(run.settled)),
    );
    expect(value).toEqual({ responseText: "steered answer" });
    expect(await turnMethods(harness.log)).toEqual([
      "turn/start",
      "turn/steer",
    ]);
    const sent = await received(harness.log);
    expect(
      sent.find((message) => message.method === "turn/steer"),
    ).toMatchObject({
      method: "turn/steer",
      params: {
        expectedTurnId: "turn_native",
        input: [{ text: "also add tests", type: "text" }],
        threadId: "thread_01",
      },
    });
    expect(messages).toEqual(["user: also add tests"]);
  });

  it("fails the steer when Codex rejects it, and the turn keeps running", async () => {
    const { harness, value } = await withSteerableTurn("interrupt", (run) =>
      Effect.flip(steerRun(run, "reject this")).pipe(
        Effect.flatMap((error) =>
          (run.interrupt ?? Effect.void).pipe(
            Effect.andThen(settledCode(run)),
            Effect.map((turn) => ({ error, turn })),
          ),
        ),
      ),
    );
    expect(value.error.code).toBe("frame_invalid");
    expect(failureDetailOf(value.error).code).toBe("codex_turn_steer_rejected");
    expect(value.turn).toBe("transport_failed");
    expect(await turnMethods(harness.log)).toEqual([
      "turn/start",
      "turn/steer",
      "turn/interrupt",
    ]);
  });

  it("leaves the outcome unknown when the turn ends before Codex answers", async () => {
    const { value } = await withSteerableTurn("interrupt", (run) =>
      Effect.flip(steerRun(run, "ignore this")).pipe(
        Effect.flatMap((error) =>
          settledCode(run).pipe(Effect.map((turn) => ({ error, turn }))),
        ),
      ),
    );
    expect(value.error.code).toBe("outcome_unknown");
    expect(value.turn).toBe("settled");
  });

  it("refuses a steer once the turn ended and sends nothing", async () => {
    const { harness, value } = await withSteerableTurn("happy", (run) =>
      run.settled.pipe(Effect.andThen(Effect.flip(steerRun(run, "too late")))),
    );
    expect(value.code).toBe("storage_conflict");
    expect(await turnMethods(harness.log)).toEqual(["turn/start"]);
  });
});

/**
 * Runs one prompt on the shared fake and returns its settlement, the
 * requests the fake received and the signals the turn reported.
 */
const promptOnce = (message: string) => {
  const signals: TurnSignalReport[] = [];
  return setup("happy").then(({ dependencies, harness }) =>
    Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: activation(harness.root),
          dependencies,
          signals: (_turnId, report) => {
            signals.push(report);
          },
        }).pipe(
          Effect.flatMap((conversation) =>
            conversation.prompt({
              message,
              requestId: "codex.turn.command",
              turnId: "turn_command",
            }),
          ),
          Effect.flatMap((run) => run.settled),
        ),
      ),
    ).then(async (settled) => ({
      sent: await received(harness.log),
      settled,
      signals,
    })),
  );
};

const START_METHODS: ReadonlySet<string> = new Set([
  "review/start",
  "thread/compact/start",
  "turn/start",
]);

const starts = (sent: Awaited<ReturnType<typeof received>>) =>
  sent.filter(({ method }) => START_METHODS.has(method ?? ""));

describe("Codex native commands", () => {
  it("starts the declared /review command line with review/start, not as text", async () => {
    const plain = await promptOnce("/review");
    expect(plain.settled).toMatchObject({ responseText: "no findings" });
    expect(starts(plain.sent)).toEqual([
      {
        id: expect.any(Number),
        method: "review/start",
        params: {
          delivery: "inline",
          target: { type: "uncommittedChanges" },
          threadId: "thread_01",
        },
      },
    ]);
    const focused = await promptOnce("/review focus on the tests");
    expect(starts(focused.sent)).toMatchObject([
      {
        method: "review/start",
        params: {
          target: { instructions: "focus on the tests", type: "custom" },
        },
      },
    ]);
  });

  it("compacts the thread on the declared /compact with thread/compact/start, not as text", async () => {
    const compacted = await promptOnce("/compact");
    expect(compacted.settled).toMatchObject({ responseText: "" });
    expect(starts(compacted.sent)).toEqual([
      {
        id: expect.any(Number),
        method: "thread/compact/start",
        params: { threadId: "thread_01" },
      },
    ]);
    expect(compacted.signals.filter((report) => "compacted" in report)).toEqual(
      [{ clear: "compacting", compacted: { trigger: "manual" } }],
    );
  });

  it("refuses instructions after /compact, which Codex does not take, and starts nothing", async () => {
    const refused = await Effect.runPromise(
      Effect.flip(
        Effect.tryPromise({
          catch: (error) => error,
          try: () => promptOnce("/compact keep the tests"),
        }),
      ),
    );
    expect(String(refused)).toContain("Codex compacts the whole thread");
  });

  it("sends any other text, a slash word included, as a turn", async () => {
    const { sent } = await promptOnce("/tmp is full");
    expect(starts(sent)).toMatchObject([
      {
        method: "turn/start",
        params: { input: [{ text: "/tmp is full", type: "text" }] },
      },
    ]);
  });
});

describe("Codex worker approvals", () => {
  it("lets a coding worker ask questions alone, so Codex refuses escalations itself", async () => {
    const asking = await askingConversation("happy");
    await Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: asking.activation,
          dependencies: asking.dependencies,
        }),
      ),
    );
    const sent = await received(asking.harness.log);
    expect(
      sent.find((message) => message.method === "thread/start")?.params,
    ).toEqual({ cwd: directory });
    const launch = JSON.parse(
      await readFile(`${asking.harness.log}.launch`, "utf8"),
    ) as { argv: string[] };
    expect(launch.argv).toContain(
      "approval_policy={granular={mcp_elicitations=false,request_permissions=false,rules=false,sandbox_approval=false,skill_approval=false}}",
    );
    expect(launch.argv).not.toContain('approval_policy="never"');
    expect(
      launch.argv[launch.argv.indexOf("default_mode_request_user_input") - 1],
    ).toBe("--enable");
  });

  it("declines every request of a reading worker without asking anyone", async () => {
    const asking = await askingConversation("ask-question");
    const settled = await Effect.runPromise(
      Effect.scoped(
        openCodexConversation({
          activation: { ...asking.activation, access: "read" },
          dependencies: asking.dependencies,
        }).pipe(
          Effect.flatMap((conversation) =>
            conversation.prompt({
              message: "do it",
              requestId: "codex.turn.read",
              turnId: "turn_read",
            }),
          ),
          Effect.flatMap((run) => run.settled),
        ),
      ),
    );
    expect(settled.responseText).toBe("final answer");
    expect(await replyTo(asking)).toMatchObject({
      error: { code: -32_000 },
      id: "server_1",
    });
    const listed = await Effect.runPromise(
      asking.approvals.list({ limit: 10, pendingOnly: false }),
    );
    expect(listed.items).toEqual([]);
  });

  it("declines a command or patch request without asking anyone", async () => {
    const outcomes = await Promise.all(
      ["ask-command", "ask-patch"].map(declinedRequest),
    );
    const declined = {
      held: 0,
      reply: expect.objectContaining({
        error: expect.objectContaining({ code: -32_000 }),
        id: "server_1",
      }),
      text: "final answer",
    };
    expect(outcomes).toEqual([declined, declined]);
  });

  it("brings a coding worker's question outside Plan mode to a person and the answer back", async () => {
    const asking = await askingConversation("ask-question-default");
    const { approval } = await askedTurn(asking, (pending) =>
      asking.approvals.respond("actor_local_user", {
        answer: "Postgres",
        approvalId: pending.approvalId,
        commandId: "command_answer_default",
        decision: "answer",
        requestDigest: pending.requestDigest,
      }),
    );
    expect(approval).toMatchObject({
      kind: "question",
      summary: "Database\nWhich one?",
    });
    expect(await replyTo(asking)).toEqual({
      id: "server_1",
      result: { answers: { db: { answers: ["Postgres"] } } },
    });
  });

  it("answers a worker's question with a person's reply", async () => {
    const asking = await askingConversation("ask-question");
    const { approval } = await askedTurn(asking, (pending) =>
      asking.approvals.respond("actor_local_user", {
        answer: "SQLite",
        approvalId: pending.approvalId,
        commandId: "command_answer",
        decision: "answer",
        requestDigest: pending.requestDigest,
      }),
    );
    expect(approval).toMatchObject({
      kind: "question",
      options: [
        { label: "Postgres", optionId: "option_1" },
        { label: "SQLite", optionId: "option_2" },
      ],
      summary: "Database\nWhich one?",
    });
    expect(await replyTo(asking)).toEqual({
      id: "server_1",
      result: { answers: { db: { answers: ["SQLite"] } } },
    });
  });

  it.each([
    ["a coding worker", askingConversation],
    ["a host-authority Session", hostAsking],
  ])(
    "answers each question of one request, one in a person's own words, on %s",
    async (_, asking) => {
      const asked = await asking("ask-questions");
      const { approval, settled } = await askedTurn(asked, (pending) =>
        asked.approvals.respond("actor_local_user", {
          answer: "Which one?\nSQLite\n\nWhich port?\n8080",
          answers: [["SQLite"], ["8080"]],
          approvalId: pending.approvalId,
          commandId: "command_answers",
          decision: "answer",
          requestDigest: pending.requestDigest,
        }),
      );
      expect(approval.questions).toMatchObject([
        { header: "Database", question: "Which one?" },
        { header: "Port", question: "Which port?" },
      ]);
      expect(await replyTo(asked)).toEqual({
        id: "server_1",
        result: {
          answers: { db: { answers: ["SQLite"] }, port: { answers: ["8080"] } },
        },
      });
      expect(settled).toBe("Success");
    },
  );

  it("denies a pending request when its turn is interrupted", async () => {
    const asking = await askingConversation("ask-question");
    const { approval, settled } = await askedTurn(asking, () => Effect.void, {
      interrupt: true,
    });
    expect(settled).toBe("Failure");
    const shown = await Effect.runPromise(
      asking.approvals.show(approval.approvalId),
    );
    expect(shown.approval).toMatchObject({
      resolution: { actorId: "node" },
      status: "cancelled",
    });
  });

  it("denies a pending request when its Session stops", async () => {
    const stopped = await askingConversation("ask-question");
    const approvalId = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const conversation = yield* openCodexConversation({
            activation: stopped.activation,
            dependencies: stopped.dependencies,
          });
          yield* conversation.prompt({
            message: "do it",
            requestId: "codex.turn.stop",
            turnId: "turn_stop",
          });
          return (yield* pendingIn(stopped)).approvalId;
        }),
      ),
    );
    const shown = await Effect.runPromise(stopped.approvals.show(approvalId));
    expect(shown.approval).toMatchObject({
      resolution: { actorId: "node" },
      status: "cancelled",
    });
  });
});

describe("Codex host-authority approvals", () => {
  it("holds a command request for a person and gives Codex the decision", async () => {
    const asking = await hostAsking("ask-command");
    const { approval } = await askedTurn(asking, (pending) =>
      asking.approvals.respond("actor_local_user", {
        approvalId: pending.approvalId,
        commandId: "command_approve_host",
        decision: "approve",
        requestDigest: pending.requestDigest,
      }),
    );
    expect(approval).toMatchObject({
      executor: "codex-cli",
      forSessionOffered: false,
      kind: "command",
      reason: "Writes outside the worktree.",
      summary: "touch /tmp/outside\n(in /work)",
    });
    expect(await replyTo(asking)).toEqual({
      id: "server_1",
      result: { decision: "accept" },
    });
  });

  it("answers Codex with a decline when a person denies the command", async () => {
    const asking = await hostAsking("ask-command");
    await askedTurn(asking, (pending) =>
      asking.approvals.respond("actor_local_user", {
        approvalId: pending.approvalId,
        commandId: "command_deny_host",
        decision: "deny",
        requestDigest: pending.requestDigest,
      }),
    );
    expect(await replyTo(asking)).toEqual({
      id: "server_1",
      result: { decision: "decline" },
    });
  });

  it("steers a person's decline feedback into the turn after the decline", async () => {
    const asking = await hostAsking("ask-command");
    await askedTurn(asking, (pending) =>
      asking.approvals
        .respond("actor_local_user", {
          approvalId: pending.approvalId,
          commandId: "command_deny_feedback",
          decision: "deny",
          reason: "Write it under the worktree instead.",
          requestDigest: pending.requestDigest,
        })
        .pipe(Effect.andThen(loggedRequest(asking.harness.log, "turn/steer"))),
    );
    const sent = await received(asking.harness.log);
    const reply = sent.findIndex(
      (message) => (message as { id?: unknown }).id === "server_1",
    );
    const steer = sent.findIndex((message) => message.method === "turn/steer");
    expect(sent[reply]).toEqual({
      id: "server_1",
      result: { decision: "decline" },
    });
    expect(steer).toBeGreaterThan(reply);
    expect(sent[steer]?.params).toMatchObject({
      input: [
        {
          text: "I declined that request. My feedback: Write it under the worktree instead.",
          type: "text",
        },
      ],
    });
  });

  it("brings its question to a person, its launch turning the question tool on", async () => {
    const asking = await hostAsking("ask-question-default");
    const { approval } = await askedTurn(asking, (pending) =>
      asking.approvals.respond("actor_local_user", {
        answer: "SQLite",
        approvalId: pending.approvalId,
        commandId: "command_answer_host",
        decision: "answer",
        requestDigest: pending.requestDigest,
      }),
    );
    expect(approval).toMatchObject({ kind: "question" });
    expect(await replyTo(asking)).toEqual({
      id: "server_1",
      result: { answers: { db: { answers: ["SQLite"] } } },
    });
  });
});

/** Runs one turn of a fake mode whose command ends after the turn, and returns every wake the conversation reported. */
const backgroundWakes = (mode: string, interrupt: boolean) =>
  setup(mode).then(({ dependencies, harness }) =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const wakes: ConversationWake[] = [];
          const conversation = yield* openCodexConversation({
            activation: activation(harness.root),
            dependencies,
            wakes: (wake) => {
              wakes.push(wake);
            },
          });
          const prompted = yield* conversation.prompt({
            message: "start it in the background",
            requestId: "codex.turn.background",
            turnId: "turn_background",
          });
          if (interrupt) yield* prompted.interrupt ?? Effect.void;
          yield* Effect.result(prompted.settled);
          const observe =
            conversation.observe ??
            Effect.die(new Error("Codex must be observable."));
          yield* Effect.promise(() =>
            expect
              .poll(() =>
                Effect.runPromise(
                  observe.pipe(
                    Effect.map(({ activity }) => activity.lastEventKind),
                  ),
                ),
              )
              .toBe("item/completed:commandExecution"),
          );
          return wakes;
        }),
      ),
    ),
  );

describe("Codex background wake", () => {
  it("wakes the Session when a command ends after its turn, and not after a person's interrupt", async () => {
    const woken = await backgroundWakes("background", false);
    expect(woken).toEqual([
      {
        adopted: false,
        key: "codex:turn_native:exec_background",
        text: expect.stringContaining("Exit code: 0"),
      },
    ]);
    expect(woken[0]?.text).toContain("BACKGROUND-DONE");
    expect(woken[0]?.text.startsWith("[Maia background wake]")).toBe(true);
    expect(await backgroundWakes("background-interrupt", true)).toEqual([]);
  });
});

describe("Codex's own turn ID", () => {
  it("comes with the prompt run, from Codex's answer to turn/start", async () => {
    const { dependencies, harness } = await setup("happy");
    const nativeTurnId = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const conversation = yield* openCodexConversation({
            activation: activation(harness.root),
            dependencies,
          });
          const prompted = yield* conversation.prompt({
            message: "summarize",
            requestId: "codex.turn.1",
            turnId: "turn_1",
          });
          yield* prompted.settled;
          return prompted.nativeTurnId;
        }),
      ),
    );
    expect(nativeTurnId).toBe("turn_native");
  });
});

/** The coding profile's filesystem entries, launch by launch: discovery first, then the worker. */
const launchedFilesystems = async (log: string) => {
  const launches = await readFile(`${log}.launches`, "utf8");
  return launches
    .trim()
    .split("\n")
    .map((line) =>
      (JSON.parse(line) as { argv: string[] }).argv.find((argument) =>
        argument.startsWith("permissions.maia-write.filesystem="),
      ),
    );
};

/** The Node's runtime folder inside /tmp, as for an `XDG_RUNTIME_DIR` there. */
const RUNTIME_DENIAL = "/tmp/maia-run/maia/abc";
const RUNTIME_DENIED = `${JSON.stringify(RUNTIME_DENIAL)}="deny"`;

/** Opens a coding Session whose fake Codex reports the mode's releases. */
const openWithRuntimeInTemporary = async (
  mode: string,
  platform: NodeJS.Platform = "linux",
) => {
  const { dependencies, harness } = await setup(mode);
  const coding = { ...activation(harness.root), access: "write" as const };
  const underWorktree = join(coding.workingDirectory, ".maia", "auth.json");
  const opened = await Effect.runPromise(
    Effect.scoped(
      openCodexConversation({
        activation: coding,
        dependencies: {
          ...dependencies,
          platform,
          readDenials: [RUNTIME_DENIAL, underWorktree],
        },
      }),
    ).pipe(Effect.result),
  );
  return { harness, opened, underWorktree };
};

describe("Codex worker denials inside /tmp", () => {
  it("keeps the runtime folder's denial for a release Maia has not checked, as before, and opens the Session", async () => {
    const { harness, opened } = await openWithRuntimeInTemporary("happy");
    expect(opened._tag).toBe("Success");
    const [discovery, worker] = await launchedFilesystems(harness.log);
    expect(discovery).toContain(RUNTIME_DENIED);
    expect(worker).toContain(RUNTIME_DENIED);
  });

  it("leaves the denial to the /tmp mask for a checked release, after discovery ran under every denial", async () => {
    const { harness, opened, underWorktree } =
      await openWithRuntimeInTemporary("release:0.172.0");
    expect(opened._tag).toBe("Success");
    const [discovery, worker] = await launchedFilesystems(harness.log);
    expect(discovery).toContain(RUNTIME_DENIED);
    expect(worker).toContain('":slash_tmp"="deny"');
    expect(worker).not.toContain(RUNTIME_DENIAL);
    expect(worker).toContain(`${JSON.stringify(underWorktree)}="deny"`);
  });

  it.each([
    "release:0.172.0-rc.1",
    "release:0.172.0.1",
    "release:0.153.4:0.172.0",
  ])(
    "keeps the denial when discovery reads no checked release (%s)",
    async (mode) => {
      const { harness, opened } = await openWithRuntimeInTemporary(mode);
      expect(opened._tag).toBe("Success");
      const [, worker] = await launchedFilesystems(harness.log);
      expect(worker).toContain(RUNTIME_DENIED);
    },
  );

  it("stops the worker before its thread when Codex changes to an unchecked release after discovery", async () => {
    const { harness, opened } = await openWithRuntimeInTemporary(
      "release:0.172.0:0.153.4",
    );
    expect(opened).toMatchObject({
      _tag: "Failure",
      failure: {
        code: "configuration_invalid",
        message: expect.stringMatching(/changed.*0\.153\.4/u),
      },
    });
    const [, worker] = await launchedFilesystems(harness.log);
    expect(worker).not.toContain(RUNTIME_DENIAL);
    expect(await received(harness.log)).not.toContainEqual(
      expect.objectContaining({ method: "thread/start" }),
    );
  });

  it("keeps the denial on macOS, whose sandbox has no checked /tmp mask", async () => {
    const { harness, opened } = await openWithRuntimeInTemporary(
      "release:0.172.0",
      "darwin",
    );
    expect(opened._tag).toBe("Success");
    const [, worker] = await launchedFilesystems(harness.log);
    expect(worker).toContain(RUNTIME_DENIED);
  });
});
