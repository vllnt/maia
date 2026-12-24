import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  branches,
  codeHost,
  createCoding,
  createSession,
  type Fixture,
  git,
  makeFixture,
  releases,
  roots,
} from "../testing/diff-fixture.js";
import { removeRoot } from "../testing/fixture.js";

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(roots.splice(0).map(removeRoot));
});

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

const worktreeRoot = async (fixture: Fixture, workspaceId: string) => {
  const identity = await Effect.runPromise(
    fixture.database.readExecutionWorktreeIdentity(workspaceId),
  );
  return identity.rootPath;
};

const status = (fixture: Fixture, sessionId: string) =>
  Effect.runPromise(fixture.service.gitStatus({ sessionId }));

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
