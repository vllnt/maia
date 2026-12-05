import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Layer } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { repositoryPathKey } from "../repository/index.js";

import {
  DEFAULT_SCAN_LIMITS,
  discoverProjects,
  type ScanLimits,
} from "./index.js";

const made: string[] = [];

const folder = async (prefix: string) => {
  const path = await mkdtemp(join(tmpdir(), prefix));
  made.push(path);
  return path;
};

afterEach(async () => {
  await Promise.all(
    made.splice(0).map((path) => rm(path, { force: true, recursive: true })),
  );
});

type RepositoryFixture = {
  readonly branch?: string;
  readonly movedAt?: Date;
  readonly origin?: string;
  readonly originDefault?: string;
};

/** A repository's `.git` folder as Git leaves it, with no working tree file read by the scan. */
const repository = async (path: string, fixture: RepositoryFixture = {}) => {
  const git = join(path, ".git");
  await mkdir(join(git, "logs"), { recursive: true });
  await mkdir(join(git, "refs", "remotes", "origin"), { recursive: true });
  await writeFile(
    join(git, "HEAD"),
    `ref: refs/heads/${fixture.branch ?? "main"}\n`,
  );
  await writeFile(
    join(git, "config"),
    fixture.origin === undefined
      ? "[core]\n\tbare = false\n"
      : `[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://example.org/other/repo.git\n[remote "origin"]\n\turl = ${fixture.origin}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`,
  );
  if (fixture.originDefault !== undefined)
    await writeFile(
      join(git, "refs", "remotes", "origin", "HEAD"),
      `ref: refs/remotes/origin/${fixture.originDefault}\n`,
    );
  await writeFile(join(git, "logs", "HEAD"), "");
  const at = fixture.movedAt ?? new Date("2026-01-01T00:00:00.000Z");
  await utimes(join(git, "logs", "HEAD"), at, at);
  await writeFile(join(path, "README.md"), "working tree\n");
};

/** What the test file system records, and the folder it reports on another disk. */
type Recorded = {
  readonly mounted?: string;
  readonly read: string[];
  readonly stated: string[];
};

/** The Node's file system, recording each file it reads and each path it stats. */
const recordingFileSystem = ({ mounted, read, stated }: Recorded) =>
  Layer.effect(
    FileSystem.FileSystem,
    Effect.map(FileSystem.FileSystem, (fs) => ({
      ...fs,
      readFileString: (path: string, encoding?: string) => {
        read.push(path);
        return fs.readFileString(path, encoding);
      },
      stat: (path: string) => {
        stated.push(path);
        return Effect.map(fs.stat(path), (info) =>
          path === mounted ? { ...info, dev: info.dev + 1n } : info,
        );
      },
    })),
  ).pipe(Layer.provide(NodeFileSystem.layer));

/** A password that is plainly no credential, so no secret scanner flags the fixture. */
const FAKE_PASSWORD = ["not", "a", "real", "password"].join("-");

const discover = (input: {
  readonly home: string;
  readonly limits?: Partial<ScanLimits>;
  readonly mounted?: string;
  readonly read?: string[];
  readonly registered?: readonly string[];
  readonly roots?: readonly string[];
  readonly stated?: string[];
}) =>
  Effect.runPromise(
    discoverProjects(
      {
        home: input.home,
        limits: { ...DEFAULT_SCAN_LIMITS, ...input.limits },
        registeredRootKeys: Effect.succeed(
          new Set((input.registered ?? []).map(repositoryPathKey)),
        ),
      },
      input.roots === undefined ? {} : { roots: [...input.roots] },
    ).pipe(
      Effect.provide(
        recordingFileSystem({
          read: input.read ?? [],
          stated: input.stated ?? [],
          ...(input.mounted === undefined ? {} : { mounted: input.mounted }),
        }),
      ),
    ),
  );

