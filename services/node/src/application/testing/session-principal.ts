import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  type LocalNodeRequestPayload,
  MAIA_PROTOCOL_VERSION,
} from "@maiaos/protocol";
import { Effect, Exit, Scope } from "effect";

import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  NodeDatabase,
  type NodeDatabaseResource,
} from "../../storage/database/index.js";
import type { ControlServices } from "../control-request.js";
import { sendingTurnServices } from "../feature-handlers.js";

import {
  type Credentials,
  fixtureAccess,
  makeTestLeases,
  operatorHelpers,
  sessionExecutor,
} from "./session-principal-access.js";
import {
  type FixtureOptions,
  inspector,
  makeFakeServices,
  registerProject,
} from "./session-principal-fakes.js";
export {
  type FixtureGithub,
  registerOtherProject,
  registerOtherWorkspace,
} from "./session-principal-fakes.js";

const acquireDatabase = (root: string) =>
  Effect.gen(function* () {
    const store = yield* NodeDatabase;
    return yield* Effect.acquireRelease(
      store.acquire({
        connectionDescriptorPath: join(root, "connection.json"),
        credentialPath: join(root, "auth.token"),
        databasePath: join(root, "maia.sqlite"),
        endpointAddress: join(root, "node.sock"),
        lockPath: join(root, "instance.lock"),
        observabilityPath: join(root, "events.ndjson"),
        profile: "test",
        runtimeDirectory: root,
        stateDirectory: root,
        transport: "unix",
      }),
      (value) => value.release.pipe(Effect.orDie),
    );
  });

const acquireRoot = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-s18-"))),
  (path) =>
    Effect.sync(() => {
      rmSync(path, { force: true, recursive: true });
    }),
);

const acquireRaw = (root: string) =>
  Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(join(root, "maia.sqlite"))),
    (value) =>
      Effect.sync(() => {
        value.close();
      }),
  );

type HelperInput = {
  readonly active: Set<string>;
  readonly credentials: Credentials;
  readonly execute: ReturnType<typeof sessionExecutor>;
  readonly raw: DatabaseSync;
};

const asSession =
  (input: HelperInput) =>
  (credential: Uint8Array, payload: LocalNodeRequestPayload) =>
    input
      .execute(
        {
          kind: "request",
          messageId: `request_s18_${randomBytes(8).toString("hex")}`,
          payload,
          protocolVersion: MAIA_PROTOCOL_VERSION,
        },
        Buffer.from(credential),
      )
      .pipe(Effect.map((outcome) => outcome.response.payload));

const sessionHelpers = (input: HelperInput) => ({
  asSession: asSession(input),
  /** Lets the Session's credential resolve, for a Session a real start already moved to `running`. */
  hold: (sessionId: string) => {
    input.active.add(sessionId);
  },
  /** A launch in its own scope; `end` closes it as the runtime's end would. */
  launch: (sessionId: string) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const launched = yield* input.credentials
        .launchCredential(sessionId)
        .pipe(Scope.provide(scope));
      return {
        credential: Buffer.from(
          readFileSync(launched.credentialFile, "utf8").trim(),
          "base64url",
        ),
        credentialFile: launched.credentialFile,
        end: Scope.close(scope, Exit.void),
      };
    }),
  run: (sessionId: string) => {
    input.active.add(sessionId);
    input.raw
      .prepare(
        "UPDATE sessions SET state = 'running', revision = revision + 1 WHERE session_id = ?",
      )
      .run(sessionId);
  },
});

/** A second Node database over a copy of the file taken now, in the caller's scope. */
const restartFrom = (raw: DatabaseSync, root: string) =>
  Effect.gen(function* () {
    const copy = join(root, "restarted");
    yield* Effect.sync(() => {
      mkdirSync(copy);
      raw.exec(`VACUUM INTO '${join(copy, "maia.sqlite")}'`);
    });
    return yield* acquireDatabase(copy);
  }).pipe(Effect.provide(NodeDatabase.layer));

const acquirePrincipalContext = Effect.gen(function* () {
  const root = yield* acquireRoot;
  const database = yield* acquireDatabase(root);
  const raw = yield* acquireRaw(root);
  const registered = yield* registerProject(database);
  const portLeases = yield* makeTestLeases(database);
  return {
    database,
    portLeases,
    projectId: registered.project.id,
    raw,
    root,
    workspaceId: registered.workspace.id,
  };
});

const fixtureTurnServices =
  (servicesOn: (database: NodeDatabaseResource) => ControlServices) =>
  (database: NodeDatabaseResource) =>
    sendingTurnServices(servicesOn(database)).pipe(
      Effect.provideService(RepositoryInspector, inspector),
    );

/**
 * A real Node database, credentials and lease service, with the operator's
 * control dispatch and the Session executor the Node API uses. `run` moves
 * a Session to `running` the way its launch would, on a second connection.
 * `executors` records the Sessions the fake vendor runtime launched (with
 * their role and injected Skills), stopped and woke; each launch reports
 * `executableVersion`. `restart` opens a second Node database over a copy of
 * this one's file, as the Node reads it after a restart.
 */
export const sessionPrincipalFixtureWithHeadroom = (
  headroom: Effect.Effect<void, NodeRuntimeError>,
  options: FixtureOptions = {},
) =>
  Effect.gen(function* () {
    const context = yield* acquirePrincipalContext;
    const { database, projectId, raw, root } = context;
    const { executors, secrets, services, servicesOn, worktrees } =
      makeFakeServices({
        ...context,
        ...options,
        headroom,
      });
    const access = yield* fixtureAccess(database, root, secrets);
    const execute = sessionExecutor({ ...context, ...access, services });
    return {
      ...sessionHelpers({ ...access, execute, raw }),
      ...operatorHelpers(database, services, projectId),
      ...context,
      credentials: access.credentials,
      executors,
      restart: restartFrom(raw, root),
      secretHttp: access.secretHttp,
      secrets,
      sessionExecutor: execute,
      turnsOn: fixtureTurnServices(servicesOn),
      worktrees,
    };
  }).pipe(Effect.provide(NodeDatabase.layer));

export const sessionPrincipalFixture = sessionPrincipalFixtureWithHeadroom(
  Effect.void,
);
