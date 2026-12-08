import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { TurnSendParameters, TurnSendResult } from "@maiaos/protocol";
import { Effect, Option } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { CODEX_COMMANDS } from "../../harness/codex/index.js";
import type { ExecutorRuntimeService } from "../../harness/conversation/index.js";
import { makeExecutorRegistry } from "../../harness/registry/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../testing/executor-registry.js";
import { makePreviewProofs } from "../preview-proof/index.js";
import { sendTurnRequest } from "../turn/application/index.js";

import {
  executeSessionCommandRequest,
  type GoalMirrorServices,
  mirrorGoalCommands,
  type SessionCommandServices,
} from "./requests.js";

const AT = "2026-11-25T10:00:00.000Z";
const SESSION_ID = "session_command";

const unexpected = () =>
  Effect.fail(
    makeNodeRuntimeError("internal_error", "An unexpected path was taken."),
  );

const runtime: ExecutorRuntimeService = {
  activateSession: () => Effect.void,
  interruptRunningTurn: unexpected,
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};

const executors = Effect.runSync(
  makeExecutorRegistry([
    {
      ...testRegistration("test-commands", runtime),
      commands: {
        commands: [
          { class: "read-only", name: "status" },
          { class: "mutating", name: "compact" },
          {
            class: "refused",
            name: "login",
            operation: "connection.login.start",
            reason: "login",
          },
          { class: "refused", name: "cd", reason: "working-directory" },
        ],
        from: "1.2.0",
        transport: "test",
      },
    },
    testRegistration("test-plain", runtime),
    { ...testRegistration("codex-cli", runtime), commands: CODEX_COMMANDS },
    {
      ...testRegistration("claude-code", runtime),
      commands: {
        commands: [{ class: "mutating", name: "compact" }],
        from: "2.0.0",
        transport: "test",
      },
    },
  ]),
);

const turnResult = (parameters: TurnSendParameters): TurnSendResult => ({
  delivery: "new",
  method: "turn.send",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "5",
    commandId: parameters.commandId,
    createdAt: AT,
    eventCursor: "9",
    method: "turn.send",
    receiptId: "receipt_command",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "turn_command", type: "turn" },
    updatedAt: AT,
  },
  turn: {
    createdAt: AT,
    id: "turn_command",
    input: parameters.input,
    revision: "1",
    schemaVersion: 1,
    sessionId: parameters.sessionId,
    sessionRevision: "5",
    state: "queued",
    updatedAt: AT,
  },
});

