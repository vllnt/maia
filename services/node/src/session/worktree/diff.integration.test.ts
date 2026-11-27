import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type {
  SessionCreateParameters,
  WorkspaceBranchesListParameters,
} from "@maiaos/protocol";
import { Effect, Logger } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { executeSessionRequest } from "../application/index.js";

import {
  makeCodingFixture,
  makeRoot,
  removeRoot,
  runGit,
} from "./testing/fixture.js";

// Real Git processes in a fixture repository: about 2 s idle, more under gate load.
vi.setConfig({ testTimeout: 30_000 });

const roots: string[] = [];
const releases: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(roots.splice(0).map(removeRoot));
});

const TOKEN = "ghp_wtaFixtureSecret0123456789";

const makeFixture = async () => {
  const root = await makeRoot();
  roots.push(root);
  const fixture = await makeCodingFixture({
    committed: [["README.md", "fixture\n"]],
    root,
  });
  releases.push(fixture.release);
  return { ...fixture, root };
};

type Fixture = Awaited<ReturnType<typeof makeFixture>>;

const git = (root: string, ...arguments_: string[]) =>
  runGit(root, arguments_).then((output) => output.trim());

const commitFile = async (root: string, name: string) => {
  await writeFile(join(root, name), `${name}\n`, "utf8");
  await git(root, "add", name);
  await git(
    root,
    "-c",
    "user.name=Maia Test",
    "-c",
    "user.email=maia@example.invalid",
    "commit",
    "--quiet",
    "-m",
    name,
  );
  return git(root, "rev-parse", "HEAD");
};

/** A chain of commits on top of `parent` that no branch holds, as a fetch leaves on a remote-tracking ref. */
const commitChain = async (root: string, parent: string, length: number) => {
  const tree = await git(root, "rev-parse", `${parent}^{tree}`);
  return Array.from({ length }, (_, index) => index).reduce(
    async (previous, index) =>
      git(
        root,
        "-c",
        "user.name=Maia Test",
        "-c",
        "user.email=maia@example.invalid",
        "commit-tree",
        tree,
        "-p",
        await previous,
        "-m",
        `remote ${String(index)}`,
      ),
    Promise.resolve(parent),
  );
};

