import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { EXECUTOR_IDS, type TurnAttachmentUpload } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import type { ExecutorRuntimeService } from "../../harness/conversation/index.js";
import { makeExecutorRegistry } from "../../harness/registry/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  CurrentNodeSettings,
  defaultNodeSettings,
} from "../../settings/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../storage/database/index.js";
import { LATEST_SCHEMA_VERSION } from "../../storage/schema/index.js";
import { grantConnectionToProject } from "../../testing/connection-access.js";
import {
  makeMigratedTestDatabaseFile,
  seedSessionTestPrimaryCheckout,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../testing/database.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../testing/executor-registry.js";
import { parseHandoff } from "../handoff/index.js";
import { sessionStartRequestDigest } from "../storage/record/index.js";
import { turnSendRequestDigest } from "../turn/storage/index.js";

import { executeSessionRequest } from "./requests.js";

const actorId = "actor_local_user";
const projectId = "project_01";
const startedAt = Date.parse("2026-11-19T10:00:00.000Z");

const runtime: ExecutorRuntimeService = {
  activateSession: () => Effect.void,
  interruptRunningTurn: () => Effect.die("A fork never interrupts."),
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};
const registry = makeExecutorRegistry([
  testRegistration(EXECUTOR_IDS.codex, runtime),
]);
const inspector = RepositoryInspector.of({
  inspect: () => Effect.die("unexpected inspection"),
  revalidate: () => Effect.die("unexpected revalidation"),
});

const openDatabase = (root: string) =>
  Effect.gen(function* () {
    const paths = {
      connectionDescriptorPath: join(root, "connection.json"),
      credentialPath: join(root, "auth.token"),
      databasePath: join(root, "maia.sqlite"),
      endpointAddress: join(root, "node.sock"),
      lockPath: join(root, "instance.lock"),
      observabilityPath: join(root, "events.ndjson"),
      profile: "test",
      runtimeDirectory: root,
      stateDirectory: root,
      transport: "unix" as const,
    };
    yield* Effect.sync(() => {
      const seeded = makeMigratedTestDatabaseFile(
        paths.databasePath,
        sessionTestRecordedAt,
      );
      try {
        seedSessionTestWorkspace(seeded, {
          projectId,
          revision: 2n,
          workspaceId: "workspace_01",
        });
        seedSessionTestPrimaryCheckout(seeded, {
          path: root,
          workspaceId: "workspace_01",
        });
      } finally {
        seeded.close();
      }
    });
    return yield* Effect.acquireRelease(
      nodeDatabaseInternals.acquireAtVersion(paths, LATEST_SCHEMA_VERSION),
      (database) => database.release.pipe(Effect.orDie),
    );
  });

/** Runs a turn to completion on a started Session, so a fork can stop at it. */
const completedTurn = Effect.fn("completedTurn")(function* (
  database: NodeDatabaseResource,
  sessionId: string,
  input:
    | string
    | {
        readonly attachments?: readonly TurnAttachmentUpload[];
        readonly commandId?: string;
        readonly text: string;
      },
) {
  const { attachments, commandId, text } =
    typeof input === "string"
      ? { attachments: undefined, commandId: undefined, text: input }
      : input;
  const { session } = yield* database.showSession(sessionId);
  const parameters = {
    ...(attachments === undefined ? {} : { attachments }),
    commandId: commandId ?? `command_turn_${text.replaceAll(" ", "_")}`,
    expectedRevision: session.revision,
    input: { text, type: "text" as const },
    sessionId,
  };
  const { turn } = yield* database.sendTurn({
    actorId,
    parameters,
    requestDigest: turnSendRequestDigest(parameters),
  });
  yield* database.claimNextQueuedTurn(sessionId);
  yield* database.markTurnRunning({
    runtimeTurnId: `runtime_${turn.id}`,
    turnId: turn.id,
  });
  yield* database.completeTurn({
    responseText: `Answer to ${text}`,
    turnId: turn.id,
  });
  return turn.id;
});

/** Starts a created Session and activates it, so it can run turns. */
const startedSession = Effect.fn("startedSession")(function* (
  database: NodeDatabaseResource,
  session: { readonly id: string; readonly revision: string },
  label: string,
) {
  const sessionId = session.id;
  const start = {
    commandId: `command_start_${label}`,
    expectedRevision: session.revision,
  };
  yield* database.startSession({
    actorId,
    parameters: { ...start, sessionId },
    requestDigest: sessionStartRequestDigest({ ...start, sessionId }),
  });
  yield* database.claimQueuedSessionActivation(sessionId);
  yield* database.completeSessionActivation({
    executableVersion: "0.147.0",
    runtimeSessionId: `runtime_session_${label}`,
    runtimeThreadId: `runtime_thread_${label}`,
    sessionId,
  });
});

/** One Node with an account and a started Session that has completed three turns. */
const fixture = Effect.gen(function* () {
  yield* TestClock.setTime(startedAt);
  const root = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "maia-fork-"))),
    (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
  );
  const database = yield* openDatabase(root);
  const created = yield* database.executeConnectionRequest(actorId, {
    method: "connection.create",
    parameters: {
      commandId: "command_account",
      configRootKind: "maia-managed",
      executor: EXECUTOR_IDS.codex,
      maxConcurrentSessions: 4,
      name: "team-a",
    },
  });
  if (!("connection" in created))
    return yield* Effect.die("A connection was expected.");
  const { connectionId } = created.connection;
  yield* grantConnectionToProject(database, {
    actorId,
    connectionId,
    projectId,
  });
  const services = {
    adoptionGuard: () => Effect.void,
    database,
    executors: yield* registry,
    inspector,
    runtime: { maiaVersion: "0.0.0", runtimeDirectory: root },
  };
  const made = yield* executeSessionRequest(services, {
    method: "session.create",
    parameters: {
      commandId: "command_source",
      connectionId,
      expectedRevision: "0",
      workspaceId: "workspace_01",
    },
  });
  if (made.method !== "session.create")
    return yield* Effect.die("A create result was expected.");
  const sessionId = made.session.id;
  yield* startedSession(database, made.session, "source");
  const turns = [
    yield* completedTurn(database, sessionId, "ask one"),
    yield* completedTurn(database, sessionId, "ask two"),
    yield* completedTurn(database, sessionId, "ask three"),
  ];
  const { session } = yield* database.showSession(sessionId);
  return { connectionId, services, session, turns };
});

