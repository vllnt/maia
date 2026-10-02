import type {
  WorkspaceContextShowResult,
  WorkspaceMembershipAttachResult,
  WorkspaceSelectResult,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { NodeDatabaseResource } from "../../storage/database/node-database.js";
import { RepositoryInspector } from "../repository/inspector.js";
import { projectWorkspaceRequestDigest } from "../storage/request-digest.js";

import { executeProjectWorkspaceRequest } from "./requests.js";

const recordedAt = "2026-09-02T22:00:00.000Z";
const workspace = {
  createdAt: recordedAt,
  id: "workspace_01",
  kind: "local-main",
  name: "main",
  projectId: "project_01",
  revision: "2",
  schemaVersion: 1,
  state: "ready",
  updatedAt: recordedAt,
} as const;
const context = {
  contextRevision: "2",
  schemaVersion: 1,
  systemPromptInput: {
    contextRevision: "2",
    focus: { projectId: "project_02", repositoryId: "repository_02" },
    members: [
      {
        projectId: "project_01",
        projectRevision: "1",
        repositoryId: "repository_01",
        repositoryRevision: "1",
      },
      {
        projectId: "project_02",
        projectRevision: "1",
        repositoryId: "repository_02",
        repositoryRevision: "1",
      },
    ],
    schemaVersion: 1,
    workspaceId: workspace.id,
    workspaceRevision: workspace.revision,
  },
  updatedAt: recordedAt,
  workspaceId: workspace.id,
  workspaceRevision: workspace.revision,
} as const;
const receipt = (
  method: "workspace.membership.attach" | "workspace.select",
) => ({
  actorId: "actor_local_user",
  aggregateRevision: "2",
  commandId: method === "workspace.select" ? "command_02" : "command_01",
  createdAt: recordedAt,
  eventCursor: "2",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1 as const,
  state: "succeeded" as const,
  target: { id: workspace.id, type: "workspace" as const },
  updatedAt: recordedAt,
});

const contextResult: WorkspaceContextShowResult = {
  context,
  method: "workspace.context.show",
  workspace,
};
const membershipResult: WorkspaceMembershipAttachResult = {
  context,
  delivery: "new",
  membership: {
    projectId: "project_02",
    repositoryId: "repository_02",
    workspaceId: workspace.id,
  },
  method: "workspace.membership.attach",
  receipt: receipt("workspace.membership.attach"),
  workspace,
};
const selectionResult: WorkspaceSelectResult = {
  context,
  delivery: "new",
  method: "workspace.select",
  receipt: receipt("workspace.select"),
  workspace,
};
const unavailableInspector = RepositoryInspector.of({
  inspect: () => Effect.die("Repository inspection must not run."),
  revalidate: () => Effect.die("Repository revalidation must not run."),
});

const membershipRequest = {
  method: "workspace.membership.attach",
  parameters: {
    commandId: "command_01",
    expectedContextRevision: "1",
    expectedWorkspaceRevision: "1",
    projectId: "project_02",
    repositoryId: "repository_02",
    workspaceId: "workspace_01",
  },
} as const;
const selectionRequest = {
  method: "workspace.select",
  parameters: {
    ...membershipRequest.parameters,
    commandId: "command_02",
    expectedActiveContextRevision: "1",
    expectedActiveWorkspaceId: "workspace_01",
  },
} as const;

describe("multi-project Workspace request authority", () => {
  it("routes context reads and canonical mutation digests", async () => {
    const calls: unknown[] = [];
    const database = {
      attachWorkspaceMembership: (input: unknown) => {
        calls.push(input);
        return Effect.succeed(membershipResult);
      },
      findCommand: () => Effect.sync(() => calls.find(() => false)),
      selectWorkspace: (input: unknown) => {
        calls.push(input);
        return Effect.succeed(selectionResult);
      },
      showActiveWorkspaceContext: () => Effect.succeed(contextResult),
    } as unknown as NodeDatabaseResource;
    const run = <T>(
      request: Parameters<typeof executeProjectWorkspaceRequest>[1],
    ) =>
      Effect.runPromise(
        executeProjectWorkspaceRequest(database, request).pipe(
          Effect.provideService(RepositoryInspector, unavailableInspector),
        ),
      ) as Promise<T>;

    await expect(
      run({ method: "workspace.context.show", parameters: {} }),
    ).resolves.toEqual(contextResult);
    await expect(run(membershipRequest)).resolves.toEqual(membershipResult);
    await expect(run(selectionRequest)).resolves.toEqual(selectionResult);
    expect(calls).toEqual([
      {
        actorId: "actor_local_user",
        parameters: membershipRequest.parameters,
        requestDigest: projectWorkspaceRequestDigest(membershipRequest),
      },
      {
        actorId: "actor_local_user",
        parameters: selectionRequest.parameters,
        requestDigest: projectWorkspaceRequestDigest(selectionRequest),
      },
    ]);
  });
});