const createSession = async (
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

const createCoding = (fixture: Fixture, baseRef = "main") =>
  createSession(fixture, { worktree: { baseRef } });

const worktreeRoot = async (fixture: Fixture, workspaceId: string) => {
  const identity = await Effect.runPromise(
    fixture.database.readExecutionWorktreeIdentity(workspaceId),
  );
  return identity.rootPath;
};

const status = (fixture: Fixture, sessionId: string) =>
  Effect.runPromise(fixture.service.gitStatus({ sessionId }));

const branches = (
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

const codeHost = (fixture: Fixture) =>
  Effect.runPromise(
    fixture.service.codeHost({ workspaceId: fixture.workspaceId }),
  );

describe("session git status", () => {
  it("reads a clean worktree on its base", async () => {
    const fixture = await makeFixture();
    const session = await createCoding(fixture);
    const result = await status(fixture, session.id);
    expect(result).toEqual({
      ahead: 0,
      baseRef: "main",
      baseRevision: fixture.head,
      behind: 0,
      branch: `maia/${session.workspaceId}`,
      changedFiles: 0,
      dirty: false,
      headRevision: fixture.head,
      method: "session.git.status",
      observedAt: expect.stringMatching(/Z$/u),
      sessionId: session.id,
    });
  });

  it("counts uncommitted files and commits ahead and behind the base and the upstream", async () => {
    const fixture = await makeFixture();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await commitFile(root, "one.txt");
    const head = await commitFile(root, "two.txt");
    const baseNow = await commitFile(fixture.repository, "main.txt");
    const branch = `maia/${session.workspaceId}`;
    await git(
      fixture.repository,
      "remote",
      "add",
      "origin",
      "https://github.com/acme/app.git",
    );
    await git(
      fixture.repository,
      "update-ref",
      `refs/remotes/origin/${branch}`,
      await commitChain(fixture.repository, fixture.head, 3),
    );
    await git(root, "branch", `--set-upstream-to=origin/${branch}`);
    await writeFile(join(root, "README.md"), "changed\n", "utf8");
    await writeFile(join(root, "new.txt"), "new\n", "utf8");
    expect(await status(fixture, session.id)).toMatchObject({
      ahead: 2,
      baseRevision: baseNow,
      behind: 1,
      branch,
      changedFiles: 2,
      dirty: true,
      headRevision: head,
      upstream: { ahead: 2, behind: 3, name: `origin/${branch}` },
    });
  });

  it("answers a detached head without a branch", async () => {
    const fixture = await makeFixture();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await git(root, "checkout", "--quiet", "--detach");
    const result = await status(fixture, session.id);
    expect(result.branch).toBeUndefined();
    expect(result.headRevision).toBe(fixture.head);
  });

  it("leaves the base counts absent once the base ref no longer names a commit", async () => {
    const fixture = await makeFixture();
    await git(fixture.repository, "branch", "topic");
    const session = await createCoding(fixture, "topic");
    await git(fixture.repository, "branch", "--delete", "--force", "topic");
    const result = await status(fixture, session.id);
    expect(result.baseRef).toBe("topic");
    expect([result.ahead, result.behind, result.baseRevision]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("refuses a Session without a worktree, never answering zeros", async () => {
    const fixture = await makeFixture();
    const session = await createSession(fixture);
    const refused = await Effect.runPromise(
      Effect.flip(fixture.service.gitStatus({ sessionId: session.id })),
    );
    expect([refused.code, refused.message]).toEqual([
      "configuration_invalid",
      "The Session has no worktree of its own; a coding Session has one.",
    ]);
  });
});

/** Two local branches beside main, remote-tracking copies and origin/HEAD, main tracking origin/main. */
const seedBranches = async (fixture: Fixture) => {
  const { head, repository } = fixture;
  await git(repository, "branch", "feature/b");
  await git(repository, "branch", "feature/a");
  await git(repository, "remote", "add", "origin", "https://github.com/a/b");
  await git(repository, "update-ref", "refs/remotes/origin/main", head);
  await git(repository, "update-ref", "refs/remotes/origin/feature/a", head);
  await git(
    repository,
    "symbolic-ref",
    "refs/remotes/origin/HEAD",
    "refs/remotes/origin/main",
  );
  await git(repository, "branch", "--set-upstream-to=origin/main", "main");
};

describe("workspace branches", () => {
  it("lists local then remote-tracking branches, marking the current one and its upstream", async () => {
    const fixture = await makeFixture();
    await seedBranches(fixture);
    const result = await branches(fixture);
    expect(result.nextCursor).toBeUndefined();
    expect(
      result.items.map(({ current, kind, name, upstream }) => [
        name,
        kind,
        current,
        upstream,
      ]),
    ).toEqual([
      ["feature/a", "local", false, undefined],
      ["feature/b", "local", false, undefined],
      ["main", "local", true, "origin/main"],
      ["origin/feature/a", "remote", false, undefined],
      ["origin/main", "remote", false, undefined],
    ]);
    result.items.forEach((item) => {
      expect(item.headRevision).toBe(fixture.head);
      expect(item.committedAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/u);
    });
  });

  it("pages past the limit with a cursor that stays stable while branches change", async () => {
    const fixture = await makeFixture();
    await seedBranches(fixture);
    const first = await branches(fixture, { limit: 2 });
    expect(first.items.map(({ name }) => name)).toEqual([
      "feature/a",
      "feature/b",
    ]);
    expect(first.nextCursor).toBe("refs/heads/feature/b");
    await git(fixture.repository, "branch", "feature/0");
    await git(fixture.repository, "branch", "zeta");
    const second = await branches(fixture, {
      afterCursor: first.nextCursor ?? "",
      limit: 2,
    });
    expect(second.items.map(({ name }) => name)).toEqual(["main", "zeta"]);
    const third = await branches(fixture, {
      afterCursor: second.nextCursor ?? "",
      limit: 2,
    });
    expect(third.items.map(({ name }) => name)).toEqual([
      "origin/feature/a",
      "origin/main",
    ]);
    expect(third.nextCursor).toBeUndefined();
  });

  it("filters by kind and by a query that ignores case", async () => {
    const fixture = await makeFixture();
    await seedBranches(fixture);
    const names = async (
      parameters: Partial<WorkspaceBranchesListParameters>,
    ) => {
      const page = await branches(fixture, parameters);
      return page.items.map(({ name }) => name);
    };
    expect(await names({ kind: "local" })).toEqual([
      "feature/a",
      "feature/b",
      "main",
    ]);
    expect(await names({ kind: "remote" })).toEqual([
      "origin/feature/a",
      "origin/main",
    ]);
    expect(await names({ query: "FEATURE" })).toEqual([
      "feature/a",
      "feature/b",
      "origin/feature/a",
    ]);
  });

  it("marks a worktree Workspace's own branch current", async () => {
    const fixture = await makeFixture();
    const session = await createCoding(fixture);
    const result = await branches(fixture, {
      kind: "local",
      workspaceId: session.workspaceId,
    });
    expect(
      result.items.filter(({ current }) => current).map(({ name }) => name),
    ).toEqual([`maia/${session.workspaceId}`]);
  });
});

describe("workspace code host", () => {
  it("answers unknown alone for a repository with no remote", async () => {
    const fixture = await makeFixture();
    expect(await codeHost(fixture)).toEqual({
      kind: "unknown",
      method: "workspace.code-host.show",
      workspaceId: fixture.workspaceId,
    });
  });

  it("detects the host from origin and never returns, logs or fails with a token in its URL", async () => {
    const fixture = await makeFixture();
    await git(
      fixture.repository,
      "remote",
      "add",
      "origin",
      `https://x-access-token:${TOKEN}@github.com/acme/app.git`,
    );
    const logged: unknown[] = [];
    const logger = Logger.make(({ message }) => {
      logged.push(message);
    });
    const result = await Effect.runPromise(
      fixture.service
        .codeHost({ workspaceId: fixture.workspaceId })
        .pipe(Effect.provide(Logger.layer([logger]))),
    );
    expect(result).toEqual({
      host: "github.com",
      kind: "github",
      method: "workspace.code-host.show",
      remote: "origin",
      repository: "acme/app",
      workspaceId: fixture.workspaceId,
    });
    await git(
      fixture.repository,
      "remote",
      "set-url",
      "origin",
      `https://${TOKEN}@exa mple.com/acme/app.git`,
    );
    const unreadable = await codeHost(fixture);
    expect(unreadable).toMatchObject({ kind: "unknown", remote: "origin" });
    expect(JSON.stringify([result, unreadable, logged])).not.toContain(TOKEN);
  });

  it("prefers the remote the current branch's upstream uses, and keeps a self-hosted host unknown", async () => {
    const fixture = await makeFixture();
    const { head, repository } = fixture;
    await git(
      repository,
      "remote",
      "add",
      "origin",
      "ssh://git@git.example.org:2222/acme/app.git",
    );
    expect(await codeHost(fixture)).toMatchObject({
      host: "git.example.org",
      kind: "unknown",
      remote: "origin",
      repository: "acme/app",
    });
    await git(repository, "remote", "add", "fork", "git@github.com:me/app.git");
    await git(repository, "update-ref", "refs/remotes/fork/main", head);
    await git(repository, "branch", "--set-upstream-to=fork/main", "main");
    expect(await codeHost(fixture)).toMatchObject({
      host: "github.com",
      kind: "github",
      remote: "fork",
      repository: "me/app",
    });
  });

  it("answers unknown without a remote when several remotes hold neither the upstream nor origin", async () => {
    const fixture = await makeFixture();
    await git(fixture.repository, "remote", "add", "one", "git@github.com:a/b");
    await git(fixture.repository, "remote", "add", "two", "git@github.com:c/d");
    expect(await codeHost(fixture)).toEqual({
      kind: "unknown",
      method: "workspace.code-host.show",
      workspaceId: fixture.workspaceId,
    });
  });
});

describe("the three Git reads", () => {
  it("commit nothing to the Node's database: no receipt, no journal event", async () => {
    const fixture = await makeFixture();
    const session = await createCoding(fixture);
    const observer = new DatabaseSync(join(fixture.root, "maia.sqlite"), {
      readOnly: true,
    });
    /** `data_version` moves when any other connection commits a write. */
    const committed = () =>
      observer.prepare("PRAGMA data_version").get()?.data_version;
    const before = committed();
    const receipts = await Effect.runPromise(
      fixture.database.listReceipts({ limit: 32 }),
    );
    await status(fixture, session.id);
    await branches(fixture);
    await codeHost(fixture);
    expect(committed()).toBe(before);
    expect(
      await Effect.runPromise(fixture.database.listReceipts({ limit: 32 })),
    ).toEqual(receipts);
    observer.close();
  });
});