type Fixture = Effect.Success<typeof fixture>;

/** Queues a message, or a declared command line, on a started Session and returns the text its turn carries. */
const sentText = Effect.fn("sentText")(function* (
  database: NodeDatabaseResource,
  sessionId: string,
  sent: string | { readonly command: string },
) {
  const text = typeof sent === "string" ? sent : sent.command;
  const runsCommand = typeof sent !== "string";
  const { session } = yield* database.showSession(sessionId);
  const parameters = {
    commandId: `command_message_${text.replaceAll(/\W/gu, "_")}`,
    expectedRevision: session.revision,
    input: { text, type: "text" as const },
    sessionId,
  };
  const { turn } = yield* database.sendTurn({
    actorId,
    parameters,
    requestDigest: turnSendRequestDigest(parameters),
    runsCommand,
  });
  return turn.input.text;
});

const preview = Effect.fn("preview")(function* (
  { services, session }: Fixture,
  input: {
    readonly commandId?: string;
    readonly rerun?: { readonly text?: string };
    readonly turnId?: string;
  } = {},
) {
  const result = yield* executeSessionRequest(services, {
    method: "session.fork.preview",
    parameters: {
      commandId: input.commandId ?? "command_fork",
      sessionId: session.id,
      ...(input.rerun === undefined ? {} : { rerun: input.rerun }),
      ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
    },
  });
  if (result.method !== "session.fork.preview")
    return yield* Effect.die("A preview was expected.");
  return result;
});

type Preview = Effect.Success<ReturnType<typeof preview>>;

const confirmation = (minted: Preview) => ({
  commandId: minted.commandId,
  expectedRevision: minted.expectedRevision,
  inputDigest: minted.inputDigest,
  proof: minted.proof,
  ...(minted.rerun === undefined ? {} : { rerun: minted.rerun }),
  sessionId: minted.sessionId,
  turnId: minted.turnId,
  validUntil: minted.validUntil,
});

