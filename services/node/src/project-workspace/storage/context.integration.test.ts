import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import type { ResolvedProfilePaths } from "../../runtime/profile-paths.js";
import {
  nodeDatabaseInternals,
  type NodeDatabaseResource,
} from "../../storage/database/node-database.js";
import { configureDatabase } from "../../storage/schema/index.js";

import { projectWorkspaceRequestDigest } from "./request-digest.js";

const roots: string[] = [];

const makePaths = async (): Promise<ResolvedProfilePaths> => {
  const root = await mkdtemp(join(tmpdir(), "maia-workspace-context-test-"));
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

const registerProject = (
  resource: NodeDatabaseResource,
  input: {
    readonly commandId: string;
    readonly inode: bigint;
    readonly name: string;
  },
) => {
  const rootPath = `/repositories/${input.name.toLowerCase()}`;
  const parameters = {
    commandId: input.commandId,
    expectedRevision: "0" as const,
    name: input.name,
    rootPath,
  };
  return Effect.runPromise(
    resource.registerProject({
      actorId: "actor_local_user",
      inspected: {
        branch: "main",
        dirty: false,
        gitCommonDirectory: `${rootPath}/.git`,
        gitCommonDirectoryIdentity: { device: 24n, inode: input.inode + 1n },
        headRevision: "a".repeat(40),
        rootIdentity: { device: 24n, inode: input.inode },
        rootPath,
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

describe("Project Workspace context", () => {
  afterEach(async () => {
    await Promise.all(
      roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
    );
  });

  it("rejects a stale active-Workspace selection across different targets", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    const primary = await registerProject(resource, {
      commandId: "command_active_fence_primary",
      inode: 11n,
      name: "Primary active fence",
    });
    const secondary = await registerProject(resource, {
      commandId: "command_active_fence_secondary",
      inode: 13n,
      name: "Secondary active fence",
    });
    const selectSecondary = {
      commandId: "command_select_secondary_workspace",
      expectedActiveContextRevision: "1",
      expectedActiveWorkspaceId: primary.workspace.id,
      expectedContextRevision: "1",
      expectedWorkspaceRevision: "1",
      projectId: secondary.project.id,
      repositoryId: secondary.repository.id,
      workspaceId: secondary.workspace.id,
    };
    await Effect.runPromise(
      resource.selectWorkspace({
        actorId: "actor_local_user",
        parameters: selectSecondary,
        requestDigest: projectWorkspaceRequestDigest({
          method: "workspace.select",
          parameters: selectSecondary,
        }),
      }),
    );
    const staleSelectPrimary = {
      commandId: "command_stale_select_primary_workspace",
      expectedActiveContextRevision: "1",
      expectedActiveWorkspaceId: primary.workspace.id,
      expectedContextRevision: "1",
      expectedWorkspaceRevision: "1",
      projectId: primary.project.id,
      repositoryId: primary.repository.id,
      workspaceId: primary.workspace.id,
    };
    await expect(
      Effect.runPromise(
        resource.selectWorkspace({
          actorId: "actor_local_user",
          parameters: staleSelectPrimary,
          requestDigest: projectWorkspaceRequestDigest({
            method: "workspace.select",
            parameters: staleSelectPrimary,
          }),
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    await expect(
      Effect.runPromise(resource.getReceipt(staleSelectPrimary.commandId)),
    ).rejects.toMatchObject({ code: "resource_not_found" });
    await release(resource);
  });

  it("atomically attaches and selects durable multi-project Workspace context", async () => {
    const paths = await makePaths();
    const resource = await acquire(paths);
    const primary = await registerProject(resource, {
      commandId: "command_workspace_context_primary",
      inode: 1n,
      name: "Primary",
    });
    const secondary = await registerProject(resource, {
      commandId: "command_workspace_context_secondary",
      inode: 3n,
      name: "Secondary",
    });
    const initial = await Effect.runPromise(
      resource.showActiveWorkspaceContext(),
    );
    expect(initial).toMatchObject({
      context: {
        contextRevision: "1",
        systemPromptInput: {
          focus: {
            projectId: primary.project.id,
            repositoryId: primary.repository.id,
          },
          members: [
            {
              projectId: primary.project.id,
              repositoryId: primary.repository.id,
            },
          ],
        },
      },
      workspace: { id: primary.workspace.id, revision: "1" },
    });

    const attachParameters = {
      commandId: "command_workspace_membership_attach",
      expectedContextRevision: "1",
      expectedWorkspaceRevision: "1",
      projectId: secondary.project.id,
      repositoryId: secondary.repository.id,
      workspaceId: primary.workspace.id,
    };
    const attachInput = {
      actorId: "actor_local_user",
      parameters: attachParameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "workspace.membership.attach",
        parameters: attachParameters,
      }),
    };
    const attached = await Effect.runPromise(
      resource.attachWorkspaceMembership(attachInput),
    );
    expect(attached).toMatchObject({
      context: {
        contextRevision: "2",
        systemPromptInput: {
          focus: {
            projectId: primary.project.id,
            repositoryId: primary.repository.id,
          },
        },
      },
      delivery: "new",
      membership: {
        projectId: secondary.project.id,
        repositoryId: secondary.repository.id,
        workspaceId: primary.workspace.id,
      },
      workspace: { id: primary.workspace.id, revision: "2" },
    });
    expect(attached.context.systemPromptInput.members).toHaveLength(2);
    expect(
      await Effect.runPromise(resource.attachWorkspaceMembership(attachInput)),
    ).toEqual({ ...attached, delivery: "duplicate" });

    const selectParameters = {
      commandId: "command_workspace_select_secondary",
      expectedActiveContextRevision: "2",
      expectedActiveWorkspaceId: primary.workspace.id,
      expectedContextRevision: "2",
      expectedWorkspaceRevision: "2",
      projectId: secondary.project.id,
      repositoryId: secondary.repository.id,
      workspaceId: primary.workspace.id,
    };
    const selectInput = {
      actorId: "actor_local_user",
      parameters: selectParameters,
      requestDigest: projectWorkspaceRequestDigest({
        method: "workspace.select",
        parameters: selectParameters,
      }),
    };
    const selected = await Effect.runPromise(
      resource.selectWorkspace(selectInput),
    );
    expect(selected).toMatchObject({
      context: {
        contextRevision: "3",
        systemPromptInput: {
          focus: {
            projectId: secondary.project.id,
            repositoryId: secondary.repository.id,
          },
        },
      },
      delivery: "new",
      workspace: { id: primary.workspace.id, revision: "3" },
    });
    expect(
      await Effect.runPromise(resource.selectWorkspace(selectInput)),
    ).toEqual({ ...selected, delivery: "duplicate" });
    expect(
      await Effect.runPromise(resource.showActiveWorkspaceContext()),
    ).toEqual({
      context: selected.context,
      method: "workspace.context.show",
      workspace: selected.workspace,
    });
    expect(
      await Effect.runPromise(resource.getReceipt(attachParameters.commandId)),
    ).toMatchObject({
      result: {
        context: attached.context,
        membership: attached.membership,
        workspace: attached.workspace,
      },
    });

    const mismatchedParameters = {
      commandId: "command_workspace_membership_mismatched_owner",
      expectedContextRevision: "3",
      expectedWorkspaceRevision: "3",
      projectId: primary.project.id,
      repositoryId: secondary.repository.id,
      workspaceId: primary.workspace.id,
    };
    await expect(
      Effect.runPromise(
        resource.attachWorkspaceMembership({
          actorId: "actor_local_user",
          parameters: mismatchedParameters,
          requestDigest: projectWorkspaceRequestDigest({
            method: "workspace.membership.attach",
            parameters: mismatchedParameters,
          }),
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    expect(
      await Effect.runPromise(resource.showActiveWorkspaceContext()),
    ).toEqual({
      context: selected.context,
      method: "workspace.context.show",
      workspace: selected.workspace,
    });

    const staleParameters = {
      ...selectParameters,
      commandId: "command_workspace_select_stale",
      expectedContextRevision: "2",
      expectedWorkspaceRevision: "3",
      projectId: primary.project.id,
      repositoryId: primary.repository.id,
    };
    await expect(
      Effect.runPromise(
        resource.selectWorkspace({
          actorId: "actor_local_user",
          parameters: staleParameters,
          requestDigest: projectWorkspaceRequestDigest({
            method: "workspace.select",
            parameters: staleParameters,
          }),
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    await expect(
      Effect.runPromise(resource.getReceipt(staleParameters.commandId)),
    ).rejects.toMatchObject({ code: "resource_not_found" });

    const corruption = new DatabaseSync(paths.databasePath);
    configureDatabase(corruption);
    corruption.prepare("DELETE FROM active_workspace_context").run();
    await expect(
      Effect.runPromise(resource.showActiveWorkspaceContext()),
    ).rejects.toMatchObject({ code: "storage_corrupt" });
    const missingActiveParameters = {
      ...selectParameters,
      commandId: "command_workspace_select_missing_active",
      expectedContextRevision: "3",
      expectedWorkspaceRevision: "3",
      projectId: primary.project.id,
      repositoryId: primary.repository.id,
    };
    await expect(
      Effect.runPromise(
        resource.selectWorkspace({
          actorId: "actor_local_user",
          parameters: missingActiveParameters,
          requestDigest: projectWorkspaceRequestDigest({
            method: "workspace.select",
            parameters: missingActiveParameters,
          }),
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_corrupt" });
    corruption
      .prepare("DELETE FROM workspace_contexts WHERE workspace_id = ?")
      .run(primary.workspace.id);
    corruption.close();
    const missingContextParameters = {
      ...selectParameters,
      commandId: "command_workspace_select_missing_context",
      expectedContextRevision: "3",
      expectedWorkspaceRevision: "3",
      projectId: primary.project.id,
      repositoryId: primary.repository.id,
    };
    await expect(
      Effect.runPromise(
        resource.selectWorkspace({
          actorId: "actor_local_user",
          parameters: missingContextParameters,
          requestDigest: projectWorkspaceRequestDigest({
            method: "workspace.select",
            parameters: missingContextParameters,
          }),
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_corrupt" });
    await release(resource);
  });
});
