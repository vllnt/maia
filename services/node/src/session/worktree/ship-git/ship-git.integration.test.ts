import { mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { executeSessionRequest } from "../../application/index.js";
import {
  makeCodingFixture,
  makeRoot,
  removeRoot,
  type RepositoryFiles,
  runGit,
} from "../testing/fixture.js";

// Real Git processes in a fixture repository: about 2 s idle, more under gate load.
vi.setConfig({ testTimeout: 30_000 });

const roots: string[] = [];
const releases: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(roots.splice(0).map(removeRoot));
});

const AUTHOR = {
  email: "1+octo@users.noreply.github.com",
  name: "Octo",
};

const newRoot = async () => {
  const root = await makeRoot();
  roots.push(root);
  return root;
};

const git = (root: string, ...arguments_: string[]) =>
  runGit(root, arguments_).then((output) => output.trim());

/** A coding Session whose checkout names a github.com remote, and the root of its worktree. */
const makeShipFixture = async (
  committed: RepositoryFiles = [],
  ignored: RepositoryFiles = [],
) => {
  const fixture = await makeCodingFixture({
    committed: [["README.md", "fixture\n"], ...committed],
    ignored,
    root: await newRoot(),
  });
  releases.push(fixture.release);
  await git(
    fixture.repository,
    "remote",
    "add",
    "origin",
    "https://github.com/acme/app.git",
  );
  const created = await Effect.runPromise(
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
          commandId: "command_create",
          connectionId: fixture.connectionId,
          expectedRevision: "0",
          workspaceId: fixture.workspaceId,
          worktree: { baseRef: "main" },
        },
      },
    ),
  );
  if (created.method !== "session.create") throw new Error("Not a create.");
  const identity = await Effect.runPromise(
    fixture.database.readExecutionWorktreeIdentity(created.session.workspaceId),
  );
  return {
    ...fixture,
    branch: `maia/${created.session.workspaceId}`,
    root: identity.rootPath,
    sessionId: created.session.id,
    ship: fixture.service.ship,
  };
};

type ShipFixture = Awaited<ReturnType<typeof makeShipFixture>>;

/** A bare repository at `<origin>/acme/app.git`, the path a push to `acme/app` reaches. */
const makeBareRemote = async () => {
  const origin = await newRoot();
  const bare = join(origin, "acme", "app.git");
  await mkdir(bare, { recursive: true });
  await git(bare, "init", "--quiet", "--bare");
  return { bare, origin: `file://${origin}` };
};

const pushTo = (
  fixture: ShipFixture,
  push: {
    readonly landed?: Effect.Effect<void>;
    readonly origin: string;
    readonly revision: string;
  },
) =>
  fixture.ship.push({
    landed: push.landed ?? Effect.void,
    network: {
      credentialHelper: "!false",
      deadlineMilliseconds: 20_000,
      environment: { ["PATH"]: "/usr/bin:/bin" },
      origin: push.origin,
    },
    remote: "origin",
    repository: "acme/app",
    revision: push.revision,
    sessionId: fixture.sessionId,
  });

const changeWorktree = async (root: string) => {
  await writeFile(join(root, "README.md"), "changed\n", "utf8");
  await writeFile(join(root, "new.txt"), "new\n", "utf8");
};