const confirm = (
  { services }: Fixture,
  parameters: ReturnType<typeof confirmation>,
) =>
  executeSessionRequest(services, {
    method: "session.fork.confirm",
    parameters,
  });

const confirmed = Effect.fn("confirmed")(function* (
  context: Fixture,
  parameters: ReturnType<typeof confirmation>,
) {
  const result = yield* confirm(context, parameters);
  if (result.method !== "session.fork.confirm")
    return yield* Effect.die("A confirm result was expected.");
  return result;
});

const sessionCount = ({ services }: Fixture) =>
  services.database
    .listSessions({})
    .pipe(Effect.map((listed) => listed.items.length));

it.effect(
  "previews a fork at the newest completed turn by default and persists nothing",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const minted = yield* preview(context);

      expect(minted).toMatchObject({
        expectedRevision: context.session.revision,
        method: "session.fork.preview",
        path: "context-handoff",
        sessionId: context.session.id,
        turnId: context.turns[2],
        validUntil: "2026-11-19T10:00:30.000Z",
      });
      expect(minted.checkpoint).toBeUndefined();
      expect(minted.inputDigest).toMatch(/^[a-f0-9]{64}$/u);
      expect(minted.proof).toMatch(/^[A-Za-z0-9_-]{43}$/u);
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect(
  "forks at an earlier turn idle, leaves the source untouched, and its first message alone carries the history up to that turn",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { database } = context.services;
      const before = yield* database.showSession(context.session.id);

      const forked = yield* confirmed(
        context,
        confirmation(yield* preview(context, { turnId: context.turns[1] })),
      );
      yield* startedSession(database, forked.session, "fork");
      const first = yield* sentText(database, forked.session.id, "what next");
      const second = yield* sentText(database, forked.session.id, "and then");

      expect(forked).toMatchObject({
        delivery: "new",
        method: "session.fork.confirm",
        path: "context-handoff",
        receipt: {
          actorId,
          method: "session.create",
          target: { id: forked.session.id, type: "session" },
        },
        sourceSessionId: context.session.id,
      });
      expect(forked.session.labels).toEqual({
        ["fork-of"]: context.session.id,
        ["fork-path"]: "context-handoff",
        ["fork-turn"]: context.turns[1],
      });
      expect(forked.handoff).toBeUndefined();
      expect(yield* sessionCount(context)).toBe(2);
      expect(yield* database.showSession(context.session.id)).toEqual(before);
      expect(
        first.startsWith(`Context handoff from Session ${context.session.id}.`),
      ).toBe(true);
      expect(parseHandoff(first, context.session.id)).toBeDefined();
      expect(first).toContain("User:\nask one");
      expect(first).toContain("Answer to ask two");
      expect(first).not.toContain("ask three");
      expect(first.endsWith("User:\nwhat next")).toBe(true);
      expect(second).toBe("and then");
    }),
);

it.effect(
  "keeps a fork's history for the message after a command line, which runs alone",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { database } = context.services;
      const forked = yield* confirmed(
        context,
        confirmation(yield* preview(context)),
      );
      yield* startedSession(database, forked.session, "fork");

      const command = yield* sentText(database, forked.session.id, {
        command: "/compact",
      });
      const message = yield* sentText(database, forked.session.id, "go on");

      expect(command).toBe("/compact");
      expect(message).toContain("Answer to ask three");
      expect(message.endsWith("User:\ngo on")).toBe(true);
    }),
);