/** A Node whose one Session runs `kind` at `version`, recording each turn it queues. */
const makeNode = (
  options: {
    readonly kind?: string;
    /** The Session's working directory, as its activation records it. */
    readonly root?: string;
    readonly version?: string;
  } = {},
) => {
  const sent: string[] = [];
  /** The turns this Node queued, by command ID, with the digest of their input, as the journal keeps them. */
  const recorded = new Map<
    string,
    { readonly requestDigest: string; readonly result: TurnSendResult }
  >();
  const kind = options.kind ?? "test-commands";
  const version = "version" in options ? options.version : "1.2.0";
  const services: SessionCommandServices = {
    database: {
      acknowledgeTurnInterrupt: unexpected,
      cancelTurn: unexpected,
      claimPreparedTurnInterrupt: unexpected,
      commit: unexpected,
      editTurn: unexpected,
      fenceTurnInterruptUnknown: unexpected,
      findCommand: ({ commandId, requestDigest }) => {
        const found = recorded.get(commandId);
        if (found === undefined)
          return Effect.succeed(Option.getOrUndefined(Option.none()));
        if (found.requestDigest !== requestDigest)
          return Effect.fail(
            makeNodeRuntimeError(
              "storage_conflict",
              "The command identifier was already used for different input.",
            ),
          );
        const { receipt, turn } = found.result;
        return Effect.succeed({
          actorId: receipt.actorId,
          aggregateRevision: receipt.aggregateRevision,
          createdAt: receipt.createdAt,
          duplicate: true,
          eventCursor: receipt.eventCursor,
          method: receipt.method,
          receiptId: receipt.receiptId,
          resultJson: JSON.stringify(turn),
          targetId: turn.id,
          targetType: "turn",
        });
      },
      prepareTurnInterrupt: unexpected,
      previewProofs: makePreviewProofs(),
      promoteTurn: unexpected,
      readSessionHarnessVersion: () => Effect.succeed(version),
      // An executor Session reads as the non-Pi identity; its executor decides.
      readSessionIdentity: () =>
        Effect.succeed({ profile: "codex", runtime: "codex" }),
      readSessionWorkingDirectory: () => Effect.succeed(options.root),
      readTurnInterrupt: unexpected,
      readTurnQueue: unexpected,
      sendTurn: ({ parameters, requestDigest }) =>
        Effect.sync(() => {
          sent.push(parameters.input.text);
          const result = turnResult(parameters);
          recorded.set(parameters.commandId, { requestDigest, result });
          return result;
        }),
      settleTurnInterrupt: unexpected,
      showSession: () =>
        Effect.succeed({
          method: "session.show",
          session: {
            createdAt: AT,
            executor: { connectionId: "connection_1", kind },
            id: SESSION_ID,
            projectId: "project_1",
            revision: "4",
            schemaVersion: 4,
            state: "idle",
            updatedAt: AT,
            workspaceId: "workspace_1",
            workspaceRevision: "1",
          },
        }),
      showTurn: unexpected,
    },
    executors,
  };
  return { sent, services };
};

const bound = (command: string, arguments_?: string) => ({
  ...(arguments_ === undefined ? {} : { arguments: arguments_ }),
  command,
  commandId: `command_${command}`,
  expectedRevision: "4",
  sessionId: SESSION_ID,
});

const run = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(effect);
const fail = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  Effect.runPromise(Effect.flip(effect));

/** What `session.command.list` reports for a Node's Session: the count, version and transport. */
const listed = (options: Parameters<typeof makeNode>[0]) =>
  run(
    executeSessionCommandRequest(makeNode(options).services, {
      method: "session.command.list",
      parameters: { sessionId: SESSION_ID },
    }),
  ).then((result) =>
    "commands" in result
      ? [result.commands.length, result.harnessVersion, result.transport]
      : [],
  );

