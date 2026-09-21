import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/migrations.js";
import { makeProjectWorkspaceDatabaseOperations } from "../database-operations.js";

import {
  executeProjectMetadataRequest,
  executeProjectWorkspaceContainerRequest,
} from "./requests.js";

it.effect(
  "routes all four Project contracts through Effect storage and replays after clock expiry",
  () =>
    Effect.gen(function* () {
      const db = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(":memory:")),
        (value) =>
          Effect.sync(() => {
            value.close();
          }),
      );
      yield* Effect.sync(() => {
        configureDatabase(db);
        applyMigrations(db, LATEST_SCHEMA_VERSION, "1970-01-01T00:00:00.000Z");
      });
      const operations = makeProjectWorkspaceDatabaseOperations(
        db,
        yield* Semaphore.make(1),
      );
      const container = yield* executeProjectWorkspaceContainerRequest(
        operations,
        {
          method: "container.create.preview",
          parameters: { commandId: "command_container", name: "Workspace" },
        },
      );
      if (container.method !== "container.create.preview")
        throw new Error("Unexpected container.");
      yield* executeProjectWorkspaceContainerRequest(operations, {
        method: "container.create.confirm",
        parameters: {
          commandId: container.commandId,
          inputDigest: container.inputDigest,
          name: container.name,
          proof: container.proof,
        },
      });
      const preview = yield* executeProjectMetadataRequest(operations, {
        method: "project.create.preview",
        parameters: {
          commandId: "command_project",
          containerId: container.containerId,
          expectedContainerRevision: "1",
          name: " Project ",
        },
      });
      if (preview.method !== "project.create.preview")
        throw new Error("Unexpected preview.");
      expect(preview.actorId).toBe("actor_local_user");
      const confirmation = {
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
      const created = yield* executeProjectMetadataRequest(
        operations,
        confirmation,
      );
      expect(created).toMatchObject({
        containerRevision: "2",
        project: { name: "Project", revision: "1" },
      });
      const rename = yield* executeProjectMetadataRequest(operations, {
        method: "project.rename.preview",
        parameters: {
          commandId: "command_rename",
          containerId: preview.containerId,
          expectedRevision: "1",
          name: "Renamed",
          projectId: preview.projectId,
        },
      });
      if (rename.method !== "project.rename.preview")
        throw new Error("Unexpected rename.");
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
      const renamed = yield* executeProjectMetadataRequest(
        operations,
        renameRequest,
      );
      expect(renamed).toMatchObject({
        project: { name: "Renamed", revision: "2" },
      });
      yield* TestClock.adjust("31 seconds");
      expect(
        yield* executeProjectMetadataRequest(operations, confirmation),
      ).toEqual({ ...created, delivery: "duplicate" });
      expect(
        yield* executeProjectMetadataRequest(operations, renameRequest),
      ).toEqual({ ...renamed, delivery: "duplicate" });
      const stale = yield* executeProjectMetadataRequest(operations, {
        method: "project.create.preview",
        parameters: {
          commandId: "command_stale",
          containerId: preview.containerId,
          expectedContainerRevision: "1",
          name: "Stale",
        },
      }).pipe(Effect.flip);
      expect(stale.code).toBe("storage_conflict");
      const missing = yield* executeProjectMetadataRequest(operations, {
        method: "project.rename.preview",
        parameters: {
          commandId: "command_missing",
          containerId: preview.containerId,
          expectedRevision: "1",
          name: "Missing",
          projectId: "project_missing",
        },
      }).pipe(Effect.flip);
      expect(missing.code).toBe("resource_not_found");
    }).pipe(Effect.scoped),
);
