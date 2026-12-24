import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import type { ProcessResourceLaunchRequest } from "../../../runtime/process/resource/contract/index.js";
import {
  create,
  createdSession,
  type Fixture,
  fixtureWith,
  registeredWorktrees,
  releases,
  roots,
} from "../testing/create-fixture.js";
import { removeRoot, runGit } from "../testing/fixture.js";

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(roots.splice(0).map(removeRoot));
});

const MANAGED_ROOT = "/.maia-worktrees/";

/**
 * Fails the next `count` Git launches that match, before they start, as
 * an inspection at capacity did: a fault at the real process boundary.
 */
const failNext = (
  count: number,
  matches: (request: ProcessResourceLaunchRequest) => boolean,
) => {
  let remaining = count;
  return (request: ProcessResourceLaunchRequest) => {
    if (remaining === 0 || !matches(request)) return Effect.succeed(request);
    remaining -= 1;
    return Effect.fail(
      makeNodeRuntimeError(
        "repository_unavailable",
        "Repository inspection is at capacity.",
        true,
      ),
    );
  };
};

/**
 * Inspections a failed create runs in its new worktree: the one confirming
 * `git worktree add`, then the one of the create's own reconciliation.
 */
const CONFIRM_THEN_RECONCILE = 2;

/** Git run inside a new worktree: the inspection that confirms it. */
const inWorktree = (request: ProcessResourceLaunchRequest): boolean =>
  (request.workingDirectory ?? "").includes(MANAGED_ROOT);

const worktreeAdd = (request: ProcessResourceLaunchRequest): boolean =>
  request.arguments_.includes("worktree") && request.arguments_.includes("add");

/** Folders under the Maia-managed root, whether Git knows them or not. */
const managedFolders = async (fixture: Fixture) =>
  readdir(join(fixture.repository, "..", ".maia-worktrees")).catch(() => []);

describe("coding Session creation under load", () => {
  it.each(["before provisioning", "before Session commit"])(
    "leaves no coding checkout when archive commits %s",
    async (timing) => {
      let adds = 0;
      const fixture = await fixtureWith((request) => {
        if (worktreeAdd(request)) adds += 1;
        return Effect.succeed(request);
      });
      using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
      const archive = Effect.sync(() => {
        database
          .prepare(
            "UPDATE projects SET archived_at = updated_at WHERE project_id = ?",
          )
          .run(fixture.projectId);
      });
      const before = timing === "before provisioning";
      if (before) await Effect.runPromise(archive);
      const failed = await create(
        fixture,
        "command_archived_worktree",
        before ? Effect.void : archive,
      );
      expect(failed).toMatchObject({
        failure: {
          code: "storage_conflict",
          message: expect.stringContaining("Project is archived"),
        },
      });
      const source = await Effect.runPromise(
        fixture.database.sessionWorktrees.readSource(fixture.workspaceId),
      );
      expect(source.rootPath).toBe(fixture.repository);
      expect(adds).toBe(before ? 0 : 1);
      expect(await registeredWorktrees(fixture)).toEqual([fixture.repository]);
      expect(await managedFolders(fixture)).toEqual([]);
      expect(
        database
          .prepare(
            "SELECT workspace_id FROM workspaces WHERE project_id = ? AND kind = 'git-worktree' AND state = 'ready'",
          )
          .all(fixture.projectId),
      ).toEqual([]);
    },
  );

  it("creates a burst of 16 coding Sessions in one Project at once", async () => {
    const fixture = await fixtureWith();
    const sessions = await Promise.all(
      Array.from({ length: 16 }, (_, index) =>
        createdSession(fixture, `command_burst_${String(index)}`),
      ),
    );
    const workspaces = new Set(sessions.map((session) => session.workspaceId));
    expect(workspaces.size).toBe(16);
    expect(await registeredWorktrees(fixture)).toHaveLength(17);
    expect(await managedFolders(fixture)).toHaveLength(16);
  });

  it("completes an unknown worktree outcome on a retry with the same command ID", async () => {
    const fixture = await fixtureWith(
      failNext(CONFIRM_THEN_RECONCILE, inWorktree),
    );
    const first = await create(fixture, "command_retry");
    expect(first._tag).toBe("Failure");
    if (first._tag === "Failure")
      expect(first.failure).toMatchObject({
        code: "outcome_unknown",
        retryable: true,
      });
    expect(await managedFolders(fixture)).toHaveLength(1);

    const session = await createdSession(fixture, "command_retry");
    const [folder] = await managedFolders(fixture);
    expect(await registeredWorktrees(fixture)).toEqual([
      fixture.repository,
      expect.stringContaining(`${MANAGED_ROOT}${folder ?? ""}`),
    ]);
    expect(session.worktree?.branch).toBe(`maia/${session.workspaceId}`);
    const replay = await createdSession(fixture, "command_retry");
    expect(replay.id).toBe(session.id);
  });

  it("keeps the worktree of a create whose confirmation failed once, with no orphan", async () => {
    const fixture = await fixtureWith(failNext(1, inWorktree));
    const session = await createdSession(fixture, "command_absorbed");
    expect(await registeredWorktrees(fixture)).toHaveLength(2);
    expect(await managedFolders(fixture)).toHaveLength(1);
    expect(session.worktree?.state).toBe("active");
  });

  it("fails definitely, leaving nothing behind, when the worktree was never added", async () => {
    const fixture = await fixtureWith(failNext(1, worktreeAdd));
    const failed = await create(fixture, "command_never_added");
    expect(failed._tag).toBe("Failure");
    if (failed._tag === "Failure")
      expect(failed.failure).toMatchObject({
        code: "storage_conflict",
        message: "The coding Session worktree was not created: git_failed.",
      });
    expect(await registeredWorktrees(fixture)).toHaveLength(1);
    expect(await managedFolders(fixture)).toHaveLength(0);
    expect(
      await runGit(fixture.repository, ["branch", "--list", "maia/*"]),
    ).toBe("");
    const fresh = await createdSession(fixture, "command_new_id");
    expect(fresh.worktree?.state).toBe("active");
  });
});