/** Switches a Session to a second account of its executor and returns the idle successor. */
const switched = Effect.fn("switched")(function* (
  { services }: Fixture,
  sessionId: string,
) {
  const created = yield* services.database.executeConnectionRequest(actorId, {
    method: "connection.create",
    parameters: {
      commandId: "command_account_b",
      configRootKind: "maia-managed",
      executor: EXECUTOR_IDS.codex,
      maxConcurrentSessions: 4,
      name: "team-b",
    },
  });
  if (!("connection" in created))
    return yield* Effect.die("A connection was expected.");
  const { connectionId } = created.connection;
  yield* grantConnectionToProject(services.database, {
    actorId,
    connectionId,
    projectId,
  });
  const minted = yield* executeSessionRequest(services, {
    method: "session.switch.preview",
    parameters: {
      commandId: "command_switch",
      sessionId,
      target: { connectionId },
    },
  });
  if (minted.method !== "session.switch.preview")
    return yield* Effect.die("A switch preview was expected.");
  const result = yield* executeSessionRequest(services, {
    method: "session.switch.confirm",
    parameters: {
      commandId: minted.commandId,
      expectedRevision: minted.expectedRevision,
      inputDigest: minted.inputDigest,
      proof: minted.proof,
      sessionId: minted.sessionId,
      target: minted.target,
      validUntil: minted.validUntil,
    },
  });
  if (result.method !== "session.switch.confirm")
    return yield* Effect.die("A switch result was expected.");
  return result.session;
});

const count = (text: string, part: string) => text.split(part).length - 1;

it.effect(
  "hands a fork of a switched Session each earlier turn once, under one header, then the message",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { database } = context.services;
      const successor = yield* switched(context, context.session.id);
      yield* startedSession(database, successor, "switch");
      yield* completedTurn(database, successor.id, "ask four");
      const { session } = yield* database.showSession(successor.id);
      const forked = yield* confirmed(
        { ...context, session },
        confirmation(yield* preview({ ...context, session })),
      );
      yield* startedSession(database, forked.session, "fork");

      const first = yield* sentText(database, forked.session.id, "ask five");

      expect(count(first, "Context handoff from Session")).toBe(1);
      ["ask one", "ask two", "ask three", "ask four"].forEach((asked) => {
        expect(count(first, `User:\n${asked}\n`)).toBe(1);
        expect(count(first, `Answer to ${asked}`)).toBe(1);
      });
      expect(first.indexOf("ask three")).toBeLessThan(
        first.indexOf("ask four"),
      );
      expect(parseHandoff(first, successor.id)).toMatchObject({
        message: "ask five",
        truncated: false,
      });
    }),
);

it.effect(
  "reruns a switched Session's first message, again or edited, with the turns its handoff carried",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { database } = context.services;
      const successor = yield* switched(context, context.session.id);
      yield* startedSession(database, successor, "switch");
      const firstTurn = yield* completedTurn(
        database,
        successor.id,
        "ask four",
      );
      const { session } = yield* database.showSession(successor.id);

      const handoffs = yield* Effect.forEach(
        [{ text: "ask four, edited" }, {}],
        (rerun, index) =>
          Effect.gen(function* () {
            const minted = yield* preview(
              { ...context, session },
              {
                commandId: `command_rerun_${String(index)}`,
                rerun,
                turnId: firstTurn,
              },
            );
            const forked = yield* confirmed(
              { ...context, session },
              confirmation(minted),
            );
            return forked.handoff ?? "";
          }),
      );

      expect(
        handoffs.map((handoff) => parseHandoff(handoff, successor.id)?.message),
      ).toEqual(["ask four, edited", "ask four"]);
      handoffs.forEach((handoff) => {
        expect(count(handoff, "Context handoff from Session")).toBe(1);
        ["ask one", "ask two", "ask three"].forEach((asked) => {
          expect(count(handoff, `User:\n${asked}\n`)).toBe(1);
        });
      });
    }),
);

it.effect(
  "carries whole a later message of a switched Session that pastes its first message's handoff",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { database } = context.services;
      const successor = yield* switched(context, context.session.id);
      yield* startedSession(database, successor, "switch");
      yield* completedTurn(database, successor.id, "ask four");
      const [stored] = yield* database.listCompletedTurns({
        asOf: "2100-01-01T00:00:00.000Z",
        limit: 1,
        sessionId: successor.id,
      });
      const pasted = stored?.inputText ?? "";
      yield* completedTurn(database, successor.id, {
        commandId: "command_turn_pasted",
        text: pasted,
      });
      const { session } = yield* database.showSession(successor.id);
      const forked = yield* confirmed(
        { ...context, session },
        confirmation(yield* preview({ ...context, session })),
      );
      yield* startedSession(database, forked.session, "fork");

      const first = yield* sentText(database, forked.session.id, "ask six");

      const keys = yield* database.readSessionTurnKeys(successor.id);
      expect(keys.map(({ handoffFrom }) => handoffFrom)).toEqual([
        context.session.id,
        undefined,
      ]);
      expect(count(pasted, "Context handoff from Session")).toBe(1);
      expect(first).toContain(
        `User:\n${pasted}\n\nAssistant:\nAnswer to ${pasted}`,
      );
      expect(parseHandoff(first, successor.id)?.message).toBe("ask six");
    }),
);

