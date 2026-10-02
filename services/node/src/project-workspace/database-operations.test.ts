import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { expect } from "vitest";

import { makeNodeRuntimeError } from "../runtime/errors.js";
import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../storage/schema/migrations.js";

import { parseContainerResult } from "./container-contract.js";
import { makeProjectWorkspaceDatabaseOperations } from "./database-operations.js";
import { parseProjectMetadataResult } from "./project-metadata-contract.js";

const openOperations = Effect.gen(function* () {
  const database = yield* Effect.acquireRelease(
    Effect.sync(() => new DatabaseSync(":memory:")),
    (value) =>
      Effect.sync(() => {
        value.close();
      }),
  );
  yield* Effect.sync(() => {
    configureDatabase(database);
    applyMigrations(
      database,
      LATEST_SCHEMA_VERSION,
      "1970-01-01T00:00:00.000Z",
    );
  });
  return makeProjectWorkspaceDatabaseOperations(
    database,
    yield* Semaphore.make(1),
  );
});

const repositoryIdentity = { device: 1n, inode: 2n };

it.effect(
  "maps missing Project and Workspace reads to typed not-found failures",
  () =>
    Effect.gen(function* () {
      const operations = yield* openOperations;
      expect(
        yield* operations.listProjects({ afterCursor: "0", limit: 10 }),
      ).toEqual({
        items: [],
        method: "project.list",
      });
      const project = yield* Effect.flip(
        operations.showProject("project_missing"),
      );
      expect(project.code).toBe("resource_not_found");
      const workspace = yield* Effect.flip(
        operations.showWorkspace("workspace_missing"),
      );
      expect(workspace.code).toBe("resource_not_found");
    }).pipe(Effect.scoped),
);

it.effect(
  "returns container and Project metadata results that satisfy their owning contracts",
  () =>
    Effect.gen(function* () {
      const operations = yield* openOperations;
      const container = yield* operations.executeContainerRequest(
        "actor_local_user",
        {
          method: "container.create.preview",
          parameters: { commandId: "command_container", name: "Workspace" },
        },
      );
      expect(parseContainerResult(container)).toEqual(container);
      expect(() => parseProjectMetadataResult(container)).toThrow(
        "Expected a Project metadata result.",
      );
      if (container.method !== "container.create.preview")
        throw new Error("Unexpected container preview.");
      yield* operations.executeContainerRequest("actor_local_user", {
        method: "container.create.confirm",
        parameters: {
          commandId: container.commandId,
          inputDigest: container.inputDigest,
          name: container.name,
          proof: container.proof,
        },
      });
      const project = yield* operations.executeProjectMetadataRequest(
        "actor_local_user",
        {
          method: "project.create.preview",
          parameters: {
            commandId: "command_project",
            containerId: container.containerId,
            expectedContainerRevision: "1",
            name: "Project",
          },
        },
      );
      expect(parseProjectMetadataResult(project)).toEqual(project);
      expect(() => parseContainerResult(project)).toThrow(
        "Expected a container result.",
      );
    }).pipe(Effect.scoped),
);

it.effect("verifies repository authority before registering a Project", () =>
  Effect.gen(function* () {
    const operations = yield* openOperations;
    const denied = makeNodeRuntimeError(
      "repository_unavailable",
      "The repository identity changed.",
    );
    const failure = yield* Effect.flip(
      operations.registerProject({
        actorId: "actor_local_user",
        inspected: {
          branch: "main",
          dirty: false,
          gitCommonDirectory: "/repository/.git",
          gitCommonDirectoryIdentity: repositoryIdentity,
          headRevision: "0".repeat(40),
          rootIdentity: repositoryIdentity,
          rootPath: "/repository",
        },
        parameters: {
          commandId: "command_register",
          expectedRevision: "0",
          name: "Repository",
          rootPath: "/repository",
        },
        requestDigest: "0".repeat(64),
        verifyRepositoryIdentity: Effect.fail(denied),
      }),
    );
    expect(failure).toBe(denied);
    expect(
      yield* operations.listProjects({ afterCursor: "0", limit: 10 }),
    ).toMatchObject({
      items: [],
    });
  }).pipe(Effect.scoped),
);
