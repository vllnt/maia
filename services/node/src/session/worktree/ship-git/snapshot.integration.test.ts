import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { executeSessionRequest } from "../../application/index.js";
import {
  makeCodingFixture,
  makeRoot,
  type RepositoryFiles,
  runGit,
} from "../testing/fixture.js";

const roots: string[] = [];
const releases: (() => Promise<void>)[] = [];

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

const changeWorktree = async (root: string) => {
  await writeFile(join(root, "README.md"), "changed\n", "utf8");
  await writeFile(join(root, "new.txt"), "new\n", "utf8");
};

describe("a Session's ship through Git", () => {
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
});