/** Runs a turn on a started Session until it fails, so a fork can rerun it. */
const failedTurn = Effect.fn("failedTurn")(function* (
  database: NodeDatabaseResource,
  sessionId: string,
  text: string,
) {
  const { session } = yield* database.showSession(sessionId);
  const parameters = {
    commandId: `command_turn_${text.replaceAll(" ", "_")}`,
    expectedRevision: session.revision,
    input: { text, type: "text" as const },
    sessionId,
  };
  const { turn } = yield* database.sendTurn({
    actorId,
    parameters,
    requestDigest: turnSendRequestDigest(parameters),
  });
  yield* database.claimNextQueuedTurn(sessionId);
  yield* database.markTurnRunning({
    runtimeTurnId: `runtime_${turn.id}`,
    turnId: turn.id,
  });
  yield* database.failTurn({
    reason: "runtime_failed",
    state: "failed",
    turnId: turn.id,
  });
  return turn.id;
});

it.effect(
  "retries a turn in a fork that stops before it and ends with its prompt",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;

      const minted = yield* preview(context, {
        rerun: {},
        turnId: context.turns[2],
      });
      const forked = yield* confirmed(context, confirmation(minted));

      expect(minted.rerun).toEqual({});
      expect(forked.session.labels).toEqual({
        ["fork-of"]: context.session.id,
        ["fork-path"]: "context-handoff",
        ["fork-rerun"]: "retry",
        ["fork-turn"]: context.turns[2],
      });
      expect(forked.handoff).toContain("Answer to ask two");
      expect(forked.handoff).not.toContain("Answer to ask three");
      expect(forked.handoff?.endsWith("User:\nask three")).toBe(true);
      const { database } = context.services;
      yield* startedSession(database, forked.session, "rerun");
      expect(yield* sentText(database, forked.session.id, "other")).toBe(
        "other",
      );
    }),
);

it.effect(
  "edits a turn in a fork that ends with the edited prompt, and a first turn alone is the prompt",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;

      const edited = yield* confirmed(
        context,
        confirmation(
          yield* preview(context, {
            rerun: { text: "ask two, edited" },
            turnId: context.turns[1],
          }),
        ),
      );
      const first = yield* confirmed(
        context,
        confirmation(
          yield* preview(context, {
            commandId: "command_fork_first",
            rerun: { text: "ask one, edited" },
            turnId: context.turns[0],
          }),
        ),
      );

      expect(edited.handoff).toContain("Answer to ask one");
      expect(edited.handoff).not.toContain("Answer to ask two");
      expect(edited.handoff?.endsWith("User:\nask two, edited")).toBe(true);
      expect(edited.session.labels?.["fork-rerun"]).toMatch(
        /^edit:[a-f0-9]{16}$/u,
      );
      expect(first.handoff).toBe("ask one, edited");
    }),
);

it.effect("retries a failed turn, which a plain fork cannot stop at", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const failed = yield* failedTurn(
      context.services.database,
      context.session.id,
      "ask four",
    );
    const { session } = yield* context.services.database.showSession(
      context.session.id,
    );
    const moved = { ...context, session };

    const plain = yield* Effect.flip(preview(moved, { turnId: failed }));
    const retried = yield* confirmed(
      moved,
      confirmation(
        yield* preview(moved, {
          commandId: "command_retry",
          rerun: {},
          turnId: failed,
        }),
      ),
    );

    expect(plain.code).toBe("resource_not_found");
    expect(retried.handoff).toContain("Answer to ask three");
    expect(retried.handoff?.endsWith("User:\nask four")).toBe(true);
  }),
);

