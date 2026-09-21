import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { RepositoryInspector } from "../project-workspace/repository/inspector.js";
import {
  NodeDatabase,
  type NodeDatabaseResource,
} from "../storage/node-database.js";

import { executeLocalControlRequest } from "./control-request.js";

const inaccessible = (): never => {
  throw new Error(
    "Project metadata dispatch touched an unrelated runtime service.",
  );
};

const controlServices = (
  database: NodeDatabaseResource,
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
  get maiaVersion(): never {
    return inaccessible();
  },
  get monitor(): never {
    return inaccessible();
  },
  profile: "test",
  get runtimeDirectory(): never {
    return inaccessible();
  },
  get terminal(): never {
    return inaccessible();
  },
});

const fixture = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "maia-project-dispatch-"))),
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
  const services = controlServices(database);
  const dispatch = (
    request: Parameters<typeof executeLocalControlRequest>[1],
  ) =>
    executeLocalControlRequest(
      services,
      request,
      "correlation_project_test",
    ).pipe(
      Effect.provideService(
        RepositoryInspector,
        RepositoryInspector.of({
          inspect: () => Effect.die("Metadata must not inspect Git."),
          revalidate: () => Effect.die("Metadata must not revalidate Git."),
        }),
      ),
    );
  const containerPreview = yield* dispatch({
    method: "container.create.preview",
    parameters: { commandId: "command_container", name: "Workspace" },
  });
  if (containerPreview.method !== "container.create.preview")
    throw new Error("Unexpected container preview.");
  yield* dispatch({
    method: "container.create.confirm",
    parameters: {
      commandId: containerPreview.commandId,
      inputDigest: containerPreview.inputDigest,
      name: containerPreview.name,
      proof: containerPreview.proof,
    },
  });
  const createRequest = {
    method: "project.create.preview",
    parameters: {
      commandId: "command_project",
      containerId: containerPreview.containerId,
      expectedContainerRevision: "1",
      name: " Project ",
    },
  } as const;
  const preview = yield* dispatch(createRequest);
  if (preview.method !== "project.create.preview")
    throw new Error("Unexpected Project preview.");
  const confirmRequest = {
    method: "project.create.confirm",
    parameters: {
      commandId: preview.commandId,
      containerId: preview.containerId,
      expectedContainerRevision: preview.expectedContainerRevision,
      inputDigest: preview.inputDigest,
      name: preview.name,
      proof: preview.proof,
    },
  } as const;
  return { confirmRequest, createRequest, database, dispatch, preview };
}).pipe(Effect.provide(NodeDatabase.layer));

it.effect(
  "dispatches all four Project metadata operations, durable reads and exact replay without a runtime",
  () =>
    Effect.gen(function* () {
      const { confirmRequest, database, dispatch, preview } = yield* fixture;
      expect(preview).toMatchObject({
        actorId: "actor_local_user",
        name: "Project",
      });
      expect(
        (yield* database.listProjects({ afterCursor: "0", limit: 10 })).items,
      ).toEqual([]);
      const created = yield* dispatch(confirmRequest);
      expect(created).toMatchObject({
        containerRevision: "2",
        delivery: "new",
        method: "project.create.confirm",
        project: { id: preview.projectId, name: "Project", revision: "1" },
      });
      const rename = yield* dispatch({
        method: "project.rename.preview",
        parameters: {
          commandId: "command_rename",
          containerId: preview.containerId,
          expectedRevision: "1",
          name: " Renamed ",
          projectId: preview.projectId,
        },
      });
      if (rename.method !== "project.rename.preview")
        throw new Error("Unexpected rename preview.");
      expect(rename).toMatchObject({
        actorId: "actor_local_user",
        name: "Renamed",
      });
      const renameRequest = {
        method: "project.rename.confirm",
        parameters: {
          commandId: rename.commandId,
          containerId: rename.containerId,
          expectedRevision: rename.expectedRevision,
          inputDigest: rename.inputDigest,
          name: rename.name,
          projectId: rename.projectId,
          proof: rename.proof,
        },
      } as const;
      const renamed = yield* dispatch(renameRequest);
      expect(renamed).toMatchObject({
        delivery: "new",
        method: "project.rename.confirm",
        project: { id: preview.projectId, name: "Renamed", revision: "2" },
      });
      expect(
        yield* dispatch({
          method: "project.show",
          parameters: { projectId: preview.projectId },
        }),
      ).toMatchObject({
        project: { name: "Renamed", revision: "2" },
        repositories: [],
      });
      yield* TestClock.adjust("31 seconds");
      expect(yield* dispatch(confirmRequest)).toEqual({
        ...created,
        delivery: "duplicate",
      });
      expect(yield* dispatch(renameRequest)).toEqual({
        ...renamed,
        delivery: "duplicate",
      });
      yield* Effect.forEach(
        [preview.commandId, rename.commandId],
        (commandId) =>
          Effect.gen(function* () {
            const receipt = yield* dispatch({
              method: "receipt.get",
              parameters: { commandId },
            });
            expect(receipt).toMatchObject({
              method: "receipt.get",
              receipt: { commandId },
            });
            expect(JSON.stringify(receipt)).not.toContain(preview.proof);
            expect(JSON.stringify(receipt)).not.toContain(rename.proof);
          }),
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "preserves storage denials for all four Project operations and leaves valid proofs usable",
  () =>
    Effect.gen(function* () {
      const { confirmRequest, createRequest, dispatch, preview } =
        yield* fixture;
      const stale = yield* dispatch({
        ...createRequest,
        parameters: {
          ...createRequest.parameters,
          commandId: "command_stale",
          expectedContainerRevision: "99",
        },
      }).pipe(Effect.flip);
      expect(stale.code).toBe("storage_conflict");
      const invalidCreate = yield* dispatch({
        ...confirmRequest,
        parameters: {
          ...confirmRequest.parameters,
          proof: "a".repeat(43),
        },
      }).pipe(Effect.flip);
      expect(invalidCreate.code).toBe("storage_conflict");
      const created = yield* dispatch(confirmRequest);
      expect(created).toMatchObject({
        delivery: "new",
        project: { revision: "1" },
      });
      const renameRequest = {
        method: "project.rename.preview",
        parameters: {
          commandId: "command_rename",
          containerId: preview.containerId,
          expectedRevision: "1",
          name: "Renamed",
          projectId: preview.projectId,
        },
      } as const;
      const missing = yield* dispatch({
        ...renameRequest,
        parameters: {
          ...renameRequest.parameters,
          projectId: "project_missing",
        },
      }).pipe(Effect.flip);
      expect(missing.code).toBe("resource_not_found");
      const rename = yield* dispatch(renameRequest);
      if (rename.method !== "project.rename.preview")
        throw new Error("Unexpected rename preview.");
      const confirmation = {
        method: "project.rename.confirm",
        parameters: {
          ...renameRequest.parameters,
          inputDigest: rename.inputDigest,
          proof: rename.proof,
        },
      } as const;
      const invalidRename = yield* dispatch({
        ...confirmation,
        parameters: {
          ...confirmation.parameters,
          name: "Unconfirmed name",
        },
      }).pipe(Effect.flip);
      expect(invalidRename.code).toBe("storage_conflict");
      expect(
        yield* dispatch({
          method: "project.show",
          parameters: { projectId: preview.projectId },
        }),
      ).toMatchObject({
        project: { name: "Project", revision: "1" },
      });
      expect(yield* dispatch(confirmation)).toMatchObject({
        delivery: "new",
        project: { name: "Renamed", revision: "2" },
      });
    }).pipe(Effect.scoped),
);
