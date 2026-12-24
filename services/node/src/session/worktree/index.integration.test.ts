// Covers Node-start readoption (reconcileSessionActivations) until a readoption scope exists, not create.
import { mkdir, rename, symlink, unlink } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { verifyProcessLaunchAuthority } from "../../runtime/process/resource/launch/index.js";
import { inImmediateTransaction } from "../../storage/transaction/index.js";
import { readLiveTerminalLaunchContext } from "../../terminal/storage/live/index.js";
import { appendNodeStarted } from "../../webhooks/index.js";

import {
  create,
  createdSession,
  type Fixture,
  fixtureWith,
  identityOf,
  insertRepository,
  readoptedEvents,
  recordBeforeReboot,
  releases,
  repositoryDevices,
  roots,
  start,
  worktreeRow,
} from "./testing/create-fixture.js";
import { removeRoot, runGit } from "./testing/fixture.js";

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(roots.splice(0).map(removeRoot));
});

/** A coding Session create's refusal code, or its method once it succeeds. */
const createdOrRefused = (fixture: Fixture, commandId: string) =>
  create(fixture, commandId).then((result) =>
    result._tag === "Failure" ? result.failure.code : result.success.method,
  );

/** What a Terminal launch in `workspaceId` checks at the process boundary: its refusal code, or none. */
const terminalLaunch = (database: DatabaseSync, workspaceId: string) => {
  const context = readLiveTerminalLaunchContext(database, workspaceId);
  return Effect.runPromise(
    Effect.result(
      verifyProcessLaunchAuthority({
        arguments_: [],
        environment: {},
        executable: "/bin/sh",
        limits: {
          maximumCpuTimeMilliseconds: 1000,
          maximumMemoryBytes: 1024 * 1024,
          maximumProcessCount: 1,
          maximumWallTimeMilliseconds: 1000,
        },
        owner: {
          commandId: "command_terminal_launch",
          kind: "interactive-terminal",
          terminalId: "terminal_01",
          workspaceId,
        },
        repositoryAuthority: {
          gitCommonDevice: context.gitCommonDirectoryIdentity.device.toString(),
          gitCommonDirectory: context.gitCommonDirectory,
          gitCommonInode: context.gitCommonDirectoryIdentity.inode.toString(),
          rootDevice: context.rootIdentity.device.toString(),
          rootInode: context.rootIdentity.inode.toString(),
          rootPath: context.rootPath,
        },
        selectedTier: "local_user_interactive_terminal",
        standardInput: "ignore",
        streamLimits: {
          maximumDataChunkBytes: 1024,
          maximumPendingInputBytes: 1024,
          maximumPendingOutputBytes: 1024,
        },
        workingDirectory: context.rootPath,
      }),
    ),
  ).then((result) =>
    result._tag === "Failure" ? result.failure.code : "admitted",
  );
};