it.effect(
  "refuses a confirmation whose rerun differs from its preview, creating nothing",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const retry = confirmation(
        yield* preview(context, { rerun: {}, turnId: context.turns[1] }),
      );

      const refused = yield* Effect.flip(
        confirm(context, { ...retry, rerun: { text: "other text" } }),
      );

      expect(refused).toMatchObject({
        code: "storage_conflict",
        message:
          "The fork confirmation no longer matches its preview or has expired.",
      });
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect(
  "refuses to rerun a turn that sent files, which its handoff cannot carry",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const png = Buffer.from("89504e470d0a1a0a010203", "hex");
      const withFile = yield* completedTurn(
        context.services.database,
        context.session.id,
        {
          attachments: [
            {
              data: png.toString("base64"),
              mediaType: "image/png",
              name: "a.png",
            },
          ],
          text: "look at this",
        },
      );

      const refused = yield* Effect.flip(
        preview(context, { rerun: {}, turnId: withFile }),
      );

      expect(refused.code).toBe("command_not_implemented");
      expect(refused.message).toContain("files");
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect(
  "refuses at the preview to reuse an edit's command ID for other text",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const edit = (text: string) =>
        preview(context, { rerun: { text }, turnId: context.turns[1] });
      yield* confirmed(context, confirmation(yield* edit("first text")));

      const refused = yield* Effect.flip(edit("second text"));

      expect(refused.code).toBe("storage_conflict");
      expect(yield* sessionCount(context)).toBe(2);
    }),
);

it.effect(
  "replays a confirmed fork after its preview expires and more turns",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const parameters = confirmation(
        yield* preview(context, { turnId: context.turns[1] }),
      );
      const first = yield* confirmed(context, parameters);
      yield* completedTurn(
        context.services.database,
        context.session.id,
        "ask four",
      );
      yield* TestClock.adjust("31 seconds");

      const retried = yield* confirmed(context, parameters);

      const { database } = context.services;
      yield* startedSession(database, first.session, "fork");
      const message = yield* sentText(database, first.session.id, "next");

      expect(retried).toMatchObject({
        delivery: "duplicate",
        receipt: { receiptId: first.receipt.receiptId },
      });
      expect(retried.session.id).toBe(first.session.id);
      expect(yield* sessionCount(context)).toBe(2);
      expect(message).toContain("Answer to ask two");
      expect(message).not.toContain("ask three");
      expect(message).not.toContain("ask four");
    }),
);

it.effect("refuses a fork at a turn the Session lacks, creating nothing", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const absent = { turnId: "turn_absent" };
    const forged = {
      commandId: "command_fork",
      expectedRevision: context.session.revision,
      inputDigest: "0".repeat(64),
      proof: "A".repeat(43),
      sessionId: context.session.id,
      turnId: "turn_absent",
      validUntil: "2026-11-19T10:00:30.000Z",
    };

    const refusals = [
      yield* Effect.flip(preview(context, absent)),
      yield* Effect.flip(
        preview({
          ...context,
          session: { ...context.session, id: "session_none" },
        }),
      ),
      yield* Effect.flip(confirm(context, forged)),
    ];

    expect(refusals.map(({ code }) => code)).toEqual([
      "resource_not_found",
      "resource_not_found",
      "storage_conflict",
    ]);
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect(
  "refuses a fork at a completed turn of another Session, creating nothing",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { database } = context.services;
      const other = yield* confirmed(
        context,
        confirmation(yield* preview(context, { turnId: context.turns[0] })),
      );
      yield* startedSession(database, other.session, "other");
      const foreign = yield* completedTurn(
        database,
        other.session.id,
        "other ask",
      );

      const refused = yield* Effect.flip(
        preview(context, {
          commandId: "command_fork_foreign",
          turnId: foreign,
        }),
      );

      expect(refused).toMatchObject({
        code: "resource_not_found",
        message: "The Session has no completed turn with that ID.",
      });
      expect(yield* sessionCount(context)).toBe(2);
    }),
);

