import { lstat } from "node:fs/promises";

import type { SessionCreateParameters } from "@maiaos/protocol";
import { Effect } from "effect";

import { executeSessionRequest } from "../../application/index.js";

import {
  makeCodingFixture,
  makeRoot,
  type RepositoryFiles,
  runGit,
} from "./fixture.js";

export const roots: string[] = [];

export const releases: (() => Promise<void>)[] = [];

export const committed: RepositoryFiles = [
  [".gitignore", ".env\nnode_modules/\nsecrets/\n"],
  ["README.md", "fixture\n"],
  ["src/app.ts", "export const answer = 41;\n"],
];

type FixtureOptions = {
  readonly admitRequest?: Parameters<
    typeof makeCodingFixture
  >[0]["admitRequest"];
  readonly committed?: RepositoryFiles;
  readonly config?: unknown;
  readonly ignored?: RepositoryFiles;
  readonly root?: string;
};

export const fixtureWith = async (options: FixtureOptions = {}) => {
  const root = options.root ?? (await makeRoot());
  roots.push(root);
  const ignored: RepositoryFiles = [
    [".env", "TOKEN=fixture\n"],
    ...(options.config === undefined
      ? []
      : [[".maia/worktree.json", JSON.stringify(options.config)] as const]),
    ...(options.ignored ?? []),
  ];
  const fixture = await makeCodingFixture({
    committed: options.committed ?? committed,
    ignored,
    root,
    ...(options.admitRequest === undefined
      ? {}
      : { admitRequest: options.admitRequest }),
  });
  releases.push(fixture.release);
  return { ...fixture, root };
};

export type Fixture = Awaited<ReturnType<typeof fixtureWith>>;

export const createCoding = async (
  fixture: Fixture,
  overrides: Partial<SessionCreateParameters> = {},
) => {
  const result = await Effect.runPromise(
    executeSessionRequest(
      {
        database: fixture.database,
        inspector: fixture.inspector,
        runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
        worktrees: fixture.service,
      },
      {
        method: "session.create",
        parameters: {
          commandId: "command_create_coder",
          connectionId: fixture.connectionId,
          expectedRevision: "0",
          workspaceId: fixture.workspaceId,
          worktree: { baseRef: "main" },
          ...overrides,
        },
      },
    ),
  );
  if (result.method !== "session.create") throw new Error("Not a create.");
  return result.session;
};

export const worktreeRoot = async (fixture: Fixture, workspaceId: string) => {
  const identity = await Effect.runPromise(
    fixture.database.readExecutionWorktreeIdentity(workspaceId),
  );
  return identity.rootPath;
};

/** What a clean repository's coding worker may read: its Git directories. */
export const readable = async (fixture: Fixture, workspaceId: string) => {
  const identity = await Effect.runPromise(
    fixture.database.readExecutionWorktreeIdentity(workspaceId),
  );
  return {
    gitRead: {
      commonDirectory: identity.gitCommonDirectory,
      gitDirectory: identity.gitDirectory,
    },
  };
};

export const archive = (
  fixture: Fixture,
  sessionId: string,
  revision: string,
) =>
  Effect.runPromise(
    executeSessionRequest(
      {
        database: fixture.database,
        inspector: fixture.inspector,
        runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
        worktrees: fixture.service,
      },
      {
        method: "session.archive",
        parameters: {
          commandId: `command_archive_${sessionId}`,
          expectedRevision: revision,
          sessionId,
        },
      },
    ),
  );

export const diff = (fixture: Fixture, sessionId: string, stat?: boolean) =>
  Effect.runPromise(
    fixture.service.diff({
      sessionId,
      ...(stat === undefined ? {} : { stat }),
    }),
  );

export const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );

export const KPI_BRANCH = "maia/df-d-kpi";

export const requestedBranch = (branch: string) => ({
  worktree: { baseRef: "main", branch },
});

/** The one line a Git command prints. */
export const gitLine = async (root: string, arguments_: readonly string[]) => {
  const output = await runGit(root, arguments_);
  return output.trim();
};

/** Worktree paths Git registers, the repository's own checkout first. */
export const registeredPaths = async (fixture: Fixture) => {
  const listed = await runGit(fixture.repository, [
    "worktree",
    "list",
    "--porcelain",
  ]);
  return listed
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
};

/** Local branches under `maia/`, each with the commit it points at. */
export const maiaBranches = (fixture: Fixture) =>
  runGit(fixture.repository, [
    "for-each-ref",
    "--format=%(refname:short) %(objectname)",
    "refs/heads/maia/",
  ]);

export const archived = async (
  fixture: Fixture,
  session: Awaited<ReturnType<typeof createCoding>>,
) => {
  const result = await archive(fixture, session.id, session.revision);
  if (result.method !== "session.archive") throw new Error("Not an archive.");
  return result;
};
