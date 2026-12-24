import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { executeSessionRequest } from "../../application/index.js";
import { sessionStartRequestDigest } from "../../storage/record/index.js";
import { actorId, removeRoot, runGit } from "../testing/fixture.js";
import {
  archive,
  archived,
  createCoding,
  diff,
  exists,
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

const commitAll = async (root: string, message: string) => {
  await runGit(root, ["add", "--all"]);
  await runGit(root, [
    "-c",
    "user.name=Maia Test",
    "-c",
    "user.email=maia@example.invalid",
    "commit",
    "--quiet",
    "-m",
    message,
  ]);
};

describe("coding Session worktrees", () => {
  it("archives a Session without a worktree: it stops and keeps nothing", async () => {
    const fixture = await fixtureWith();
    const created = await Effect.runPromise(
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
            commandId: "command_create_reader",
            connectionId: fixture.connectionId,
            expectedRevision: "0",
            workspaceId: fixture.workspaceId,
          },
        },
      ),
    );
    if (created.method !== "session.create") throw new Error("Not a create.");
    const archived = await archive(
      fixture,
      created.session.id,
      created.session.revision,
    );
    if (archived.method !== "session.archive")
      throw new Error("Not an archive.");
    expect(archived.archive).toBeUndefined();
    expect(archived.session).toMatchObject({ state: "stopped" });
    expect(archived.session.worktree).toBeUndefined();
    const replay = await archive(
      fixture,
      created.session.id,
      created.session.revision,
    );
    expect(replay).toMatchObject({ delivery: "duplicate" });
  });

  it("archives a started Session without a worktree: the durable stop comes first", async () => {
    const fixture = await fixtureWith();
    const created = await Effect.runPromise(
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
            commandId: "command_create_runner",
            connectionId: fixture.connectionId,
            expectedRevision: "0",
            workspaceId: fixture.workspaceId,
          },
        },
      ),
    );
    if (created.method !== "session.create") throw new Error("Not a create.");
    const start = {
      commandId: "command_start_runner",
      expectedRevision: created.session.revision,
      sessionId: created.session.id,
    };
    const started = await Effect.runPromise(
      fixture.database.startSession({
        actorId,
        parameters: start,
        requestDigest: sessionStartRequestDigest(start),
      }),
    );
    expect(started.session.state).toBe("starting");
    const archived = await archive(
      fixture,
      created.session.id,
      started.session.revision,
    );
    if (archived.method !== "session.archive")
      throw new Error("Not an archive.");
    expect(archived.archive).toBeUndefined();
    expect(archived.session.state).toBe("stopped");
    const events = await Effect.runPromise(
      fixture.database.listSessionEvents({
        afterSessionCursor: "0",
        limit: 32,
        sessionId: created.session.id,
      }),
    );
    expect(
      events.items
        .map((event) => event.eventType)
        .filter((type) => type === "session.stopped"),
    ).toHaveLength(2);
  });

  it("archives: commits the work to the kept branch, refuses a restart and prunes with a proof", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await writeFile(join(root, "work.txt"), "done\n", "utf8");
    const archived = await archive(fixture, session.id, session.revision);
    if (archived.method !== "session.archive")
      throw new Error("Not an archive.");
    expect(archived.archive?.snapshot).toBe("committed");
    expect(archived.session).toMatchObject({
      state: "stopped",
      worktree: { state: "archived" },
    });
    const branch = session.worktree?.branch ?? "";
    expect(
      await runGit(fixture.repository, ["show", `${branch}:work.txt`]),
    ).toBe("done\n");
    const replay = await archive(fixture, session.id, session.revision);
    expect(replay).toMatchObject({ delivery: "duplicate" });
    const afterArchive = await diff(fixture, session.id, true);
    expect(afterArchive.files).toEqual([
      { deletions: 0, insertions: 1, path: "work.txt", status: "added" },
    ]);
    await expect(
      Effect.runPromise(
        fixture.database.startSession({
          actorId,
          parameters: {
            commandId: "command_restart",
            expectedRevision: archived.session.revision,
            sessionId: session.id,
          },
          requestDigest: sessionStartRequestDigest({
            commandId: "command_restart",
            expectedRevision: archived.session.revision,
            sessionId: session.id,
          }),
        }),
      ),
    ).rejects.toMatchObject({ code: "storage_conflict" });
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(1);
    expect(await exists(root)).toBe(false);
    expect(
      await runGit(fixture.repository, ["worktree", "list"]),
    ).not.toContain(root);
    expect(
      await runGit(fixture.repository, ["rev-parse", "--verify", branch]),
    ).toBe(`${archived.archive?.branchRevision ?? ""}\n`);
    const events = await Effect.runPromise(
      fixture.database.listSessionEvents({
        afterSessionCursor: "0",
        limit: 32,
        sessionId: session.id,
      }),
    );
    const removed = events.items.find(
      (event) => event.eventType === "session.worktree.removed",
    );
    expect(removed?.payload).toMatchObject({ branch });
    const { session: shown } = await Effect.runPromise(
      fixture.database.showSession(session.id),
    );
    expect(shown.worktree?.state).toBe("removed");
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(0);
  });

  it("keeps the checkout of an archived Session when a lost manager create discards its Workspace", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await archive(fixture, session.id, session.revision);
    await Effect.runPromise(fixture.service.discard(session.workspaceId));
    expect(await exists(root)).toBe(true);
    expect(await runGit(fixture.repository, ["worktree", "list"])).toContain(
      root,
    );
  });

  it("reports the snapshot it made when an archive is retried after a crash", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await writeFile(join(root, "work.txt"), "done\n", "utf8");
    const record = await Effect.runPromise(
      fixture.database.sessionWorktrees.read(session.id),
    );
    if (record === undefined) throw new Error("No worktree record.");
    const first = await Effect.runPromise(fixture.service.snapshot(record));
    const archived = await archive(fixture, session.id, session.revision);
    if (archived.method !== "session.archive") throw new Error("No archive.");
    expect(archived.archive).toMatchObject({
      branchRevision: first.branchRevision,
      snapshot: "committed",
    });
  });

  it("never prunes an archived worktree that changed after its snapshot", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await archive(fixture, session.id, session.revision);
    await writeFile(join(root, "late.txt"), "a person kept working\n", "utf8");
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(0);
    expect(await readFile(join(root, "late.txt"), "utf8")).toBe(
      "a person kept working\n",
    );
  });
});

