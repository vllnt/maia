import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { NodeDatabaseResource } from "../../storage/node-database.js";
import { RepositoryInspector } from "../repository/inspector.js";

import { executeProjectWorkspaceRequest } from "./requests.js";

const unavailableDatabase = {} as NodeDatabaseResource;
const unavailableInspector = RepositoryInspector.of({
  inspect: () => Effect.die("Repository inspection must not run."),
  revalidate: () => Effect.die("Repository revalidation must not run."),
});

const candidateRequests = [
  { method: "workspace.context.show", parameters: {} },
  {
    method: "workspace.membership.attach",
    parameters: {
      commandId: "command_01",
      expectedContextRevision: "1",
      expectedWorkspaceRevision: "1",
      projectId: "project_02",
      repositoryId: "repository_02",
      workspaceId: "workspace_01",
    },
  },
  {
    method: "workspace.select",
    parameters: {
      commandId: "command_02",
      expectedContextRevision: "1",
      expectedWorkspaceRevision: "1",
      projectId: "project_02",
      repositoryId: "repository_02",
      workspaceId: "workspace_01",
    },
  },
] as const;

describe("multi-project Workspace request compatibility", () => {
  it("fails closed before durable authority is implemented", async () => {
    const errors = await Promise.all(
      candidateRequests.map((request) =>
        Effect.runPromise(
          executeProjectWorkspaceRequest(unavailableDatabase, request).pipe(
            Effect.provideService(RepositoryInspector, unavailableInspector),
            Effect.flip,
          ),
        ),
      ),
    );

    expect(errors.map((error) => error.code)).toEqual([
      "command_not_implemented",
      "command_not_implemented",
      "command_not_implemented",
    ]);
  });
});
