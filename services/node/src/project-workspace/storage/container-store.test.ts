import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import { projectRegisterResultSchema } from "@maiaos/protocol";
import { Effect } from "effect";
import { expect } from "vitest";

import {
  applyMigrations,
  configureDatabase,
} from "../../storage/schema/migrations.js";
import type { ContainerRequest } from "../container-contract.js";

import { executeContainerStoreRequest } from "./container-store.js";
import { projectWorkspaceRequestDigest } from "./request-digest.js";
import { registerProject } from "./store.js";

it.effect(
  "legacy registration uses the shared container writer atomically without changing result or replay",
  () =>
    withDatabase((db) => {
      const parameters = {
        commandId: "command_register",
        expectedRevision: "0" as const,
        name: "Registered",
        rootPath: "/fixture",
      };
      const input = {
        actorId: actor,
        inspected: {
          branch: "main",
          dirty: false,
          gitCommonDirectory: "/fixture/.git",
          gitCommonDirectoryIdentity: { device: 1n, inode: 2n },
          headRevision: "a".repeat(40),
          rootIdentity: { device: 1n, inode: 1n },
          rootPath: "/fixture",
        },
        parameters,
        requestDigest: projectWorkspaceRequestDigest({
          method: "project.register",
          parameters,
        }),
      };
      const first = registerProject(db, input, now);
      expect(projectRegisterResultSchema.parse(first)).toEqual(first);
      expect(first.project).not.toHaveProperty("containerId");
      expect(registerProject(db, input, later)).toEqual({
        ...first,
        delivery: "duplicate",
      });
      const containerId = `container_${first.project.id.slice(8)}`;
      expect(
        run(db, {
          method: "container.show",
          parameters: { containerId, limit: 1 },
        }),
      ).toMatchObject({
        container: { id: containerId, name: parameters.name, revision: "1" },
        projects: [
          { id: first.project.id, name: parameters.name, revision: "1" },
        ],
      });
      expect(db.prepare("SELECT * FROM containers").all()).toHaveLength(1);
      expect(db.prepare("SELECT * FROM command_receipts").all()).toHaveLength(
        1,
      );
      const other = { ...parameters, commandId: "command_conflict" };
      expect(() =>
        registerProject(
          db,
          {
            ...input,
            parameters: other,
            requestDigest: projectWorkspaceRequestDigest({
              method: "project.register",
              parameters: other,
            }),
          },
          now,
        ),
      ).toThrow();
      expect(db.prepare("SELECT * FROM containers").all()).toHaveLength(1);
    }),
);

const now = "2026-09-17T12:00:00.000Z";
const later = "2026-09-17T12:01:00.000Z";
const actor = "actor_local_user";
const withDatabase = (test: (db: DatabaseSync) => void) =>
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
      applyMigrations(db, 35, now);
      test(db);
    });
  }).pipe(Effect.scoped);
const run = (
  db: DatabaseSync,
  request: ContainerRequest,
  options: { readonly time?: string; readonly who?: string } = {},
) =>
  executeContainerStoreRequest(
    { actorId: options.who ?? actor, database: db, now: options.time ?? now },
    request,
  );
const createPreview = (
  db: DatabaseSync,
  commandId = "command_create",
  name = "Workspace",
) => {
  const result = run(db, {
    method: "container.create.preview",
    parameters: { commandId, name },
  });
  if (result.method !== "container.create.preview")
    throw new Error("Unexpected result.");
  return result;
};
const createRequest = (
  value: ReturnType<typeof createPreview>,
): Extract<ContainerRequest, { method: "container.create.confirm" }> => ({
  method: "container.create.confirm",
  parameters: {
    commandId: value.commandId,
    inputDigest: value.inputDigest,
    name: value.name,
    proof: value.proof,
  },
});
const renameRequest = (
  db: DatabaseSync,
  containerId: string,
  commandId = "command_rename",
) => {
  const result = run(db, {
    method: "container.rename.preview",
    parameters: {
      commandId,
      containerId,
      expectedRevision: "1",
      name: "Renamed",
    },
  });
  if (result.method !== "container.rename.preview")
    throw new Error("Unexpected result.");
  return {
    method: "container.rename.confirm",
    parameters: {
      commandId,
      containerId,
      expectedRevision: "1",
      inputDigest: result.inputDigest,
      name: result.name,
      proof: result.proof,
    },
  } as const;
};

