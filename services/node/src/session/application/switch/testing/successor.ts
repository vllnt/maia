import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";

import type { ExecutorRuntimeService } from "../../../../harness/conversation/index.js";
import { makeExecutorRegistry } from "../../../../harness/registry/index.js";
import { RepositoryInspector } from "../../../../project-workspace/repository/index.js";
import { grantConnectionToProject } from "../../../../testing/connection-access.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../../../testing/fake-runtimes/index.js";
import { executeSessionRequest } from "../../../index.js";

import {
  actorId,
  openDatabase,
  projectId,
  startedAt,
  temporaryRoot,
  type TestDatabase,
} from "./node-database.js";

export const noTurns = "test-bare";

const runtime: ExecutorRuntimeService = {
  activateSession: () => Effect.void,
  interruptRunningTurn: () => Effect.die("A switch never interrupts."),
  observeSessions: Effect.succeed([]),
  steerRunningTurn: steerUnsupported,
  stopSession: () => Effect.succeed(true),
  wakeSession: () => Effect.void,
};
const registry = makeExecutorRegistry([
  testRegistration(EXECUTOR_IDS.codex, runtime),
  testRegistration(EXECUTOR_IDS.claudeCode, runtime),
  testRegistration(noTurns, runtime, {}),
]);
const inspector = RepositoryInspector.of({
  inspect: () => Effect.die("unexpected inspection"),
  revalidate: () => Effect.die("unexpected revalidation"),
});

const account = Effect.fn("account")(function* (
  database: TestDatabase,
  name: string,
  executor: typeof EXECUTOR_IDS.claudeCode | typeof EXECUTOR_IDS.codex,
) {
  const created = yield* database.executeConnectionRequest(actorId, {
    method: "connection.create",
    parameters: {
      commandId: `command_${name}`,
      configRootKind: "maia-managed",
      executor,
      maxConcurrentSessions: 4,
      name,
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

const nodeServices = (database: TestDatabase, root: string) =>
  Effect.gen(function* () {
    return {
      adoptionGuard: () => Effect.void,
      database,
      executors: yield* registry,
      inspector,
      runtime: { maiaVersion: "0.0.0", runtimeDirectory: root },
    };
  });

const createSource = (
  services: Effect.Success<ReturnType<typeof nodeServices>>,
  connectionId: string,
) =>
  Effect.gen(function* () {
    const created = yield* executeSessionRequest(services, {
      method: "session.create",
      parameters: {
        commandId: "command_source",
        connectionId,
        expectedRevision: "0",
        workspaceId: "workspace_01",
      },
    });
    if (created.method !== "session.create")
      return yield* Effect.die("A create result was expected.");
    return created.session;
  });

/** One Node with two accounts of the first executor and one of the second, and a Session on the first account. */
export const fixture = Effect.gen(function* () {
  yield* TestClock.setTime(startedAt);
  const root = yield* temporaryRoot("maia-switch-");
  const database = yield* openDatabase(root);
  const first = yield* account(database, "team-a", EXECUTOR_IDS.codex);
  const second = yield* account(database, "team-b", EXECUTOR_IDS.codex);
  const other = yield* account(database, "team-c", EXECUTOR_IDS.claudeCode);
  const services = yield* nodeServices(database, root);
  const source = yield* createSource(services, first);
  return { first, other, second, services, source };
});

type Fixture = Effect.Success<typeof fixture>;
export type Target = {
  readonly connectionId?: string;
  readonly executor?: string;
  readonly model?: string;
};

/** Previews a successor switch of the fixture's Session and returns the minted preview. */
export const preview = Effect.fn("preview")(function* (
  { services, source }: Fixture,
  target: Target,
  commandId = "command_switch",
) {
  const result = yield* executeSessionRequest(services, {
    method: "session.switch.preview",
    parameters: { commandId, sessionId: source.id, target },
  });
  if (result.method !== "session.switch.preview")
    return yield* Effect.die("A preview was expected.");
  return result;
});

type Preview = Effect.Success<ReturnType<typeof preview>>;

/** The confirmation parameters that a minted preview binds. */
export const confirmation = (minted: Preview) => ({
  commandId: minted.commandId,
  expectedRevision: minted.expectedRevision,
  inputDigest: minted.inputDigest,
  proof: minted.proof,
  sessionId: minted.sessionId,
  target: minted.target,
  validUntil: minted.validUntil,
});

/** Sends a confirmation as is, so a refusal stays on the error channel. */
export const confirm = (
  { services }: Fixture,
  parameters: ReturnType<typeof confirmation>,
) =>
  executeSessionRequest(services, {
    method: "session.switch.confirm",
    parameters,
  });

/** Confirms a switch and narrows the result to its confirm shape. */
export const confirmed = Effect.fn("confirmed")(function* (
  context: Fixture,
  parameters: ReturnType<typeof confirmation>,
) {
  const result = yield* confirm(context, parameters);
  if (result.method !== "session.switch.confirm")
    return yield* Effect.die("A confirm result was expected.");
  return result;
});

/** The number of Sessions the Node lists. */
export const sessionCount = ({ services }: Fixture) =>
  services.database
    .listSessions({})
    .pipe(Effect.map((listed) => listed.items.length));