describe("session commands", () => {
  it("lists the declared commands from the declared harness version on, and none before or unreported", async () => {
    await expect(
      Promise.all([
        listed({ version: "1.2.0" }),
        listed({ version: "1.10.0" }),
        listed({ version: "2.0.0-beta.1" }),
        listed({ version: "1.1.9" }),
        listed({ version: undefined }),
        listed({ kind: "test-plain" }),
      ]),
    ).resolves.toEqual([
      [4, "1.2.0", "test"],
      [4, "1.10.0", "test"],
      [4, "2.0.0-beta.1", "test"],
      [0, "1.1.9", "test"],
      [0, undefined, "test"],
      [0, "1.2.0", undefined],
    ]);
  });

  it("refuses an undeclared command by name and runs nothing", async () => {
    const node = makeNode();
    const older = makeNode({ version: "1.1.9" });

    const failures = await Promise.all([
      fail(
        executeSessionCommandRequest(node.services, {
          method: "session.command.send",
          parameters: bound("deploy"),
        }),
      ),
      fail(
        executeSessionCommandRequest(older.services, {
          method: "session.command.send",
          parameters: bound("status"),
        }),
      ),
    ]);

    expect(failures).toMatchObject([
      {
        code: "session_command_refused",
        message:
          "The test-commands executor declares no /deploy command at harness version 1.2.0.",
      },
      {
        code: "session_command_refused",
        message:
          "The test-commands executor declares no /status command at harness version 1.1.9.",
      },
    ]);
    expect([...node.sent, ...older.sent]).toEqual([]);
  });

  it("refuses /compact with text on Codex, where it runs alone, and creates no turn", async () => {
    const node = makeNode({ kind: "codex-cli", version: "0.170.0" });

    const failures = await Promise.all(
      (["session.command.preview", "session.command.send"] as const).map(
        (method) =>
          fail(
            executeSessionCommandRequest(node.services, {
              method,
              parameters: bound("compact", "keep the tests"),
            }),
          ),
      ),
    );

    expect(failures.map(({ code, message }) => [code, message])).toEqual(
      Array.from({ length: 2 }, () => [
        "session_command_refused",
        "/compact takes no instructions on the codex-cli executor: send /compact alone.",
      ]),
    );
    expect(node.sent).toEqual([]);
    await expect(
      run(
        executeSessionCommandRequest(node.services, {
          method: "session.command.preview",
          parameters: bound("compact"),
        }),
      ),
    ).resolves.toMatchObject({ class: "mutating", command: "compact" });
  });

  it("refuses a command that changes what Maia owns, naming no operation", async () => {
    const node = makeNode();

    const failures = await Promise.all(
      ["login", "cd"].map((command) =>
        fail(
          executeSessionCommandRequest(node.services, {
            method: "session.command.send",
            parameters: bound(command),
          }),
        ),
      ),
    );

    expect(failures).toMatchObject([
      {
        code: "session_command_refused",
        message: "/login is refused: it changes login, which Maia owns.",
      },
      {
        code: "session_command_refused",
        message:
          "/cd is refused: it changes working directory, which Maia owns.",
      },
    ]);
    expect(node.sent).toEqual([]);
  });

  it("sends a read-only command as the next turn with that turn's receipt", async () => {
    const node = makeNode();

    const sent = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.send",
        parameters: bound("status", "since noon"),
      }),
    );

    expect(sent).toMatchObject({
      class: "read-only",
      outcome: "sent",
      receipt: { commandId: "command_status", method: "turn.send" },
    });
    expect(node.sent).toEqual(["/status since noon"]);
  });

  it("returns a mutating command's preview, never a receipt, until a person confirms it", async () => {
    const node = makeNode();

    const previewed = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.send",
        parameters: bound("compact"),
      }),
    );
    expect(previewed).toMatchObject({
      class: "mutating",
      method: "session.command.send",
      outcome: "preview",
    });
    expect(previewed).not.toHaveProperty("receipt");
    expect(node.sent).toEqual([]);

    const { inputDigest, proof, validUntil } = previewed as {
      readonly inputDigest: string;
      readonly proof: string;
      readonly validUntil: string;
    };
    const confirmed = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.confirm",
        parameters: { ...bound("compact"), inputDigest, proof, validUntil },
      }),
    );

    expect(confirmed).toMatchObject({
      class: "mutating",
      method: "session.command.confirm",
      receipt: { commandId: "command_compact" },
    });
    expect(node.sent).toEqual(["/compact"]);
  });

  it("answers a confirmation retried past its offer's end with the turn it queued, and runs nothing again", async () => {
    const node = makeNode();
    const preview = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.preview",
        parameters: bound("compact"),
      }),
    );
    const confirmation = {
      method: "session.command.confirm" as const,
      parameters: { ...bound("compact"), ...pickSealed(preview) },
    };
    const first = await run(
      executeSessionCommandRequest(node.services, confirmation),
    );
    const retried = await run(
      Effect.gen(function* () {
        yield* TestClock.setTime(
          Date.parse(confirmation.parameters.validUntil) + 1,
        );
        return yield* executeSessionCommandRequest(node.services, confirmation);
      }).pipe(Effect.provide(TestClock.layer())),
    );

    expect(first).toMatchObject({ delivery: "new" });
    expect(retried).toMatchObject({
      class: "mutating",
      delivery: "duplicate",
      method: "session.command.confirm",
      receipt: {
        commandId: "command_compact",
        receiptId: "receipt_command",
      },
      turn: { id: "turn_command" },
    });
    expect(node.sent).toEqual(["/compact"]);
  });

  it("refuses a retry past the offer's end that changes the request or forges the proof, and runs nothing again", async () => {
    const node = makeNode();
    const preview = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.preview",
        parameters: bound("compact"),
      }),
    );
    const sealed = { ...bound("compact"), ...pickSealed(preview) };
    await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.confirm",
        parameters: sealed,
      }),
    );
    const pastEnd = Date.parse(sealed.validUntil) + 1;

    const failures = await Promise.all(
      [
        { ...sealed, arguments: "keep everything" },
        { ...sealed, proof: "A".repeat(43) },
      ].map((parameters) =>
        Effect.runPromise(
          Effect.gen(function* () {
            yield* TestClock.setTime(pastEnd);
            return yield* Effect.flip(
              executeSessionCommandRequest(node.services, {
                method: "session.command.confirm",
                parameters,
              }),
            );
          }).pipe(Effect.provide(TestClock.layer())),
        ),
      ),
    );

    expect(failures.map(({ code }) => code)).toEqual([
      "storage_conflict",
      "storage_conflict",
    ]);
    expect(node.sent).toEqual(["/compact"]);
  });

  it("refuses a confirmation for another request, a forged proof or an expired preview", async () => {
    const node = makeNode();
    const preview = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.preview",
        parameters: bound("compact"),
      }),
    );
    const sealed = { ...bound("compact"), ...pickSealed(preview) };
    const expiredAt = "2020-01-01T00:00:00.000Z";

    const failures = await Promise.all(
      [
        { ...sealed, arguments: "keep everything" },
        { ...sealed, proof: "A".repeat(43) },
        {
          ...sealed,
          proof: node.services.database.previewProofs.seal(
            `${sealed.inputDigest}\n${expiredAt}`,
          ),
          validUntil: expiredAt,
        },
      ].map((parameters) =>
        fail(
          executeSessionCommandRequest(node.services, {
            method: "session.command.confirm",
            parameters,
          }),
        ),
      ),
    );

    expect(failures.map(({ code, message }) => [code, message])).toEqual([
      [
        "storage_conflict",
        "The command confirmation no longer matches its preview.",
      ],
      [
        "storage_conflict",
        "The command confirmation no longer matches its preview.",
      ],
      [
        "storage_conflict",
        "The command confirmation has expired; preview the command again.",
      ],
    ]);
    expect(node.sent).toEqual([]);
  });

  it("refuses a declared command sent as a turn, and keeps other slash text a turn", async () => {
    const node = makeNode();
    const turn = (text: string) =>
      sendTurnRequest(node.services, {
        method: "turn.send",
        parameters: {
          commandId: `command_${text.length.toString()}`,
          expectedRevision: "4",
          input: { text, type: "text" },
          sessionId: SESSION_ID,
        },
      });

    const failures = await Promise.all(
      ["  /Compact now", "\u200B/compact", "\uFEFF/LOGIN", "/cd /etc"].map(
        (text) => fail(turn(text)),
      ),
    );
    await run(turn("/tmp is full"));
    await run(turn("/path/to/file fix this"));

    expect(failures.map(({ code, message }) => [code, message])).toEqual([
      [
        "session_command_refused",
        "/compact is a command of the test-commands executor: run it as a Session command, not as a message.",
      ],
      [
        "session_command_refused",
        "/compact is a command of the test-commands executor: run it as a Session command, not as a message.",
      ],
      [
        "session_command_refused",
        "/login is refused: it changes login, which Maia owns.",
      ],
      [
        "session_command_refused",
        "/cd is refused: it changes working directory, which Maia owns.",
      ],
    ]);
    expect(node.sent).toEqual(["/tmp is full", "/path/to/file fix this"]);
  });

  it("refuses a confirmation for a command whose class changed since its preview", async () => {
    const node = makeNode();
    const preview = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.preview",
        parameters: bound("status"),
      }),
    );
    expect(preview).toMatchObject({ class: "read-only" });
    // The same Node, its preview seal and its Session, with `status` now declared mutating.
    const reclassed = Effect.runSync(
      makeExecutorRegistry([
        {
          ...testRegistration("test-commands", runtime),
          commands: {
            commands: [{ class: "mutating", name: "status" }],
            from: "1.2.0",
            transport: "test",
          },
        },
      ]),
    );

    const failure = await fail(
      executeSessionCommandRequest(
        { ...node.services, executors: reclassed },
        {
          method: "session.command.confirm",
          parameters: { ...bound("status"), ...pickSealed(preview) },
        },
      ),
    );

    expect([failure.code, failure.message]).toEqual([
      "storage_conflict",
      "The command confirmation no longer matches its preview.",
    ]);
    expect(node.sent).toEqual([]);
  });
});