it.effect(
  "refuses a confirmation that is not what this Node's preview minted",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const minted = confirmation(
        yield* preview(context, { turnId: context.turns[1] }),
      );
      const forged = [
        { ...minted, proof: "A".repeat(43) },
        { ...minted, inputDigest: "0".repeat(64) },
        { ...minted, turnId: context.turns[0] ?? "" },
        { ...minted, validUntil: "2026-11-19T11:00:00.000Z" },
        { ...minted, commandId: "command_other" },
      ];
      const switchMinted = yield* executeSessionRequest(context.services, {
        method: "session.switch.preview",
        parameters: {
          commandId: "command_fork",
          sessionId: context.session.id,
          target: { model: "model-b" },
        },
      });
      if (switchMinted.method !== "session.switch.preview")
        return yield* Effect.die("A preview was expected.");

      const refused = yield* Effect.forEach(
        [
          ...forged,
          {
            ...minted,
            inputDigest: switchMinted.inputDigest,
            proof: switchMinted.proof,
            validUntil: switchMinted.validUntil,
          },
        ],
        (parameters) => Effect.flip(confirm(context, parameters)),
      );

      expect(refused.map(({ code }) => code)).toEqual(
        Array.from({ length: forged.length + 1 }, () => "storage_conflict"),
      );
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect("refuses an expired preview and creates nothing", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const parameters = confirmation(yield* preview(context));
    yield* TestClock.adjust("31 seconds");

    const refused = yield* Effect.flip(confirm(context, parameters));

    expect(refused).toMatchObject({
      code: "storage_conflict",
      message:
        "The fork confirmation no longer matches its preview or has expired.",
    });
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect("refuses a confirmation after the Session moved on", () =>
  Effect.gen(function* () {
    const context = yield* fixture;
    const parameters = confirmation(yield* preview(context));
    yield* completedTurn(
      context.services.database,
      context.session.id,
      "ask four",
    );

    const refused = yield* Effect.flip(confirm(context, parameters));

    expect(refused).toMatchObject({
      code: "storage_conflict",
      message: "The Session changed since the fork preview.",
      retryable: true,
    });
    expect(yield* sessionCount(context)).toBe(1);
  }),
);

it.effect(
  "refuses the Session's new revision under the old preview's proof, by the digest",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const parameters = confirmation(yield* preview(context));
      yield* completedTurn(
        context.services.database,
        context.session.id,
        "ask four",
      );
      const { session: moved } = yield* context.services.database.showSession(
        context.session.id,
      );
      expect(moved.revision).not.toBe(parameters.expectedRevision);

      // The revision is current, so the compare-and-set alone would let it through.
      const refused = yield* Effect.flip(
        confirm(context, { ...parameters, expectedRevision: moved.revision }),
      );

      expect(refused).toMatchObject({
        code: "storage_conflict",
        message:
          "The fork confirmation no longer matches its preview or has expired.",
        retryable: false,
      });
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect(
  "refuses at the preview to reuse a command ID for a fork at another turn",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      yield* confirmed(
        context,
        confirmation(yield* preview(context, { turnId: context.turns[0] })),
      );

      const refused = yield* Effect.flip(
        preview(context, { turnId: context.turns[1] }),
      );

      expect(refused.code).toBe("storage_conflict");
      expect(yield* sessionCount(context)).toBe(2);
    }),
);

/** A Node whose one active Session, the source, fills its limit. */
const fullNode = fixture.pipe(
  Effect.provideService(CurrentNodeSettings, {
    ...defaultNodeSettings,
    maxActiveSessions: 1,
  }),
);

it.effect(
  "refuses a fork or switch the Node has no room to start, creating nothing on any retry",
  () =>
    Effect.gen(function* () {
      const context = yield* fullNode;
      const switchPreview = executeSessionRequest(context.services, {
        method: "session.switch.preview",
        parameters: {
          commandId: "command_switch",
          sessionId: context.session.id,
          target: { model: "model-b" },
        },
      });

      const refusals = [
        yield* Effect.flip(preview(context)),
        yield* Effect.flip(preview(context, { commandId: "command_retry" })),
        yield* Effect.flip(switchPreview),
      ];

      expect(refusals.map(({ code, message }) => [code, message])).toEqual(
        Array.from({ length: 3 }, () => [
          "saturated",
          "The active session capacity is exhausted.",
        ]),
      );
      expect(yield* sessionCount(context)).toBe(1);
    }),
);

it.effect(
  "refuses a confirmation once the Node filled up after the preview, creating nothing, and a retry of a created fork still replays",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { database } = context.services;
      const minted = confirmation(yield* preview(context));
      const fillerParameters = confirmation(
        yield* preview(context, { commandId: "command_filler" }),
      );
      const filler = yield* confirmed(context, fillerParameters);
      const full = {
        ...context,
        services: {
          ...context.services,
          database: {
            ...database,
            requireSuccessorStart: () =>
              Effect.fail(
                makeNodeRuntimeError(
                  "saturated",
                  "The active session capacity is exhausted.",
                  true,
                ),
              ),
          },
        },
      };

      const refused = yield* Effect.flip(confirm(full, minted));
      const previewedAgain = yield* preview(full, {
        commandId: "command_filler",
      });
      const replayed = yield* confirmed(full, fillerParameters);

      expect(refused.code).toBe("saturated");
      expect(previewedAgain.commandId).toBe("command_filler");
      expect(replayed.session.id).toBe(filler.session.id);
      expect(yield* sessionCount(context)).toBe(2);
    }),
);

