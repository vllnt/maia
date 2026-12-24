import type { WorkspaceBranchesListParameters } from "@maiaos/protocol";
import { Effect, Logger } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  branches,
  codeHost,
  createCoding,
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

const TOKEN = "ghp_wtaFixtureSecret0123456789";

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
