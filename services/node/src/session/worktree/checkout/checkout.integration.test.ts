import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import { createSessionRequest } from "../../application/index.js";
import { removeRoot, runGit } from "../testing/fixture.js";
import {
  archived,
  createCoding,
  exists,
  type Fixture,
  fixtureWith,
  gitLine,
  KPI_BRANCH,
  maiaBranches,
  registeredPaths,
  releases,
  requestedBranch,
  roots,
  worktreeRoot,
} from "../testing/worktree-fixture.js";

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(roots.splice(0).map(removeRoot));
});

const usedBranchMessage = (branch: string) =>
  `The branch ${branch} is already used by a worktree of this repository.`;

/** Every path a checkout changed, untracked ones too. */
const changedPaths = (root: string) =>
  runGit(root, ["status", "--porcelain", "--untracked-files=all"]);

const managedFolders = (fixture: Fixture) =>
  readdir(join(fixture.repository, "..", ".maia-worktrees")).catch(() => []);

const inside = (parent: string, child: string) =>
  child === parent || child.startsWith(`${parent}${sep}`);

describe("per-Session worktrees (DF row D)", () => {
  it("D1 creates a coding Session on the requested branch at the base revision", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture, requestedBranch(KPI_BRANCH));
    const root = await worktreeRoot(fixture, session.workspaceId);
    expect(root).toContain("/.maia-worktrees/");
    expect(await gitLine(root, ["branch", "--show-current"])).toBe(KPI_BRANCH);
    expect(await gitLine(root, ["rev-parse", "HEAD"])).toBe(fixture.head);
    expect(await readFile(join(root, "README.md"), "utf8")).toBe("fixture\n");
    const { session: shown } = await Effect.runPromise(
      fixture.database.showSession(session.id),
    );
    expect(shown.worktree).toMatchObject({
      baseRef: "main",
      baseRevision: fixture.head,
      branch: KPI_BRANCH,
      state: "active",
    });
    expect(await maiaBranches(fixture)).toBe(`${KPI_BRANCH} ${fixture.head}\n`);
  });

  it("D1 refuses a branch a live worktree holds and leaves no Session, worktree or branch behind", async () => {
    const fixture = await fixtureWith();
    const first = await createCoding(fixture, requestedBranch(KPI_BRANCH));
    const paths = await registeredPaths(fixture);
    const branches = await maiaBranches(fixture);
    expect(paths).toHaveLength(2);
    await expect(
      createCoding(fixture, {
        commandId: "command_create_again",
        ...requestedBranch(KPI_BRANCH),
      }),
    ).rejects.toMatchObject({
      code: "storage_conflict",
      message: usedBranchMessage(KPI_BRANCH),
    });
    expect(await registeredPaths(fixture)).toEqual(paths);
    expect(await maiaBranches(fixture)).toBe(branches);
    expect(await managedFolders(fixture)).toHaveLength(1);
    const listed = await Effect.runPromise(fixture.database.listSessions({}));
    expect(listed.items.map((item) => item.id)).toEqual([first.id]);
    const retried = await createCoding(fixture, {
      commandId: "command_create_again",
      ...requestedBranch("maia/df-d-free"),
    });
    expect(retried.worktree?.branch).toBe("maia/df-d-free");
  });

  it("D1 refuses a branch Git already has and leaves no Session, worktree or moved branch behind", async () => {
    const fixture = await fixtureWith();
    await runGit(fixture.repository, ["branch", "maia/df-d-manual", "main"]);
    const branches = await maiaBranches(fixture);
    await expect(
      createCoding(fixture, requestedBranch("maia/df-d-manual")),
    ).rejects.toMatchObject({
      code: "storage_conflict",
      message: "The coding Session worktree was not created: branch_conflict.",
    });
    expect(await maiaBranches(fixture)).toBe(branches);
    expect(await registeredPaths(fixture)).toEqual([fixture.repository]);
    expect(await managedFolders(fixture)).toHaveLength(0);
    const listed = await Effect.runPromise(fixture.database.listSessions({}));
    expect(listed.items).toEqual([]);
  });

  it("D1 refuses the kept branch of a pruned Session by name and leaves it where it was", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture, requestedBranch(KPI_BRANCH));
    await archived(fixture, session);
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(1);
    const branches = await maiaBranches(fixture);
    expect(branches).toBe(`${KPI_BRANCH} ${fixture.head}\n`);
    await expect(
      createCoding(fixture, {
        commandId: "command_create_kept",
        ...requestedBranch(KPI_BRANCH),
      }),
    ).rejects.toMatchObject({
      code: "storage_conflict",
      message: usedBranchMessage(KPI_BRANCH),
    });
    expect(await maiaBranches(fixture)).toBe(branches);
    expect(await registeredPaths(fixture)).toEqual([fixture.repository]);
    expect(await managedFolders(fixture)).toHaveLength(0);
    const listed = await Effect.runPromise(fixture.database.listSessions({}));
    expect(listed.items.map((item) => item.id)).toEqual([session.id]);
  });

  it("D1 never reuses a create for the same command ID with another branch", async () => {
    const fixture = await fixtureWith();
    const first = await createCoding(fixture, requestedBranch(KPI_BRANCH));
    const replay = await createCoding(fixture, requestedBranch(KPI_BRANCH));
    expect(replay.id).toBe(first.id);
    await expect(
      createCoding(fixture, requestedBranch("maia/df-d-other")),
    ).rejects.toMatchObject({
      code: "storage_conflict",
      message: "The command identifier was already used for different input.",
    });
    expect(await maiaBranches(fixture)).toBe(`${KPI_BRANCH} ${fixture.head}\n`);
    expect(await registeredPaths(fixture)).toHaveLength(2);
  });

  it("D2 gives two coding Sessions of one Workspace disjoint worktrees and branches", async () => {
    const fixture = await fixtureWith();
    const first = await createCoding(fixture, {
      commandId: "command_d2_default",
    });
    const second = await createCoding(fixture, {
      commandId: "command_d2_named",
      ...requestedBranch("maia/df-d-second"),
    });
    const firstRoot = await worktreeRoot(fixture, first.workspaceId);
    const secondRoot = await worktreeRoot(fixture, second.workspaceId);
    const roots = [fixture.repository, firstRoot, secondRoot];
    expect(new Set(roots).size).toBe(3);
    const nested = roots.flatMap((parent) =>
      roots
        .filter((child) => child !== parent && inside(parent, child))
        .map((child) => [parent, child]),
    );
    expect(nested).toEqual([]);
    expect(first.worktree?.branch).toBe(`maia/${first.workspaceId}`);
    expect(second.worktree?.branch).toBe("maia/df-d-second");
    expect(await gitLine(secondRoot, ["branch", "--show-current"])).toBe(
      "maia/df-d-second",
    );

    await writeFile(join(firstRoot, "only-in-first.txt"), "one\n", "utf8");
    await writeFile(join(secondRoot, "only-in-second.txt"), "two\n", "utf8");
    expect(await exists(join(secondRoot, "only-in-first.txt"))).toBe(false);
    expect(await exists(join(firstRoot, "only-in-second.txt"))).toBe(false);
    expect(await exists(join(fixture.repository, "only-in-first.txt"))).toBe(
      false,
    );
    expect(await exists(join(fixture.repository, "only-in-second.txt"))).toBe(
      false,
    );
    expect(await changedPaths(firstRoot)).toBe("?? only-in-first.txt\n");
    expect(await changedPaths(secondRoot)).toBe("?? only-in-second.txt\n");
    expect(await changedPaths(fixture.repository)).toBe("");
  });

  it("discards a child's git checkout on disk and in SQLite when create refuses for wider tools, tree caps, or a link cycle", async () => {
    const fixture = await fixtureWith();
    const parent = await createCoding(fixture, {
      commandId: "command_create_parent_tools",
      tools: ["board"],
    });
    const parentRoot = await worktreeRoot(fixture, parent.workspaceId);
    const services = {
      database: fixture.database,
      inspector: fixture.inspector,
      runtime: { maiaVersion: "0", runtimeDirectory: fixture.root },
      worktrees: fixture.service,
    };
    const childCreator = {
      actorId: "actor_session_parent",
      parentSessionId: parent.id,
    };

    const widerRefusal = await Effect.runPromise(
      createSessionRequest(
        services,
        {
          method: "session.create",
          parameters: {
            commandId: "command_create_child_wider_tools",
            connectionId: fixture.connectionId,
            expectedRevision: "0",
            tools: ["pulls"],
            workspaceId: parent.workspaceId,
            worktree: { baseRef: "main" },
          },
        },
        childCreator,
      ).pipe(Effect.flip),
    );
    expect(widerRefusal).toMatchObject({
      code: "session_spawn_wider",
      message: expect.stringContaining("pulls") as string,
    });
    expect(await exists(parentRoot)).toBe(true);
    expect(await registeredPaths(fixture)).toEqual([
      fixture.repository,
      parentRoot,
    ]);

    // Cross-branch tree-cap and link-cycle refusals inside createSession also discard their provisioned git checkouts.
    const refusalCodes = [
      "spawn_concurrency_exceeded",
      "spawn_fan_out_exceeded",
      "storage_corrupt",
    ] as const;
    await Effect.runPromise(
      Effect.forEach(refusalCodes, (code) =>
        createSessionRequest(
          {
            ...services,
            database: {
              ...fixture.database,
              createSession: () =>
                Effect.fail(makeNodeRuntimeError(code, `Simulated ${code}.`)),
            },
          },
          {
            method: "session.create",
            parameters: {
              commandId: `command_create_child_${code}`,
              connectionId: fixture.connectionId,
              expectedRevision: "0",
              workspaceId: parent.workspaceId,
              worktree: { baseRef: "main" },
            },
          },
          childCreator,
        ).pipe(
          Effect.flip,
          Effect.tap((error) =>
            Effect.sync(() => {
              // The message names the step when another error wins, as storage_failed once did on CI.
              expect({ code: error.code, message: error.message }).toEqual({
                code,
                message: `Simulated ${code}.`,
              });
            }),
          ),
        ),
      ),
    );
    expect(await registeredPaths(fixture)).toEqual([
      fixture.repository,
      parentRoot,
    ]);
    const { items } = await Effect.runPromise(
      fixture.database.listWorkspaces({
        limit: 20,
        projectId: fixture.projectId,
      }),
    );
    expect(
      items
        .filter(({ state }) => state === "ready")
        .map(({ id }) => id)
        .toSorted(),
    ).toEqual([fixture.workspaceId, parent.workspaceId].toSorted());
    const discardedWorkspaces = items.filter(({ state }) => state !== "ready");
    expect(discardedWorkspaces).toHaveLength(4);
    const identities = await Effect.runPromise(
      Effect.forEach(discardedWorkspaces, ({ id }) =>
        fixture.database.readExecutionWorktreeIdentity(id),
      ),
    );
    expect(identities.map(({ lifecycleState }) => lifecycleState)).toEqual([
      "removed",
      "removed",
      "removed",
      "removed",
    ]);
  });
});
