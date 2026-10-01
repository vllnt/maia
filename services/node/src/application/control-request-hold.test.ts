import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import {
  holdListResultSchema,
  holdPlaceConfirmResultSchema,
  holdPlacePreviewResultSchema,
  holdReleaseConfirmResultSchema,
  holdReleasePreviewResultSchema,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { RepositoryInspector } from "../project-workspace/repository/inspector.js";
import { projectWorkspaceRequestDigest } from "../project-workspace/storage/request-digest.js";
import {
  NodeDatabase,
  type NodeDatabaseResource,
} from "../storage/node-database.js";

import { executeLocalControlRequest } from "./control-request.js";

const inaccessible = (): never => {
  throw new Error("Hold dispatch touched an unrelated runtime service.");
};

/** Session admission reads the runtime identity; every other service stays out of reach. */
const controlServices = (
  database: NodeDatabaseResource,
  root: string,
): Parameters<typeof executeLocalControlRequest>[0] => ({
  get codex(): never {
    return inaccessible();
  },
  database,
  get execution(): never {
    return inaccessible();
  },
  get installedHarnesses(): never {
    return inaccessible();
  },
  maiaVersion: "0.0.0-test",
  get monitor(): never {
    return inaccessible();
  },
  profile: "test",
  runtimeDirectory: root,
  get terminal(): never {
    return inaccessible();
  },
});

const registerProject = (database: NodeDatabaseResource) => {
  const parameters = {
    commandId: "command_hold_project",
    expectedRevision: "0" as const,
    name: "Held",
    rootPath: "/repositories/held",
  };
  return database.registerProject({
    actorId: "actor_local_user",
    inspected: {
      branch: "main",
      dirty: false,
      gitCommonDirectory: "/repositories/held/.git",
      gitCommonDirectoryIdentity: { device: 1n, inode: 2n },
      headRevision: "d".repeat(40),
      rootIdentity: { device: 1n, inode: 1n },
      rootPath: parameters.rootPath,
    },
    parameters,
    requestDigest: projectWorkspaceRequestDigest({
      method: "project.register",
      parameters,
    }),
    verifyRepositoryIdentity: Effect.void,
  });
};

const fixture = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-hold-dispatch-"))),
    (path) =>
      Effect.sync(() => {
        rmSync(path, { force: true, recursive: true });
      }),
  );
  const store = yield* NodeDatabase;
  const database = yield* Effect.acquireRelease(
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
  const registered = yield* registerProject(database);
  const services = controlServices(database, root);
  const dispatch = (
    request: Parameters<typeof executeLocalControlRequest>[1],
  ) =>
    executeLocalControlRequest(services, request, "correlation_hold").pipe(
      Effect.provideService(
        RepositoryInspector,
        RepositoryInspector.of({
          inspect: () => Effect.die("Holds must not inspect Git."),
          revalidate: () => Effect.void,
        }),
      ),
    );
  return {
    dispatch,
    projectId: registered.project.id,
    workspaceId: registered.workspace.id,
  };
}).pipe(Effect.provide(NodeDatabase.layer));

it.effect(
  "dispatches all five hold operations with receipts, admission rejection, release and exact replay",
  () =>
    Effect.gen(function* () {
      const { dispatch, projectId, workspaceId } = yield* fixture;
      const target = { id: projectId, kind: "project" } as const;
      const preview = holdPlacePreviewResultSchema.parse(
        yield* dispatch({
          method: "hold.place.preview",
          parameters: {
            commandId: "command_hold",
            reason: " Credential leak ",
            running: "stop",
            targets: [target],
          },
        }),
      );
      expect(preview).toMatchObject({
        reason: "Credential leak",
        sessions: [],
      });
      const confirmRequest = {
        method: "hold.place.confirm",
        parameters: {
          commandId: preview.commandId,
          inputDigest: preview.inputDigest,
          proof: preview.proof,
          reason: preview.reason,
          running: preview.running,
          targets: preview.targets,
        },
      } as const;
      const placed = holdPlaceConfirmResultSchema.parse(
        yield* dispatch(confirmRequest),
      );
      expect(placed).toMatchObject({
        delivery: "new",
        hold: { id: preview.holdId, state: "active" },
        stoppedSessionIds: [],
      });
      const createRequest = {
        method: "session.create",
        parameters: {
          commandId: "command_session_held",
          expectedRevision: "0",
          workspaceId,
        },
      } as const;
      const rejected = yield* Effect.flip(dispatch(createRequest));
      expect(rejected).toMatchObject({ code: "held", retryable: false });
      expect(rejected.message).toContain(preview.holdId);
      expect(
        holdListResultSchema
          .parse(
            yield* dispatch({
              method: "hold.list",
              parameters: { limit: 10, state: "active" },
            }),
          )
          .items.map((hold) => hold.id),
      ).toEqual([preview.holdId]);
      expect(
        yield* dispatch({
          method: "receipt.get",
          parameters: { commandId: preview.commandId },
        }),
      ).toMatchObject({
        receipt: { method: "hold.place.confirm", target: { type: "hold" } },
      });

      const release = holdReleasePreviewResultSchema.parse(
        yield* dispatch({
          method: "hold.release.preview",
          parameters: {
            commandId: "command_release",
            expectedRevision: "1",
            holdId: preview.holdId,
          },
        }),
      );
      const releaseRequest = {
        method: "hold.release.confirm",
        parameters: {
          commandId: release.commandId,
          expectedRevision: release.expectedRevision,
          holdId: release.holdId,
          inputDigest: release.inputDigest,
          proof: release.proof,
        },
      } as const;
      const released = holdReleaseConfirmResultSchema.parse(
        yield* dispatch(releaseRequest),
      );
      expect(released.hold).toMatchObject({ revision: "2", state: "released" });
      expect(yield* dispatch(createRequest)).toMatchObject({
        delivery: "new",
        method: "session.create",
      });

      yield* TestClock.adjust("31 seconds");
      expect(yield* dispatch(confirmRequest)).toEqual({
        ...placed,
        delivery: "duplicate",
      });
      expect(yield* dispatch(releaseRequest)).toEqual({
        ...released,
        delivery: "duplicate",
      });
      expect(JSON.stringify(placed)).not.toContain(preview.proof);
    }),
);
