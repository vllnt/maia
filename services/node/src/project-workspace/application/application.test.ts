import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { Effect, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../storage/schema/index.js";
import { makeProjectWorkspaceDatabaseOperations } from "../storage/index.js";

import { executeProjectWorkspaceContainerRequest } from "./requests.js";

it.effect(
  "routes all seven contracts through the existing Effect database authority and replays after clock expiry",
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
      const preview = yield* executeProjectWorkspaceContainerRequest(
        operations,
        {
          method: "container.create.preview",
          parameters: { commandId: "command_create", name: "  Team  " },
        },
      );
      if (preview.method !== "container.create.preview")
        throw new Error("Unexpected preview.");
      expect(preview.actorId).toBe("actor_local_user");
      expect(preview.name).toBe("Team");
      const confirmation = {
        method: "container.create.confirm",
        parameters: {
          commandId: preview.commandId,
          inputDigest: preview.inputDigest,
          name: preview.name,
          proof: preview.proof,
        },
      } as const;
      const first = yield* executeProjectWorkspaceContainerRequest(
        operations,
        confirmation,
      );
      expect(first).toMatchObject({
        container: { name: "Team", revision: "1" },
        delivery: "new",
      });
      expect(
        yield* executeProjectWorkspaceContainerRequest(operations, {
          method: "container.list",
          parameters: { limit: 1 },
        }),
      ).toMatchObject({ items: [{ id: preview.containerId }] });
      expect(
        yield* executeProjectWorkspaceContainerRequest(operations, {
          method: "container.show",
          parameters: { containerId: preview.containerId, limit: 1 },
        }),
      ).toMatchObject({ projects: [] });
      expect(
        yield* executeProjectWorkspaceContainerRequest(operations, {
          method: "container.index.list",
          parameters: { limit: 1 },
        }),
      ).toMatchObject({
        items: [
          {
            container: { id: preview.containerId },
            projectCount: 0,
            projects: [],
          },
        ],
      });
      const rename = yield* executeProjectWorkspaceContainerRequest(
        operations,
        {
          method: "container.rename.preview",
          parameters: {
            commandId: "command_rename",
            containerId: preview.containerId,
            expectedRevision: "1",
            name: "Renamed",
          },
        },
      );
      if (rename.method !== "container.rename.preview")
        throw new Error("Unexpected preview.");
      const renamed = yield* executeProjectWorkspaceContainerRequest(
        operations,
        {
          method: "container.rename.confirm",
          parameters: {
            commandId: rename.commandId,
            containerId: rename.containerId,
            expectedRevision: rename.expectedRevision,
            inputDigest: rename.inputDigest,
            name: rename.name,
            proof: rename.proof,
          },
        },
      );
      expect(renamed).toMatchObject({
        container: { revision: "2" },
        delivery: "new",
      });
      yield* TestClock.adjust("31 seconds");
      expect(
        yield* executeProjectWorkspaceContainerRequest(
          operations,
          confirmation,
        ),
      ).toEqual({ ...first, delivery: "duplicate" });
      const expired = yield* executeProjectWorkspaceContainerRequest(
        operations,
        {
          method: "container.create.preview",
          parameters: { commandId: "command_expired", name: "Expired" },
        },
      );
      if (expired.method !== "container.create.preview")
        throw new Error("Unexpected preview.");
      yield* TestClock.adjust("31 seconds");
      const failure = yield* Effect.flip(
        executeProjectWorkspaceContainerRequest(operations, {
          method: "container.create.confirm",
          parameters: {
            commandId: expired.commandId,
            inputDigest: expired.inputDigest,
            name: expired.name,
            proof: expired.proof,
          },
        }),
      );
      expect(failure.code).toBe("storage_conflict");
    }).pipe(Effect.scoped),
);
