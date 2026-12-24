import type {
  SessionCreateParameters,
  WorkspaceBranchesListParameters,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { executeSessionRequest } from "../../application/index.js";

import { makeCodingFixture, makeRoot, runGit } from "./fixture.js";

export const roots: string[] = [];

export const releases: (() => Promise<void>)[] = [];

export const makeFixture = async () => {
  const root = await makeRoot();
  roots.push(root);
  const fixture = await makeCodingFixture({
    committed: [["README.md", "fixture\n"]],
    root,
  });
  releases.push(fixture.release);
  return { ...fixture, root };
};

export type Fixture = Awaited<ReturnType<typeof makeFixture>>;

export const git = (root: string, ...arguments_: string[]) =>
  runGit(root, arguments_).then((output) => output.trim());

export const createSession = async (
  fixture: Fixture,
  overrides: Partial<SessionCreateParameters> = {},
) => {
  const result = await Effect.runPromise(
    executeSessionRequest(
      {
        database: fixture.database,
        inspector: fixture.inspector,
        runtime: { maiaVersion: "0", runtimeDirectory: fixture.repository },
        worktrees: fixture.service,
      },
      {
        method: "session.create",
        parameters: {
          commandId: `command_${overrides.commandId ?? "create"}`,
          connectionId: fixture.connectionId,
          expectedRevision: "0",
          workspaceId: fixture.workspaceId,
          ...overrides,
        },
      },
    ),
  );
  if (result.method !== "session.create") throw new Error("Not a create.");
  return result.session;
};

export const createCoding = (fixture: Fixture, baseRef = "main") =>
  createSession(fixture, { worktree: { baseRef } });

export const branches = (
  fixture: Fixture,
  page: Partial<WorkspaceBranchesListParameters> = {},
) =>
  Effect.runPromise(
    fixture.service.branches({
      limit: 100,
      workspaceId: fixture.workspaceId,
      ...page,
    }),
  );

export const codeHost = (fixture: Fixture) =>
  Effect.runPromise(
    fixture.service.codeHost({ workspaceId: fixture.workspaceId }),
  );
