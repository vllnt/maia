// Covers Node-start readoption (reconcileSessionActivations) until a readoption scope exists, not create.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  openOwnedDirectory,
  type Readoption,
  RepositoryReadoption,
} from "../../../project-workspace/repository/index.js";
import {
  listRecordedRepositories,
  readoptRenumberedVolumes,
} from "../../../project-workspace/storage/index.js";
import { storeConnection } from "../../../storage/transaction/index.js";
import {
  createdSession,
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
} from "../testing/create-fixture.js";
import { removeRoot, runGit } from "../testing/fixture.js";

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(roots.splice(0).map(removeRoot));
});

describe("a volume a reboot renumbered", () => {
  type Renumbering = {
    /** Each repository's device after the write. */
    readonly after: readonly (readonly [string, number])[];
    /** A recorded repository that does not move. */
    readonly held: readonly (readonly [string, number])[];
    readonly moves: readonly (readonly [string, number, number])[];
    readonly name: string;
    readonly refused: readonly string[];
  };

  it("proves no renumbering for folders the Node recorded on different devices, and leaves out a worktree that does not prove its own", async () => {
    const fixture = await fixtureWith();
    await createdSession(fixture, "command_devices");
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    recordBeforeReboot(database);
    const prove = () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const proof = yield* RepositoryReadoption;
          return yield* proof.prove(
            listRecordedRepositories(storeConnection(database)).recorded,
          );
        }),
      );
    database.exec(`UPDATE execution_worktree_identities
      SET git_directory_device = CAST(git_directory_device AS INTEGER) + 1`);
    expect(await prove()).toEqual([
      {
        kind: "readopt",
        readoption: expect.objectContaining({ worktrees: [] }),
      },
    ]);

    database.exec(`UPDATE repositories
      SET git_common_device = CAST(git_common_device AS INTEGER) + 1`);
    expect(await prove()).toEqual([
      expect.objectContaining({ kind: "refused", reason: "unproven" }),
    ]);
  });

  it("moves nothing and records no event for a repository whose row changed after the proof", async () => {
    const fixture = await fixtureWith();
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    recordBeforeReboot(database);
    const [recorded] = listRecordedRepositories(
      storeConnection(database),
    ).recorded;
    if (recorded === undefined) throw new Error("No repository.");
    const stale: Readoption = {
      from: recorded.rootIdentity.device,
      repository: {
        ...recorded,
        rootIdentity: { ...recorded.rootIdentity, inode: 1n },
      },
      to: recorded.rootIdentity.device - 2n,
      worktrees: [],
    };

    expect(
      await Effect.runPromise(
        fixture.database.readoptRenumberedVolumes.pipe(
          Effect.provideService(RepositoryReadoption, {
            prove: () =>
              Effect.succeed([{ kind: "readopt", readoption: stale }]),
          }),
        ),
      ),
    ).toBe(0);
    expect(readoptedEvents(database)).toEqual([]);
  });

  it("starts with a repository whose recorded time does not read, keeps that one as it was and re-adopts the others", async () => {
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
    const [corrupt] = repositoryDevices(database);
    database
      .prepare(
        "UPDATE repositories SET created_at = 'not a time' WHERE repository_id = ?",
      )
      .run(String(corrupt?.id));

    await start(fixture);
    expect(
      listRecordedRepositories(storeConnection(database)).unreadable,
    ).toEqual([corrupt?.id]);
    expect(readoptedEvents(database)).toEqual([
      expect.objectContaining({ subjectId: "repository_other" }),
    ]);
    const { device } = await identityOf(other);
    expect(repositoryDevices(database)).toEqual([
      corrupt,
      { device, id: "repository_other" },
    ]);
  });

  it("probes a volume that never answers once, refuses its repositories and still re-adopts the others", async () => {
    const fixture = await fixtureWith();
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    recordBeforeReboot(database);
    const hung = join(fixture.root, "hung");
    const volume = await identityOf(fixture.root);
    const device = String(BigInt(volume.device) + 5n);
    [
      ["one", 901],
      ["two", 903],
    ].forEach(([name, inode]) => {
      insertRepository(database, {
        common: { device, inode: String(Number(inode) + 1) },
        id: `repository_${String(name)}`,
        path: join(hung, String(name)),
        root: { device, inode: String(inode) },
      });
    });
    let hungProbes = 0;

    await start(fixture, (path) => {
      if (!path.startsWith(hung)) return openOwnedDirectory(path);
      hungProbes += 1;
      return Effect.never;
    });
    expect(hungProbes).toBe(1);
    expect(readoptedEvents(database)).toEqual([
      expect.objectContaining({ subject: "repository" }),
    ]);
    expect(repositoryDevices(database).slice(1)).toEqual([
      { device, id: "repository_one" },
      { device, id: "repository_two" },
    ]);
  });

  it("re-adopts a repository and keeps as it was the worktree whose new identity another live worktree holds", async () => {
    const fixture = await fixtureWith();
    await createdSession(fixture, "command_held");
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    recordBeforeReboot(database);
    const before = worktreeRow(database);
    const { device } = await identityOf(fixture.repository);
    // A live worktree recorded on the volume's new number, with the Session worktree's inodes.
    database.exec("PRAGMA foreign_keys = OFF");
    database
      .prepare(
        `INSERT INTO execution_worktree_identities (checkout_id, workspace_id,
          repository_id, instance_id, root_path, root_path_key, root_device,
          root_inode, git_directory, git_directory_key, git_directory_device,
          git_directory_inode, git_common_directory, git_common_device,
          git_common_inode, branch, base_revision, head_revision, dirty,
          ownership_kind, lifecycle_state, revision, observed_at, created_at,
          updated_at)
         SELECT 'checkout_held', 'workspace_held', repository_id,
          'instance_held', root_path || '-held', root_path_key || '-held',
          :device, root_inode, git_directory || '-held',
          git_directory_key || '-held', :device, git_directory_inode,
          git_common_directory, :device, git_common_inode, branch,
          base_revision, head_revision, dirty, ownership_kind,
          lifecycle_state, revision, observed_at, created_at, updated_at
         FROM execution_worktree_identities`,
      )
      .run({ device });

    await start(fixture);
    expect(readoptedEvents(database)).toEqual([
      expect.objectContaining({ subject: "repository" }),
    ]);
    expect(worktreeRow(database)).toEqual(before);
  });

  it.each<Renumbering>([
    {
      after: [
        ["a", 102],
        ["b", 101],
      ],
      held: [],
      moves: [
        ["a", 101, 102],
        ["b", 102, 101],
      ],
      name: "two volumes that swapped numbers",
      refused: [],
    },
    {
      after: [
        ["a", 102],
        ["b", 103],
        ["c", 101],
      ],
      held: [],
      moves: [
        ["a", 101, 102],
        ["b", 102, 103],
        ["c", 103, 101],
      ],
      name: "three volumes whose numbers went round",
      refused: [],
    },
    {
      after: [
        ["a", 102],
        ["b", 103],
      ],
      held: [],
      moves: [
        ["a", 101, 102],
        ["b", 102, 103],
      ],
      name: "a chain of renumbered volumes",
      refused: [],
    },
    {
      after: [
        ["a", 101],
        ["b", 102],
      ],
      held: [["b", 102]],
      moves: [["a", 101, 102]],
      name: "nothing onto the number an unrelated record holds",
      refused: ["a"],
    },
  ])(
    "re-adopts $name, for repositories that share inodes, in one write",
    async ({ after, held, moves, refused }) => {
      const fixture = await fixtureWith();
      using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
      [...moves, ...held].forEach(([name, device]) => {
        insertRepository(database, {
          common: { device: String(device), inode: "901" },
          id: `repository_${name}`,
          path: join(fixture.root, name),
          root: { device: String(device), inode: "900" },
        });
      });
      const store = storeConnection(database);
      const { recorded } = listRecordedRepositories(store);
      const readoptions = moves.map(([name, from, to]): Readoption => {
        const repository = recorded.find(
          ({ repositoryId }) => repositoryId === `repository_${name}`,
        );
        if (repository === undefined) throw new Error(`No ${name}.`);
        return {
          from: BigInt(from),
          repository,
          to: BigInt(to),
          worktrees: [],
        };
      });
      const events: unknown[] = [];

      expect(
        readoptRenumberedVolumes({
          append: (event) => events.push(event),
          readoptions,
          recordedAt: "2026-12-16T00:00:00.000Z",
          store,
        }),
      ).toEqual({
        moved: moves.length - refused.length,
        refused: refused.map((name) => ({
          reason: "identity_conflict",
          subject: "repository",
          subjectId: `repository_${name}`,
        })),
      });
      expect(events).toHaveLength(moves.length - refused.length);
      expect(repositoryDevices(database)).toEqual(
        expect.arrayContaining(
          after.map(([name, device]) => ({
            device: String(device),
            id: `repository_${name}`,
          })),
        ),
      );
    },
  );

  it("fails the whole write, and moves nothing, on a store failure that is not another recorded identity", async () => {
    const fixture = await fixtureWith();
    using database = new DatabaseSync(join(fixture.root, "maia.sqlite"));
    recordBeforeReboot(database);
    const before = repositoryDevices(database);
    // A constraint other than UNIQUE, on this connection alone.
    const store = storeConnection(database);
    const [repository] = listRecordedRepositories(store).recorded;
    if (repository === undefined) throw new Error("No repository.");
    const from = repository.rootIdentity.device;
    // It refuses the move to the new device alone, after the row staged.
    database.exec(`CREATE TEMP TRIGGER refuse_update
      BEFORE UPDATE ON main.repositories
      WHEN NEW.root_device = '${String(from - 2n)}'
      BEGIN SELECT RAISE(ABORT, 'refused'); END`);

    const events: unknown[] = [];
    expect(() =>
      readoptRenumberedVolumes({
        append: (event) => events.push(event),
        readoptions: [{ from, repository, to: from - 2n, worktrees: [] }],
        recordedAt: "2026-12-16T00:00:00.000Z",
        store,
      }),
    ).toThrow("refused");
    expect(events).toEqual([]);
    expect(repositoryDevices(database)).toEqual(before);
  });
});