describe("a Session's ship through Git", () => {
  it("sees a same-size edit whose stat matches the worktree's index entry, in the diff and the ship", async () => {
    const fixture = await makeShipFixture();
    const past = new Date("2026-01-01T00:00:00Z");
    const readme = join(fixture.root, "README.md");
    await git(fixture.root, "config", "core.trustctime", "false");
    await utimes(readme, past, past);
    await git(fixture.root, "update-index", "--refresh");
    const index = join(
      await git(fixture.root, "rev-parse", "--absolute-git-dir"),
      "index",
    );
    await writeFile(readme, "changed\n", "utf8");
    await utimes(readme, past, past);
    await utimes(index, past, past);
    const diff = await Effect.runPromise(
      fixture.service.diff({ sessionId: fixture.sessionId, stat: true }),
    );
    expect(diff.files.map(({ path, status }) => [path, status])).toEqual([
      ["README.md", "modified"],
    ]);
    const snapshot = await Effect.runPromise(
      fixture.ship.read(fixture.sessionId),
    );
    expect(snapshot.files.map(({ path, status }) => [path, status])).toEqual([
      ["README.md", "modified"],
    ]);
  });

  it("leaves a copied file out of the snapshot even when the worktree's own index staged it", async () => {
    const fixture = await makeShipFixture(
      [
        [".gitignore", ".env\n"],
        [".maia/worktree.json", '{"copy":[".env"],"schemaVersion":1}'],
      ],
      [[".env", "TOKEN=fixture\n"]],
    );
    await git(fixture.root, "add", "--force", ".env");
    const snapshot = await Effect.runPromise(
      fixture.ship.read(fixture.sessionId),
    );
    expect(snapshot.files).toEqual([]);
    expect(
      await git(fixture.root, "ls-tree", "-r", "--name-only", snapshot.tree),
    ).not.toContain(".env");
  });

  it("reads the snapshot a commit would hold and leaves the worktree's own index alone", async () => {
    const fixture = await makeShipFixture([
      [".github/pull_request_template.md", "## Summary\n"],
    ]);
    await changeWorktree(fixture.root);
    const snapshot = await Effect.runPromise(
      fixture.ship.read(fixture.sessionId),
    );
    expect(snapshot).toMatchObject({
      behind: 0,
      branch: fixture.branch,
      headRevision: fixture.head,
      remote: "origin",
      repository: "acme/app",
      sessionId: fixture.sessionId,
      template: "## Summary\n",
    });
    expect(snapshot.files.map(({ path, status }) => [path, status])).toEqual([
      ["README.md", "modified"],
      ["new.txt", "added"],
    ]);
    expect(snapshot.tree).not.toBe(snapshot.headTree);
    expect(await runGit(fixture.root, ["status", "--porcelain"])).toBe(
      " M README.md\n?? new.txt\n",
    );
  });

  it("commits the previewed tree once, under the gh account's address, and refuses a moved head", async () => {
    const fixture = await makeShipFixture();
    await changeWorktree(fixture.root);
    const snapshot = await Effect.runPromise(
      fixture.ship.read(fixture.sessionId),
    );
    const commit = {
      author: AUTHOR,
      headRevision: snapshot.headRevision,
      landed: Effect.void,
      message: "Ship the change\n\nWith a body.",
      sessionId: fixture.sessionId,
      tree: snapshot.tree,
    };
    const revision = await Effect.runPromise(fixture.ship.commit(commit));
    expect(await git(fixture.root, "rev-parse", "HEAD")).toBe(revision);
    expect(await git(fixture.root, "rev-parse", "HEAD^")).toBe(fixture.head);
    expect(await git(fixture.root, "log", "-1", "--format=%an <%ae>%n%B")).toBe(
      "Octo <1+octo@users.noreply.github.com>\nShip the change\n\nWith a body.",
    );
    expect(await git(fixture.root, "status", "--porcelain")).toBe("");
    const again = await Effect.runPromise(
      Effect.flip(fixture.ship.commit(commit)),
    );
    expect(again.code).toBe("storage_conflict");
    expect(await git(fixture.root, "rev-parse", "HEAD")).toBe(revision);
    expect(
      await Effect.runPromise(fixture.ship.read(fixture.sessionId)),
    ).toMatchObject({
      headRevision: revision,
      headTree: snapshot.tree,
      parentRevision: fixture.head,
      tree: snapshot.tree,
    });
  });

  it("marks a commit and a push landed before a follow-up step that fails", async () => {
    const fixture = await makeShipFixture();
    await changeWorktree(fixture.root);
    const snapshot = await Effect.runPromise(
      fixture.ship.read(fixture.sessionId),
    );
    const landed: string[] = [];
    const gitDirectory = await git(
      fixture.root,
      "rev-parse",
      "--absolute-git-dir",
    );
    await writeFile(join(gitDirectory, "index.lock"), "");
    const committed = await Effect.runPromise(
      Effect.flip(
        fixture.ship.commit({
          author: AUTHOR,
          headRevision: snapshot.headRevision,
          landed: Effect.sync(() => landed.push("commit")),
          message: "Ship",
          sessionId: fixture.sessionId,
          tree: snapshot.tree,
        }),
      ),
    );
    expect(committed.message).toContain("refresh the worktree index");
    expect(landed).toEqual(["commit"]);
    await rm(join(gitDirectory, "index.lock"));
    const revision = await git(fixture.root, "rev-parse", "HEAD");
    const common = await git(
      fixture.root,
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    );
    const tracking = join(common, "refs", "remotes", "origin", fixture.branch);
    await mkdir(dirname(tracking), { recursive: true });
    await writeFile(`${tracking}.lock`, "");
    const remote = await makeBareRemote();
    const pushed = await Effect.runPromise(
      Effect.flip(
        pushTo(fixture, {
          landed: Effect.sync(() => landed.push("push")),
          origin: remote.origin,
          revision,
        }),
      ),
    );
    expect(pushed.message).toContain("record the pushed branch");
    expect(landed).toEqual(["commit", "push"]);
    expect(
      await git(remote.bare, "rev-parse", `refs/heads/${fixture.branch}`),
    ).toBe(revision);
  });

  it("pushes the branch to the origin's repository, records its tip, and refuses a remote that moved past it", async () => {
    const fixture = await makeShipFixture();
    await changeWorktree(fixture.root);
    const snapshot = await Effect.runPromise(
      fixture.ship.read(fixture.sessionId),
    );
    const revision = await Effect.runPromise(
      fixture.ship.commit({
        author: AUTHOR,
        headRevision: snapshot.headRevision,
        landed: Effect.void,
        message: "Ship",
        sessionId: fixture.sessionId,
        tree: snapshot.tree,
      }),
    );
    const remote = await makeBareRemote();
    await Effect.runPromise(
      pushTo(fixture, { origin: remote.origin, revision }),
    );
    expect(
      await git(remote.bare, "rev-parse", `refs/heads/${fixture.branch}`),
    ).toBe(revision);
    expect(
      await Effect.runPromise(fixture.ship.read(fixture.sessionId)),
    ).toMatchObject({ ahead: 0, behind: 0, remoteRevision: revision });
    const elsewhere = await git(
      fixture.repository,
      "-c",
      "user.name=Maia Test",
      "-c",
      "user.email=maia@example.invalid",
      "commit-tree",
      `${fixture.head}^{tree}`,
      "-p",
      fixture.head,
      "-m",
      "elsewhere",
    );
    await git(
      fixture.repository,
      "push",
      "--quiet",
      "--force",
      `${remote.origin}/acme/app.git`,
      `${elsewhere}:refs/heads/${fixture.branch}`,
    );
    const refused = await Effect.runPromise(
      Effect.flip(pushTo(fixture, { origin: remote.origin, revision })),
    );
    expect(refused.code).toBe("storage_conflict");
    expect(
      await git(remote.bare, "rev-parse", `refs/heads/${fixture.branch}`),
    ).toBe(elsewhere);
  });
});