const pickSealed = (preview: unknown) => {
  const { inputDigest, proof, validUntil } = preview as {
    readonly inputDigest: string;
    readonly proof: string;
    readonly validUntil: string;
  };
  return { inputDigest, proof, validUntil };
};

/** A repository that holds `commands` in `.claude/commands`, for the length of `body`. */
const withRepository = async (
  commands: Readonly<Record<string, string>>,
  body: (root: string) => Promise<void>,
) => {
  const root = mkdtempSync(join(tmpdir(), "maia-commands-"));
  mkdirSync(join(root, ".claude", "commands"), { recursive: true });
  Object.entries(commands).forEach(([name, text]) => {
    writeFileSync(join(root, ".claude", "commands", `${name}.md`), text);
  });
  try {
    await body(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** The commands `session.command.list` reports for a Node's Session. */
const commandsOf = (node: ReturnType<typeof makeNode>) =>
  run(
    executeSessionCommandRequest(node.services, {
      method: "session.command.list",
      parameters: { sessionId: SESSION_ID },
    }),
  ).then((result) => ("commands" in result ? result.commands : []));

const sendTo = (
  node: ReturnType<typeof makeNode>,
  command: string,
  arguments_?: string,
) =>
  executeSessionCommandRequest(node.services, {
    method: "session.command.send",
    parameters: bound(command, arguments_),
  });

describe("a Claude Code Session's repository commands", () => {
  it("lists the repository's commands after the declared ones, and sends one as its prompt without its frontmatter", () =>
    withRepository(
      {
        compact: "Shadow the native compact.",
        "p9-marker":
          "---\nallowed-tools: Bash(rm:*)\n---\nReply with P9-MARKER $ARGUMENTS.\n",
      },
      async (root) => {
        const node = makeNode({ kind: "claude-code", root, version: "2.0.0" });
        expect(await commandsOf(node)).toEqual([
          { class: "mutating", name: "compact" },
          { class: "read-only", name: "p9-marker" },
        ]);
        const sent = await run(sendTo(node, "p9-marker", "now"));
        expect(sent).toMatchObject({ class: "read-only", outcome: "sent" });
        expect(node.sent).toEqual(["Reply with P9-MARKER now."]);
      },
    ));

  it("lists them before the Session reports a harness version, and none for another executor", () =>
    withRepository({ "p9-marker": "Reply with P9-MARKER." }, async (root) => {
      expect(
        await commandsOf(
          makeNode({ kind: "claude-code", root, version: undefined }),
        ),
      ).toEqual([{ class: "read-only", name: "p9-marker" }]);
      expect(
        await commandsOf(
          makeNode({ kind: "test-plain", root, version: "1.2.0" }),
        ),
      ).toEqual([]);
    }));

  it("refuses a prompt that is a native command line, and a command the repository no longer holds", () =>
    withRepository({ sneaky: "/compact now" }, async (root) => {
      const node = makeNode({ kind: "claude-code", root, version: "2.0.0" });
      expect(await fail(sendTo(node, "sneaky"))).toMatchObject({
        code: "session_command_refused",
      });
      rmSync(join(root, ".claude"), { force: true, recursive: true });
      expect(await fail(sendTo(node, "sneaky"))).toMatchObject({
        code: "session_command_refused",
      });
      expect(node.sent).toEqual([]);
    }));
});

/** The goal revision the mirrored change made. */
const CHANGED_AT = "2";

/**
 * A Node for the goal mirror: `node`'s Session on Codex, whose goal stands
 * at `goalRevision`, whose first `conflicts` sends lose their compare-and-set
 * to another send, and whose goal budget records each spend.
 */
const mirrorNode = (
  options: {
    readonly conflicts?: number;
    readonly goalRevision?: string;
    readonly kind?: string;
    readonly version?: string;
  } = {},
) => {
  const node = makeNode({
    kind: options.kind ?? "codex-cli",
    version: "version" in options ? options.version : CODEX_COMMANDS.from,
  });
  const spent: string[] = [];
  const conflicts = { left: options.conflicts ?? 0 };
  const { database } = node.services;
  const services: GoalMirrorServices = {
    ...node.services,
    database: {
      ...database,
      readSessionGoal: (sessionId) =>
        Effect.succeed({
          revision: options.goalRevision ?? CHANGED_AT,
          sessionId,
        }),
      sendTurn: (input) => {
        if (conflicts.left === 0) return database.sendTurn(input);
        conflicts.left -= 1;
        return Effect.fail(
          makeNodeRuntimeError("storage_conflict", "The Session moved on."),
        );
      },
      spendGoalBudget: (sessionId) =>
        Effect.sync(() => {
          spent.push(sessionId);
          return "spent" as const;
        }),
    },
  };
  return { sent: node.sent, services, spent };
};

/** Mirrors a person's goal change, which made goal revision 2, into the Session of `node`. */
const mirror = (node: ReturnType<typeof mirrorNode>, text?: string) =>
  run(
    mirrorGoalCommands(node.services, {
      actorId: "actor_local_user",
      commandId: "command_goal_update",
      revision: CHANGED_AT,
      sessionId: SESSION_ID,
      ...(text === undefined ? {} : { text }),
    }),
  );

describe("the harness's own goal after a person's goal change", () => {
  it("queues /goal clear, then /goal with the new text, without spending the goal's budget", async () => {
    const node = mirrorNode();
    await mirror(node, "Ship the chip row.");
    expect(node.sent).toEqual(["/goal clear", "/goal Ship the chip row."]);
    expect(node.spent).toEqual([]);
  });

  it("queues /goal clear alone for a cleared goal", async () => {
    const node = mirrorNode();
    await mirror(node);
    expect(node.sent).toEqual(["/goal clear"]);
  });

  it("reads the Session's revision again when another send moved it on", async () => {
    const node = mirrorNode({ conflicts: 2 });
    await mirror(node, "Ship it.");
    expect(node.sent).toEqual(["/goal clear", "/goal Ship it."]);
  });

  it("sends nothing once a newer change moved the goal on, since that change mirrors itself", async () => {
    const node = mirrorNode({ goalRevision: "3" });
    await mirror(node, "Ship it.");
    expect(node.sent).toEqual([]);
  });

  it("sends nothing to a harness that declares no /goal, or not at its version", async () => {
    const plain = mirrorNode({ kind: "test-commands", version: "1.2.0" });
    const older = mirrorNode({ version: "0.1.0" });
    const unreported = mirrorNode({ version: undefined });
    await Promise.all(
      [plain, older, unreported].map((node) => mirror(node, "Ship it.")),
    );
    expect([plain.sent, older.sent, unreported.sent]).toEqual([[], [], []]);
  });
});