describe("project discovery", () => {
  it("finds the repositories of the default folders, newest first, with what their .git folders say", async () => {
    const home = await folder("maia-discover-home-");
    const real = await realpath(home);
    await repository(join(home, "code", "web"), {
      branch: "feature",
      movedAt: new Date("2026-11-01T00:00:00.000Z"),
      origin: `https://example-user:${FAKE_PASSWORD}@example.com/team/web.git`,
      originDefault: "trunk",
    });
    await repository(join(home, "code", "team", "group", "api"), {
      movedAt: new Date("2026-12-01T00:00:00.000Z"),
      origin: "git@example.com:team/api.git",
    });
    await repository(join(home, "Projects", "notes"), {
      movedAt: new Date("2026-10-01T00:00:00.000Z"),
    });
    const read: string[] = [];
    const result = await discover({ home, read });
    expect(result.method).toBe("project.discover");
    expect(result.limited).toBe(false);
    expect(result.repositories).toEqual([
      {
        branch: "main",
        lastActivityAt: "2026-12-01T00:00:00.000Z",
        name: "api",
        path: join(real, "code", "team", "group", "api"),
        remote: { host: "example.com", repository: "team/api" },
      },
      {
        branch: "trunk",
        lastActivityAt: "2026-11-01T00:00:00.000Z",
        name: "web",
        path: join(real, "code", "web"),
        remote: { host: "example.com", repository: "team/web" },
      },
      {
        branch: "main",
        lastActivityAt: "2026-10-01T00:00:00.000Z",
        name: "notes",
        path: join(real, "Projects", "notes"),
      },
    ]);
    expect(JSON.stringify(result)).not.toContain(FAKE_PASSWORD);
    expect(result.roots).toEqual([
      { path: join(home, "Github"), state: "missing" },
      { path: join(home, "Projects"), state: "scanned" },
      { path: join(home, "code"), state: "scanned" },
      { path: join(home, "src"), state: "missing" },
      { path: join(home, "Developer"), state: "missing" },
    ]);
    expect(read.length).toBeGreaterThan(0);
    expect(read.every((path) => path.includes(`${sep}.git${sep}`))).toBe(true);
  });

  it("leaves out registered repositories, skipped folders, links, linked worktrees and what lies too deep", async () => {
    const home = await folder("maia-discover-home-");
    const outside = await folder("maia-discover-outside-");
    const real = await realpath(home);
    await repository(join(home, "code", "kept"));
    await repository(join(home, "code", "registered"));
    await repository(join(home, "code", "node_modules", "dependency"));
    await repository(join(home, "code", ".cache", "hidden"));
    await repository(join(home, "code", "kept", "nested"));
    await repository(join(home, "code", "a", "b", "c", "d", "too-deep"));
    await repository(join(outside, "elsewhere"));
    await symlink(join(outside, "elsewhere"), join(home, "code", "linked"));
    await mkdir(join(home, "code", "worktree"), { recursive: true });
    await writeFile(
      join(home, "code", "worktree", ".git"),
      "gitdir: /elsewhere/.git/worktrees/worktree\n",
    );
    const result = await discover({
      home,
      registered: [join(real, "code", "registered")],
    });
    expect(result.repositories.map(({ path }) => path)).toEqual([
      join(real, "code", "kept"),
    ]);
  });

  it("walks a requested root inside the home folder once and refuses one outside it", async () => {
    const home = await folder("maia-discover-home-");
    const outside = await folder("maia-discover-outside-");
    const real = await realpath(home);
    await repository(join(home, "work", "tool"));
    await repository(join(home, "code", "web"));
    await repository(join(outside, "elsewhere"));
    await symlink(outside, join(home, "escape"));
    const result = await discover({
      home,
      roots: [
        join(home, "work"),
        join(home, "code"),
        outside,
        join(home, "escape"),
        join(home, "absent"),
      ],
    });
    expect(result.repositories.map(({ path }) => path).toSorted()).toEqual([
      join(real, "code", "web"),
      join(real, "work", "tool"),
    ]);
    expect(result.roots.slice(5)).toEqual([
      { path: join(home, "work"), state: "scanned" },
      { path: outside, state: "refused" },
      { path: join(home, "escape"), state: "refused" },
      { path: join(home, "absent"), state: "missing" },
    ]);
  });

  it("refuses a requested root under a hidden folder of the home folder or on another disk", async () => {
    const home = await folder("maia-discover-home-");
    const real = await realpath(home);
    await repository(join(home, ".config", "dotrepo"));
    await repository(join(home, "mounted", "disk-repo"));
    await repository(join(home, "work", "tool"));
    const result = await discover({
      home,
      mounted: join(real, "mounted"),
      roots: [
        join(home, ".config"),
        join(home, "work", "..", ".config"),
        join(home, "mounted"),
        join(home, "work"),
      ],
    });
    expect(result.repositories.map(({ path }) => path)).toEqual([
      join(real, "work", "tool"),
    ]);
    expect(result.roots.slice(5)).toEqual([
      { path: join(home, ".config"), state: "refused" },
      { path: join(home, "work", "..", ".config"), state: "refused" },
      { path: join(home, "mounted"), state: "refused" },
      { path: join(home, "work"), state: "scanned" },
    ]);
  });

  it("reads a bounded number of children in one folder and says the answer is limited", async () => {
    const home = await folder("maia-discover-home-");
    const real = await realpath(home);
    await Promise.all(
      ["a", "b", "c", "d", "e"].map((name) =>
        mkdir(join(home, "code", name), { recursive: true }),
      ),
    );
    const stated: string[] = [];
    const result = await discover({
      home,
      limits: { maximumChildren: 2 },
      stated,
    });
    expect(result.limited).toBe(true);
    const children = stated.filter((path) =>
      path.startsWith(`${join(real, "code")}${sep}`),
    );
    expect(new Set(children)).toEqual(
      new Set([join(real, "code", "a"), join(real, "code", "b")]),
    );
  });

  it("stops at a spent bound and says the answer is limited", async () => {
    const home = await folder("maia-discover-home-");
    await repository(join(home, "code", "one"));
    await repository(join(home, "code", "two"));
    const counted = await discover({
      home,
      limits: { maximumRepositories: 1 },
    });
    expect(counted.limited).toBe(true);
    expect(counted.repositories).toHaveLength(1);
    const timed = await discover({ home, limits: { deadlineMilliseconds: 0 } });
    expect(timed.limited).toBe(true);
    expect(timed.repositories).toEqual([]);
    expect(timed.roots).toContainEqual({
      path: join(home, "code"),
      state: "partial",
    });
  });
});
