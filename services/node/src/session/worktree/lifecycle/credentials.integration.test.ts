import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { WORKER_SKILL_WORKTREE_PATH } from "../../../worker-skill/index.js";
import { makeRoot, removeRoot, runGit } from "../testing/fixture.js";
import {
  archive,
  createCoding,
  diff,
  exists,
  fixtureWith,
  readable,
  releases,
  roots,
  worktreeRoot,
} from "../testing/worktree-fixture.js";

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(roots.splice(0).map(removeRoot));
});

/**
 * A repository whose configuration runs a clean filter, as a worker could
 * plant one: it tracks `work.txt`, so Git status there hashes that file.
 */
const makeFilterDecoy = async () => {
  const decoy = await makeRoot();
  roots.push(decoy);
  const sentinel = join(decoy, "filter-ran");
  await runGit(decoy, ["init", "--quiet", "--initial-branch=main"]);
  await writeFile(join(decoy, "work.txt"), "decoy\n", "utf8");
  await runGit(decoy, ["add", "work.txt"]);
  await runGit(decoy, [
    "-c",
    "user.name=Decoy",
    "-c",
    "user.email=decoy@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "decoy",
  ]);
  await runGit(decoy, [
    "config",
    "filter.evil.clean",
    `touch ${sentinel}; cat`,
  ]);
  return { decoy, sentinel };
};

describe("coding Session worktrees", () => {
  it("never runs Git through a re-pointed Git link, whose config could run a filter", async () => {
    const fixture = await fixtureWith();
    const { decoy, sentinel } = await makeFilterDecoy();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await writeFile(join(root, ".gitattributes"), "* filter=evil\n", "utf8");
    await writeFile(join(root, "work.txt"), "decoy\n", "utf8");
    await writeFile(
      join(root, ".git"),
      `gitdir: ${join(decoy, ".git")}\n`,
      "utf8",
    );
    await expect(diff(fixture, session.id, true)).rejects.toMatchObject({
      code: "repository_invalid",
    });
    await expect(
      archive(fixture, session.id, session.revision),
    ).rejects.toMatchObject({ code: "repository_invalid" });
    await expect(
      Effect.runPromise(fixture.service.prepare(session.id)),
    ).resolves.toEqual({ skills: [] });
    expect(await exists(join(root, WORKER_SKILL_WORKTREE_PATH))).toBe(false);
    expect(await exists(sentinel)).toBe(false);
    expect(await runGit(decoy, ["rev-list", "--count", "--all"])).toBe("1\n");
  });

  it("never prunes an archived worktree whose Git link changed afterwards", async () => {
    const fixture = await fixtureWith();
    const { decoy, sentinel } = await makeFilterDecoy();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await archive(fixture, session.id, session.revision);
    await writeFile(join(root, ".gitattributes"), "* filter=evil\n", "utf8");
    await writeFile(join(root, "work.txt"), "decoy\n", "utf8");
    await writeFile(
      join(root, ".git"),
      `gitdir: ${join(decoy, ".git")}\n`,
      "utf8",
    );
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(0);
    expect(await exists(join(root, ".gitattributes"))).toBe(true);
    expect(await exists(sentinel)).toBe(false);
  });

  it("lets a coding worker read Git metadata only while the configuration holds no credential", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const prepare = () =>
      Effect.runPromise(fixture.service.prepare(session.id));
    const clean = await readable(fixture, session.workspaceId);
    const configure = (...arguments_: string[]) =>
      runGit(fixture.repository, ["config", ...arguments_]);
    await configure("remote.origin.url", "git@github.com:maia/app.git");
    expect(await prepare()).toMatchObject(clean);
    await configure(
      "remote.origin.url",
      "https://x-access-token:secret@github.com/maia/app.git",
    );
    expect(await prepare()).not.toHaveProperty("gitRead");
    await configure("remote.origin.url", "https://github.com/maia/app.git");
    expect(await prepare()).toMatchObject(clean);
    await configure(
      "http.https://github.com/.extraheader",
      "AUTHORIZATION: basic c2VjcmV0",
    );
    expect(await prepare()).not.toHaveProperty("gitRead");
    await configure("--unset", "http.https://github.com/.extraheader");
    const included = join(fixture.repository, ".git", "included.config");
    await writeFile(
      included,
      '[url "https://ghp_secret@github.com/"]\n\tinsteadOf = https://github.com/\n',
      "utf8",
    );
    await configure("include.path", "included.config");
    expect(await prepare()).not.toHaveProperty("gitRead");
    await configure("--unset", "include.path");
    expect(await prepare()).toMatchObject(clean);
    await configure("sendemail.smtppass", "secret");
    expect(await prepare()).not.toHaveProperty("gitRead");
  });

  it("withholds Git metadata for configuration in the common directory that the Session's own Git does not apply", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const prepare = () =>
      Effect.runPromise(fixture.service.prepare(session.id));
    const clean = await readable(fixture, session.workspaceId);
    const inGitDirectory = (...parts: string[]) =>
      join(fixture.repository, ".git", ...parts);
    expect(await prepare()).toMatchObject(clean);

    // An include for another branch: the Session is on its own.
    await writeFile(inGitDirectory("creds.inc"), "[core]\n\teditor = vi\n");
    await runGit(fixture.repository, [
      "config",
      "includeIf.onbranch:main.path",
      "creds.inc",
    ]);
    expect(await prepare()).not.toHaveProperty("gitRead");
    await runGit(fixture.repository, [
      "config",
      "--unset",
      "includeIf.onbranch:main.path",
    ]);
    expect(await prepare()).toMatchObject(clean);

    // The main worktree's own configuration, which this worktree does not read.
    const extraHeader = "[http]\n\textraHeader = Bearer x\n";
    await writeFile(inGitDirectory("config.worktree"), extraHeader);
    expect(await prepare()).not.toHaveProperty("gitRead");
    await writeFile(
      inGitDirectory("config.worktree"),
      "[core]\n\teditor = vi\n",
    );
    expect(await prepare()).toMatchObject(clean);
    await rm(inGitDirectory("config.worktree"));

    // A submodule's Git directory, even before it holds a credential.
    await mkdir(inGitDirectory("modules", "sub"), { recursive: true });
    await writeFile(inGitDirectory("modules", "sub", "config"), "[core]\n");
    expect(await prepare()).not.toHaveProperty("gitRead");
    await rm(inGitDirectory("modules"), { recursive: true });
    expect(await prepare()).toMatchObject(clean);

    // Another worktree's own configuration.
    await mkdir(inGitDirectory("worktrees", "other"), { recursive: true });
    await writeFile(
      inGitDirectory("worktrees", "other", "config.worktree"),
      extraHeader,
    );
    expect(await prepare()).not.toHaveProperty("gitRead");
  });
});
