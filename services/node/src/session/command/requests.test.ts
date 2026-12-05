import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  sessionCommandSchema,
  type TurnSendParameters,
  type TurnSendResult,
} from "@maiaos/protocol";
import { Effect, type FileSystem, Option } from "effect";
import { afterEach, describe, expect, it } from "vitest";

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
          { class: "mutating", name: "clear", takesArguments: false },
          {
            class: "refused",
            name: "login",
            operation: "connection.login.start",
            reason: "login",
          },
          { class: "refused", name: "cd", reason: "working-directory" },
        ],
        from: "1.2.0",
        projectCommands: ".claude/commands",
        transport: "test",
      },
    },
    testRegistration("test-plain", runtime),
    { ...testRegistration("codex-cli", runtime), commands: CODEX_COMMANDS },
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

/** A Node whose one Session runs `kind` at `version` in `workingDirectory`, recording each turn it queues. */
const makeNode = (
  options: {
    readonly kind?: string;
    readonly version?: string;
    readonly workingDirectory?: string;
  } = {},
) => {
  const sent: string[] = [];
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
      findCommand: () => Effect.succeed(Option.getOrUndefined(Option.none())),
      prepareTurnInterrupt: unexpected,
      previewProofs: makePreviewProofs(),
      promoteTurn: unexpected,
      readSessionHarnessVersion: () => Effect.succeed(version),
      // An executor Session reads as the non-Pi identity; its executor decides.
      readSessionIdentity: () =>
        Effect.succeed({ profile: "codex", runtime: "codex" }),
      readSessionWorkingDirectory: () =>
        Effect.succeed(options.workingDirectory),
      readTurnInterrupt: unexpected,
      readTurnQueue: unexpected,
      sendTurn: ({ parameters }) =>
        Effect.sync(() => {
          sent.push(parameters.input.text);
          return turnResult(parameters);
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

const run = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, FileSystem.FileSystem>,
) => Effect.runPromise(effect.pipe(Effect.provide(NodeFileSystem.layer)));
const fail = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, FileSystem.FileSystem>,
) =>
  Effect.runPromise(
    Effect.flip(effect).pipe(Effect.provide(NodeFileSystem.layer)),
  );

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

const folders: string[] = [];

afterEach(async () => {
  await Promise.all(
    folders
      .splice(0)
      .map((folder) => rm(folder, { force: true, recursive: true })),
  );
});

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
      [5, "1.2.0", "test"],
      [5, "1.10.0", "test"],
      [5, "2.0.0-beta.1", "test"],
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

  it("refuses a command that changes what Maia owns, saying what it changes", async () => {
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

  it("refuses instructions after a command that runs alone, at the preview and the confirmation", async () => {
    const node = makeNode();
    const preview = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.preview",
        parameters: bound("clear"),
      }),
    );

    const failures = await Promise.all([
      fail(
        executeSessionCommandRequest(node.services, {
          method: "session.command.preview",
          parameters: bound("clear", "keep the plan"),
        }),
      ),
      fail(
        executeSessionCommandRequest(node.services, {
          method: "session.command.confirm",
          parameters: {
            ...bound("clear", "keep the plan"),
            ...pickSealed(preview),
          },
        }),
      ),
    ]);

    expect(failures.map(({ code, message }) => [code, message])).toEqual(
      Array.from({ length: 2 }, () => [
        "session_command_refused",
        "/clear takes no instructions on the test-commands executor: send /clear alone.",
      ]),
    );
    expect(node.sent).toEqual([]);
  });

  it("lists the Project's own commands after the native ones and sends none of them as a command", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-commands-"));
    folders.push(root);
    const commands = join(root, ".claude", "commands");
    await mkdir(join(commands, "nested"), { recursive: true });
    await Promise.all([
      writeFile(
        join(commands, "p9-marker.md"),
        '---\ndescription: "Reply with the marker"\nargument-hint: none\n---\nReply with KESTREL.\n',
      ),
      writeFile(join(commands, "plain.md"), "No front matter here.\n"),
      writeFile(
        join(commands, "big.md"),
        `---\ndescription: Too long to read\n---\n${"x".repeat(20_000)}`,
      ),
      writeFile(
        join(commands, "compact.md"),
        "A file named like a native command.\n",
      ),
      writeFile(join(commands, "Upper.md"), "Not a command name.\n"),
      writeFile(join(commands, "notes.txt"), "Not Markdown.\n"),
      writeFile(join(commands, "nested", "deep.md"), "In a subfolder.\n"),
    ]);
    const node = makeNode({ workingDirectory: root });

    const listed = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.list",
        parameters: { sessionId: SESSION_ID },
      }),
    );
    const refusedCustom = await fail(
      executeSessionCommandRequest(node.services, {
        method: "session.command.preview",
        parameters: bound("p9-marker"),
      }),
    );
    const outside = await run(
      executeSessionCommandRequest(
        makeNode({ kind: "test-plain", workingDirectory: root }).services,
        {
          method: "session.command.list",
          parameters: { sessionId: SESSION_ID },
        },
      ),
    );

    expect(
      "commands" in listed
        ? listed.commands.filter((command) => command.class === "custom")
        : [],
    ).toEqual([
      { class: "custom", description: "Too long to read", name: "big" },
      {
        class: "custom",
        description: "Reply with the marker",
        name: "p9-marker",
      },
      { class: "custom", name: "plain" },
    ]);
    expect("commands" in listed ? listed.commands.length : 0).toBe(8);
    expect([refusedCustom.code, refusedCustom.message]).toEqual([
      "session_command_refused",
      "The test-commands executor declares no /p9-marker command at harness version 1.2.0.",
    ]);
    expect("commands" in outside ? outside.commands : undefined).toEqual([]);
    expect(node.sent).toEqual([]);
  });

  it("refuses text after Codex's /compact before any turn, and previews it alone", async () => {
    const node = makeNode({ kind: "codex-cli", version: "0.170.0" });

    const failure = await fail(
      executeSessionCommandRequest(node.services, {
        method: "session.command.preview",
        parameters: bound("compact", "keep names"),
      }),
    );
    const alone = await run(
      executeSessionCommandRequest(node.services, {
        method: "session.command.preview",
        parameters: bound("compact"),
      }),
    );

    expect([failure.code, failure.message]).toEqual([
      "session_command_refused",
      "/compact takes no instructions on the codex-cli executor: send /compact alone.",
    ]);
    expect(alone).toMatchObject({ class: "mutating", command: "compact" });
    expect(node.sent).toEqual([]);
  });

  it("lists a description the protocol takes: format characters become spaces and the cut splits no character", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-commands-"));
    folders.push(root);
    const commands = join(root, ".claude", "commands");
    await mkdir(commands, { recursive: true });
    await Promise.all([
      writeFile(
        join(commands, "hidden.md"),
        "\uFEFF---\ndescription: Deploy\u200Bnow\u202Eat\u2028once\n---\n",
      ),
      writeFile(
        join(commands, "emoji.md"),
        `---\ndescription: ${"x".repeat(199)}\u{1F600}tail\n---\n`,
      ),
    ]);

    const listed = await run(
      executeSessionCommandRequest(
        makeNode({ workingDirectory: root }).services,
        {
          method: "session.command.list",
          parameters: { sessionId: SESSION_ID },
        },
      ),
    );
    const custom =
      "commands" in listed
        ? listed.commands.filter((command) => command.class === "custom")
        : [];

    expect(custom).toEqual([
      { class: "custom", description: "x".repeat(199), name: "emoji" },
      { class: "custom", description: "Deploy now at once", name: "hidden" },
    ]);
    expect(
      custom.map((command) => sessionCommandSchema.safeParse(command).success),
    ).toEqual([true, true]);
  });

  it("skips a command file or folder whose real path leaves the working directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-commands-"));
    const outside = await mkdtemp(join(tmpdir(), "maia-outside-"));
    const linked = await mkdtemp(join(tmpdir(), "maia-commands-"));
    folders.push(root, outside, linked);
    await writeFile(
      join(outside, "secret.md"),
      "---\ndescription: outside the Project\n---\n",
    );
    const commands = join(root, ".claude", "commands");
    await mkdir(commands, { recursive: true });
    await writeFile(join(commands, "inside.md"), "Inside.\n");
    await symlink(join(outside, "secret.md"), join(commands, "secret.md"));
    await symlink(join(commands, "inside.md"), join(commands, "again.md"));
    await mkdir(join(linked, ".claude"), { recursive: true });
    await symlink(outside, join(linked, ".claude", "commands"));

    const lists = await Promise.all(
      [root, linked].map((workingDirectory) =>
        run(
          executeSessionCommandRequest(
            makeNode({ workingDirectory }).services,
            {
              method: "session.command.list",
              parameters: { sessionId: SESSION_ID },
            },
          ),
        ).then((result) =>
          "commands" in result
            ? result.commands.filter((command) => command.class === "custom")
            : [],
        ),
      ),
    );

    expect(lists).toEqual([
      [
        { class: "custom", name: "again" },
        { class: "custom", name: "inside" },
      ],
      [],
    ]);
  });

  it("lists no Project command before or below the harness version the native commands need", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-commands-"));
    folders.push(root);
    const commands = join(root, ".claude", "commands");
    await mkdir(commands, { recursive: true });
    await Promise.all(
      ["compact", "login", "p9-marker"].map((name) =>
        writeFile(join(commands, `${name}.md`), "A command.\n"),
      ),
    );

    const lists = await Promise.all(
      [
        makeNode({ version: "1.1.9", workingDirectory: root }),
        makeNode({ version: undefined, workingDirectory: root }),
      ].map((node) =>
        run(
          executeSessionCommandRequest(node.services, {
            method: "session.command.list",
            parameters: { sessionId: SESSION_ID },
          }),
        ).then((result) => ("commands" in result ? result.commands : [])),
      ),
    );

    expect(lists).toEqual([[], []]);
  });

  it("lists no Project command for a Session with no working directory or an empty folder", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-commands-"));
    folders.push(root);

    const counts = await Promise.all(
      [makeNode(), makeNode({ workingDirectory: root })].map((node) =>
        run(
          executeSessionCommandRequest(node.services, {
            method: "session.command.list",
            parameters: { sessionId: SESSION_ID },
          }),
        ).then((result) =>
          "commands" in result ? result.commands.length : -1,
        ),
      ),
    );

    expect(counts).toEqual([5, 5]);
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