describe("a volume a reboot renumbered", () => {
  it("re-adopts the Project and its Session worktree at the Node's start, so Session create and a Terminal launch work again", async () => {
    const fixture = await fixtureWith();
    expect(await createdOrRefused(fixture, "command_before_reboot")).toBe(
      "session.create",
    );
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    const worktree = worktreeRow(database);
    const [repository] = repositoryDevices(database);
    recordBeforeReboot(database);

    expect(await createdOrRefused(fixture, "command_stuck")).toBe(
      "repository_invalid",
    );
    expect(await terminalLaunch(database, fixture.workspaceId)).toBe(
      "repository_invalid",
    );
    expect(await terminalLaunch(database, worktree.id)).toBe(
      "repository_invalid",
    );

    await start(fixture);
    expect(await createdOrRefused(fixture, "command_after_reboot")).toBe(
      "session.create",
    );
    expect(await terminalLaunch(database, fixture.workspaceId)).toBe(
      "admitted",
    );
    expect(await terminalLaunch(database, worktree.id)).toBe("admitted");
    const root = await identityOf(fixture.repository);
    const common = await identityOf(join(fixture.repository, ".git"));
    const fromDevice = String(BigInt(root.device) + 2n);
    expect(readoptedEvents(database)).toEqual([
      {
        fromDevice,
        gitCommonInode: common.inode,
        rootInode: root.inode,
        subject: "repository",
        subjectId: repository?.id,
        toDevice: root.device,
      },
      expect.objectContaining({
        fromDevice,
        gitCommonInode: common.inode,
        gitDirectoryInode: expect.any(String),
        subject: "worktree",
        toDevice: root.device,
      }),
    ]);
    await start(fixture);
    expect(readoptedEvents(database)).toHaveLength(2);
  });

  it("makes ready again a Session worktree that read as moved only because of the renumbering, and leaves a removed one as it was", async () => {
    const fixture = await fixtureWith();
    await createdSession(fixture, "command_moved");
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    recordBeforeReboot(database);
    database.exec(
      "UPDATE execution_worktree_identities SET lifecycle_state = 'moved'",
    );

    await start(fixture);
    expect(worktreeRow(database).state).toBe("ready");
    expect(readoptedEvents(database)).toEqual([
      expect.objectContaining({ subject: "repository" }),
      expect.objectContaining({ previousState: "moved", subject: "worktree" }),
    ]);

    recordBeforeReboot(database);
    database.exec(
      "UPDATE execution_worktree_identities SET lifecycle_state = 'removed'",
    );
    const removed = worktreeRow(database);
    await start(fixture);
    expect(worktreeRow(database)).toEqual(removed);
    expect(readoptedEvents(database).slice(2)).toEqual([
      expect.objectContaining({ subject: "repository" }),
    ]);
  });

  it("still reports the crash of the run before when the start re-adopts a volume first", async () => {
    const fixture = await fixtureWith();
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    // The run before started and never wrote node.stopping: it crashed.
    inImmediateTransaction(database, () => {
      appendNodeStarted(database, "2026-12-16T00:00:00.000Z");
    });
    recordBeforeReboot(database);

    await start(fixture);
    inImmediateTransaction(database, () => {
      appendNodeStarted(database, "2026-12-16T00:01:00.000Z");
    });
    expect(readoptedEvents(database)).toHaveLength(1);
    const [started] = database
      .prepare(
        "SELECT payload_json AS payload FROM domain_events WHERE event_type = 'node.started' ORDER BY rowid DESC LIMIT 1",
      )
      .all();
    expect(JSON.parse(String(started?.payload))).toEqual({
      previousShutdown: "unclean",
    });
  });

  it("re-adopts every other repository when one would collide with a recorded identity, and keeps that one as it was", async () => {
    const fixture = await fixtureWith();
    const other = join(fixture.root, "other");
    await mkdir(other, { mode: 0o700 });
    await runGit(other, ["init", "--quiet"]);
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    insertRepository(database, {
      common: await identityOf(join(other, ".git")),
      id: "repository_other",
      path: other,
      root: await identityOf(other),
    });
    recordBeforeReboot(database);
    const before = repositoryDevices(database);
    // A row recorded on the volume's new number, with the Project root's inode.
    insertRepository(database, {
      common: { device: "1", inode: "1" },
      id: "repository_gone",
      path: join(fixture.root, "gone"),
      root: await identityOf(fixture.repository),
    });

    await start(fixture);
    expect(readoptedEvents(database)).toEqual([
      expect.objectContaining({ subjectId: "repository_other" }),
    ]);
    const { device } = await identityOf(other);
    expect(repositoryDevices(database).slice(0, 2)).toEqual([
      before[0],
      { device, id: "repository_other" },
    ]);
  });

  it("re-adopts nothing of a Project whose root is another folder now, not even a Session worktree whose own folders kept their inodes", async () => {
    const fixture = await fixtureWith();
    await createdSession(fixture, "command_replaced");
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    const worktree = worktreeRow(database);
    recordBeforeReboot(database);
    const old = `${fixture.repository}-old`;
    await rename(fixture.repository, old);
    await mkdir(fixture.repository, { mode: 0o700 });
    await rename(join(old, ".git"), join(fixture.repository, ".git"));
    // A record made after the root's birth: the inode alone refuses this root.
    database.exec(
      "UPDATE repositories SET created_at = '2999-01-01T00:00:00.000Z'",
    );

    await start(fixture);
    expect(readoptedEvents(database)).toEqual([]);
    expect(await terminalLaunch(database, worktree.id)).toBe(
      "repository_invalid",
    );
  });

  it("re-adopts nothing for a root a link replaced, or reached through a linked parent folder, and every check still refuses it", async () => {
    const fixture = await fixtureWith();
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    recordBeforeReboot(database);
    const moved = `${fixture.repository}-moved`;
    await rename(fixture.repository, moved);
    await symlink(moved, fixture.repository, "dir");

    await start(fixture);
    expect(await createdOrRefused(fixture, "command_swapped")).toBe(
      "repository_invalid",
    );
    expect(await terminalLaunch(database, fixture.workspaceId)).toBe(
      "repository_invalid",
    );
    expect(readoptedEvents(database)).toEqual([]);

    await unlink(fixture.repository);
    await rename(moved, fixture.repository);
    const real = `${fixture.root}-real`;
    roots.push(real);
    await rename(fixture.root, real);
    await symlink(real, fixture.root, "dir");
    await start(fixture);
    expect(readoptedEvents(database)).toEqual([]);
  });

  it("re-adopts nothing for a root born after the Node recorded it", async () => {
    const fixture = await fixtureWith();
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    recordBeforeReboot(database);
    database.exec(
      "UPDATE repositories SET created_at = '2000-01-01T00:00:00.000Z'",
    );

    await start(fixture);
    expect(readoptedEvents(database)).toEqual([]);
  });
});