/** A successor's first message as its turn carries it, and the title it leaves, as the successor's creation set it. */
const firstMessage = Effect.fn("firstMessage")(function* (
  database: NodeDatabaseResource,
  successor: {
    readonly session: { readonly id: string; readonly revision: string };
  },
  label: string,
) {
  yield* startedSession(database, successor.session, label);
  const text = yield* sentText(
    database,
    successor.session.id,
    `first message ${label}`,
  );
  const { title } = (yield* database.showSession(successor.session.id)).session;
  return { text, title };
});

it.effect(
  "titles a fork or switch after its source at its creation, which a later rename or first message leaves as it is, and a retry still replays",
  () =>
    Effect.gen(function* () {
      const context = yield* fixture;
      const { database } = context.services;
      const forkParameters = confirmation(yield* preview(context));
      const forked = yield* confirmed(context, forkParameters);
      const switched = yield* executeSessionRequest(context.services, {
        method: "session.switch.preview",
        parameters: {
          commandId: "command_switch",
          sessionId: context.session.id,
          target: { model: "model-b" },
        },
      }).pipe(
        Effect.flatMap((minted) =>
          minted.method === "session.switch.preview"
            ? executeSessionRequest(context.services, {
                method: "session.switch.confirm",
                parameters: {
                  commandId: minted.commandId,
                  expectedRevision: minted.expectedRevision,
                  inputDigest: minted.inputDigest,
                  proof: minted.proof,
                  sessionId: minted.sessionId,
                  target: minted.target,
                  validUntil: minted.validUntil,
                },
              })
            : Effect.die("A preview was expected."),
        ),
      );
      if (switched.method !== "session.switch.confirm")
        return yield* Effect.die("A switch was expected.");
      const { session: source } = yield* database.showSession(
        context.session.id,
      );
      yield* executeSessionRequest(context.services, {
        method: "session.rename",
        parameters: {
          commandId: "command_rename",
          expectedRevision: source.revision,
          sessionId: source.id,
          title: "ask renamed",
        },
      });

      const replayed = yield* confirmed(context, forkParameters);

      expect(forked.session.title).toBe("ask one (fork)");
      expect(switched.session.title).toBe("ask one");
      expect(replayed.session.id).toBe(forked.session.id);
      const fromFork = yield* firstMessage(database, forked, "fork");
      const fromSwitch = yield* firstMessage(database, switched, "switch");
      expect(fromFork.title).toBe("ask one (fork)");
      expect(fromSwitch.title).toBe("ask one");
      expect(fromSwitch.text).toContain("Answer to ask three");
      expect(fromSwitch.text.endsWith("User:\nfirst message switch")).toBe(
        true,
      );
    }),
);