describe("per-Session worktrees (DF row D)", () => {
  it("D3 archives a clean Session, prunes its worktree folder and keeps the branch at its tip", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture, requestedBranch(KPI_BRANCH));
    const root = await worktreeRoot(fixture, session.workspaceId);
    const result = await archived(fixture, session);
    expect(result.archive).toMatchObject({
      branchRevision: fixture.head,
      snapshot: "clean",
    });
    expect(await exists(root)).toBe(true);
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(1);
    expect(await exists(root)).toBe(false);
    expect(await registeredPaths(fixture)).toEqual([fixture.repository]);
    expect(await maiaBranches(fixture)).toBe(`${KPI_BRANCH} ${fixture.head}\n`);
  });

  it("D3 keeps committed, unpushed work reachable on the branch after the worktree is pruned", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture, requestedBranch(KPI_BRANCH));
    const root = await worktreeRoot(fixture, session.workspaceId);
    await writeFile(
      join(root, "work.txt"),
      "committed by the worker\n",
      "utf8",
    );
    await commitAll(root, "worker commit");
    const tip = await gitLine(root, ["rev-parse", "HEAD"]);
    expect(tip).not.toBe(fixture.head);
    const result = await archived(fixture, session);
    expect(result.archive).toMatchObject({
      branchRevision: tip,
      snapshot: "clean",
    });
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(1);
    expect(await exists(root)).toBe(false);
    expect(await runGit(fixture.repository, ["remote"])).toBe("");
    expect(await maiaBranches(fixture)).toBe(`${KPI_BRANCH} ${tip}\n`);
    expect(
      await runGit(fixture.repository, ["show", `${KPI_BRANCH}:work.txt`]),
    ).toBe("committed by the worker\n");
  });

  it("D3 never prunes a dirty worktree and keeps a late commit reachable once it is pruned", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture, requestedBranch(KPI_BRANCH));
    const root = await worktreeRoot(fixture, session.workspaceId);
    await archived(fixture, session);
    await writeFile(join(root, "README.md"), "edited after archive\n", "utf8");
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(0);
    expect(await exists(root)).toBe(true);
    expect(await registeredPaths(fixture)).toContain(root);
    expect(await readFile(join(root, "README.md"), "utf8")).toBe(
      "edited after archive\n",
    );
    await commitAll(root, "late commit");
    const tip = await gitLine(root, ["rev-parse", "HEAD"]);
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(1);
    expect(await exists(root)).toBe(false);
    expect(await maiaBranches(fixture)).toBe(`${KPI_BRANCH} ${tip}\n`);
    expect(
      await runGit(fixture.repository, ["show", `${KPI_BRANCH}:README.md`]),
    ).toBe("edited after archive\n");
  });
});
