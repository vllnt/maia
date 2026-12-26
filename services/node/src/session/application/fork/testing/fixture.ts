import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EXECUTOR_IDS, type TurnAttachmentUpload } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";

import type { ExecutorRuntimeService } from "../../../../harness/conversation/index.js";
import { makeExecutorRegistry } from "../../../../harness/registry/index.js";
import { RepositoryInspector } from "../../../../project-workspace/repository/index.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../../../storage/database/index.js";
import { LATEST_SCHEMA_VERSION } from "../../../../storage/schema/index.js";
import { grantConnectionToProject } from "../../../../testing/access/index.js";
import {
  makeMigratedTestDatabaseFile,
  seedSessionTestPrimaryCheckout,
  seedSessionTestWorkspace,
  sessionTestRecordedAt,
} from "../../../../testing/database/index.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../../../testing/fake-runtimes/index.js";
import { sessionStartRequestDigest } from "../../../storage/record/index.js";
import { turnSendRequestDigest } from "../../../turn/storage/index.js";
import { executeSessionRequest } from "../../index.js";

export const actorId = "actor_local_user";
export const projectId = "project_01";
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

const profilePaths = (root: string) => ({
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
});

const seedDatabase = (databasePath: string, root: string) =>
  Effect.sync(() => {
    const seeded = makeMigratedTestDatabaseFile(
      databasePath,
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

const openDatabase = (root: string) =>
  Effect.gen(function* () {
    const paths = profilePaths(root);
    yield* seedDatabase(paths.databasePath, root);
    return yield* Effect.acquireRelease(
      nodeDatabaseInternals.acquireAtVersion(paths, LATEST_SCHEMA_VERSION),
      (database) => database.release.pipe(Effect.orDie),
    );
  });

type TurnInput =
  | string
  | {
      readonly attachments?: readonly TurnAttachmentUpload[];
      readonly commandId?: string;
      readonly text: string;
    };

const turnParts = (input: TurnInput) =>
  typeof input === "string"
    ? { attachments: undefined, commandId: undefined, text: input }
    : input;

/** Queues a turn on a started Session and starts it running, so it can complete. */
const runningTurn = Effect.fn("runningTurn")(function* (
  database: NodeDatabaseResource,
  sessionId: string,
  input: TurnInput,
) {
  const { attachments, commandId, text } = turnParts(input);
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
  return { text, turnId: turn.id };
});

/** Runs a turn to completion on a started Session, so a fork can stop at it. */
export const completedTurn = Effect.fn("completedTurn")(function* (
  database: NodeDatabaseResource,
  sessionId: string,
  input: TurnInput,
) {
  const { text, turnId } = yield* runningTurn(database, sessionId, input);
  yield* database.completeTurn({ responseText: `Answer to ${text}`, turnId });
  return turnId;
});

/** Starts a created Session and activates it, so it can run turns. */
export const startedSession = Effect.fn("startedSession")(function* (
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

const createAccount = Effect.fn("createAccount")(function* (
  database: NodeDatabaseResource,
) {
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
  return connectionId;
});

const completedSource = Effect.fn("completedSource")(function* (
  database: NodeDatabaseResource,
  services: Parameters<typeof executeSessionRequest>[0],
  connectionId: string,
) {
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
  return { session, turns };
});

/** One Node with an account and a started Session that has completed three turns. */
export const fixture = Effect.gen(function* () {
  yield* TestClock.setTime(startedAt);
  const root = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "maia-fork-"))),
    (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
  );
  const database = yield* openDatabase(root);
  const connectionId = yield* createAccount(database);
  const services = {
    adoptionGuard: () => Effect.void,
    database,
    executors: yield* registry,
    inspector,
    runtime: { maiaVersion: "0.0.0", runtimeDirectory: root },
  };
  const { session, turns } = yield* completedSource(
    database,
    services,
    connectionId,
  );
  return { connectionId, services, session, turns };
});

export type Fixture = Effect.Success<typeof fixture>;

/** Queues a message, or a declared command line, on a started Session and returns the text its turn carries. */
export const sentText = Effect.fn("sentText")(function* (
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

export const preview = Effect.fn("preview")(function* (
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

export const confirmation = (minted: Preview) => ({
  commandId: minted.commandId,
  expectedRevision: minted.expectedRevision,
  inputDigest: minted.inputDigest,
  proof: minted.proof,
  ...(minted.rerun === undefined ? {} : { rerun: minted.rerun }),
  sessionId: minted.sessionId,
  turnId: minted.turnId,
  validUntil: minted.validUntil,
});

export const confirm = (
  { services }: Fixture,
  parameters: ReturnType<typeof confirmation>,
) =>
  executeSessionRequest(services, {
    method: "session.fork.confirm",
    parameters,
  });

export const confirmed = Effect.fn("confirmed")(function* (
  context: Fixture,
  parameters: ReturnType<typeof confirmation>,
) {
  const result = yield* confirm(context, parameters);
  if (result.method !== "session.fork.confirm")
    return yield* Effect.die("A confirm result was expected.");
  return result;
});

export const sessionCount = ({ services }: Fixture) =>
  services.database
    .listSessions({})
    .pipe(Effect.map((listed) => listed.items.length));
