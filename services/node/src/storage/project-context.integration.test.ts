import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { projectWorkspaceRequestDigest } from "../project-workspace/storage/request-digest.js";
import type { ResolvedProfilePaths } from "../runtime/profile-paths.js";

import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "./node-database.js";

const roots: string[] = [];

const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-project-context-test-"));
  roots.push(root);
  return {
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
  };
};

const acquire = (paths: ResolvedProfilePaths) =>
  Effect.runPromise(
    nodeDatabaseInternals.acquireAtVersion(
      paths,
      nodeDatabaseInternals.latestSchemaVersion,
    ),
  );

const release = (resource: NodeDatabaseResource) =>
  Effect.runPromise(resource.release);

const registerProject = (resource: NodeDatabaseResource) => {
  const parameters = {
    commandId: "command_project_context_register",
    expectedRevision: "0" as const,
    name: "Context",
    rootPath: "/repositories/context",
  };
  return Effect.runPromise(
    resource.registerProject({
      actorId: "actor_local_user",
      inspected: {
        branch: "main",
        dirty: false,
        gitCommonDirectory: "/repositories/context/.git",
        gitCommonDirectoryIdentity: { device: 7n, inode: 8n },
        headRevision: "a".repeat(40),
        rootIdentity: { device: 7n, inode: 7n },
        rootPath: parameters.rootPath,
      },
      parameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "project.register",
        parameters,
      }),
      verifyRepositoryIdentity: Effect.void,
    }),
  );
};

const recordNote = (
  resource: NodeDatabaseResource,
  input: {
    readonly body: string;
    readonly commandId: string;
    readonly projectId: string;
  },
) => {
  const parameters = {
    attribution: "user" as const,
    body: input.body,
    commandId: input.commandId,
    projectId: input.projectId,
  };
  return Effect.runPromise(
    resource.recordProjectContext({
      actorId: "actor_local_user",
      parameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "project.context.record",
        parameters,
      }),
    }),
  );
};

describe("project context notes", () => {
  afterEach(async () => {
    await Promise.all(
      roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
    );
  });

  it("records lists and shows user notes with idempotent retries", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    const registered = await registerProject(resource);
    const first = await recordNote(resource, {
      body: "Prefer receipts over chat memory.",
      commandId: "command_context_01",
      projectId: registered.project.id,
    });
    const duplicate = await recordNote(resource, {
      body: "Prefer receipts over chat memory.",
      commandId: "command_context_01",
      projectId: registered.project.id,
    });
    expect(first.delivery).toBe("new");
    expect(duplicate).toEqual({ ...first, delivery: "duplicate" });
    expect(first.note.attribution).toBe("user");
    expect(first.receipt.target).toEqual({
      id: registered.project.id,
      type: "project",
    });
    const listed = await Effect.runPromise(
      resource.listProjectContext({
        afterCursor: "0",
        limit: 20,
        projectId: registered.project.id,
      }),
    );
    expect(listed).toMatchObject({
      items: [{ body: first.note.body, id: first.note.id }],
      method: "project.context.list",
    });
    const shown = await Effect.runPromise(
      resource.showProjectContext({ noteId: first.note.id }),
    );
    expect(shown.note).toEqual(first.note);
    await expect(
      recordNote(resource, {
        body: "missing project",
        commandId: "command_context_missing",
        projectId: "project_missing",
      }),
    ).rejects.toMatchObject({ code: "resource_not_found" });
    await release(resource);
  });
});
