import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { ProcessResourceLaunchRequest } from "../../runtime/process/resource/contract/index.js";
import { executeSessionRequest } from "../application/index.js";

import {
  makeCodingFixture,
  makeRoot,
  removeRoot,
  runGit,
} from "./testing/fixture.js";

vi.setConfig({ testTimeout: 30_000 });

const roots: string[] = [];
const releases: (() => Promise<void>)[] = [];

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

const fixtureWith = async (
  admitRequest?: Parameters<typeof makeCodingFixture>[0]["admitRequest"],
) => {
  const root = await makeRoot();
  roots.push(root);
  const fixture = await makeCodingFixture({
    committed: [["README.md", "fixture\n"]],
    root,
    setup: false,
    ...(admitRequest === undefined ? {} : { admitRequest }),
  });
  releases.push(fixture.release);
  return { ...fixture, root };
};

type Fixture = Awaited<ReturnType<typeof fixtureWith>>;

const create = (fixture: Fixture, commandId: string) =>
  Effect.runPromise(
    Effect.result(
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
            commandId,
            connectionId: fixture.connectionId,
            expectedRevision: "0",
            workspaceId: fixture.workspaceId,
            worktree: { baseRef: "main" },
          },
        },
      ),
    ),
  );

const createdSession = async (fixture: Fixture, commandId: string) => {
  const result = await create(fixture, commandId);
  if (result._tag === "Failure") throw result.failure;
  if (result.success.method !== "session.create")
    throw new Error("Not a create.");
  return result.success.session;
};

/** Worktrees Git registers, the repository's own checkout first. */
const registeredWorktrees = async (fixture: Fixture) => {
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

/** Folders under the Maia-managed root, whether Git knows them or not. */
const managedFolders = async (fixture: Fixture) =>
  readdir(join(fixture.repository, "..", ".maia-worktrees")).catch(() => []);

describe("coding Session creation under load", () => {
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