it.effect(
  "preview cancellation has no aggregate, receipt or event; wrong, expired and cross-actor proofs fail closed",
  () =>
    withDatabase((db) => {
      const preview = createPreview(db);
      const request = createRequest(preview);
      expect(db.prepare("SELECT * FROM containers").all()).toEqual([]);
      expect(db.prepare("SELECT * FROM command_receipts").all()).toEqual([]);
      expect(db.prepare("SELECT * FROM domain_events").all()).toEqual([]);
      expect(() => run(db, request, { who: "actor_other" })).toThrow();
      expect(() =>
        run(db, {
          ...request,
          parameters: { ...request.parameters, proof: "A".repeat(43) },
        }),
      ).toThrow();
      expect(() =>
        run(db, {
          ...request,
          parameters: { ...request.parameters, name: "Changed" },
        }),
      ).toThrow();
      expect(() => run(db, request, { time: later })).toThrow();
      expect(db.prepare("SELECT * FROM containers").all()).toEqual([]);
    }),
);

it.effect(
  "confirmation is one-use, receipt replay survives expiry and later rename, conflicting command and actor fail",
  () =>
    withDatabase((db) => {
      const preview = createPreview(db);
      const request = createRequest(preview);
      const first = run(db, request);
      expect(first.method).toBe("container.create.confirm");
      const rename = renameRequest(db, preview.containerId);
      run(db, rename);
      expect(run(db, request, { time: later })).toEqual({
        ...first,
        delivery: "duplicate",
      });
      expect(db.prepare("SELECT * FROM container_previews").all()).toEqual([]);
      expect(db.prepare("SELECT * FROM command_receipts").all()).toHaveLength(
        2,
      );
      expect(() =>
        run(db, request, { time: later, who: "actor_other" }),
      ).toThrow();
      expect(() =>
        run(db, {
          ...request,
          parameters: { ...request.parameters, name: "Changed" },
        }),
      ).toThrow();
      expect(() =>
        run(db, {
          ...request,
          parameters: { ...request.parameters, proof: "B".repeat(43) },
        }),
      ).toThrow();
      expect(run(db, rename, { time: later })).toMatchObject({
        container: { revision: "2" },
        delivery: "duplicate",
      });
    }),
);

it.effect(
  "competing rename confirms enforce CAS and do not consume the losing proof",
  () =>
    withDatabase((db) => {
      const preview = createPreview(db);
      run(db, createRequest(preview));
      const first = renameRequest(db, preview.containerId);
      const second = renameRequest(
        db,
        preview.containerId,
        "command_competing",
      );
      run(db, first);
      expect(() => run(db, second)).toThrow();
      expect(db.prepare("SELECT * FROM container_previews").all()).toHaveLength(
        1,
      );
      expect(db.prepare("SELECT * FROM command_receipts").all()).toHaveLength(
        2,
      );
    }),
);

it.effect(
  "bounded pages permit duplicate names and bind cursors to actor, operation, scope and current state",
  () =>
    withDatabase((db) => {
      const first = createPreview(db, "command_first");
      run(db, createRequest(first));
      const second = createPreview(db, "command_second");
      run(db, createRequest(second));
      const page = run(db, {
        method: "container.list",
        parameters: { limit: 1 },
      });
      if (page.method !== "container.list" || page.nextCursor === undefined)
        throw new Error("Missing cursor.");
      const next: ContainerRequest = {
        method: "container.list",
        parameters: { afterCursor: page.nextCursor, limit: 1 },
      };
      expect(run(db, next)).toMatchObject({
        items: [{ id: second.containerId }],
      });
      expect(() => run(db, next, { who: "actor_other" })).toThrow();
      expect(() =>
        run(db, {
          method: "container.show",
          parameters: {
            afterCursor: page.nextCursor,
            containerId: first.containerId,
            limit: 1,
          },
        }),
      ).toThrow();
      run(db, renameRequest(db, first.containerId));
      expect(() => run(db, next)).toThrow();
    }),
);

it.effect(
  "preview storage is globally bounded and expired proofs are reclaimed",
  () =>
    withDatabase((db) => {
      Array.from({ length: 256 }, (_, index) =>
        createPreview(db, `command_${String(index)}`),
      );
      expect(() => createPreview(db, "command_overflow")).toThrow();
      expect(db.prepare("SELECT * FROM container_previews").all()).toHaveLength(
        256,
      );
      run(
        db,
        {
          method: "container.create.preview",
          parameters: { commandId: "command_after_expiry", name: "Next" },
        },
        { time: later },
      );
      expect(db.prepare("SELECT * FROM container_previews").all()).toHaveLength(
        1,
      );
    }),
);
