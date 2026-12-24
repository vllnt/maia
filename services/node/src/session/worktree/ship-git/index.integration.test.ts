import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { removeRoot, runGit } from "../testing/fixture.js";
import {
  archive,
  createCoding,
  diff,
  exists,
  fixtureWith,
  releases,
  roots,
  worktreeRoot,
} from "../testing/worktree-fixture.js";

afterEach(async () => {
  await Promise.all(releases.splice(0).map((release) => release()));
  await Promise.all(roots.splice(0).map(removeRoot));
});

/** Commits one new file in a worktree, as a worker would, and returns the commit. */
const commitFile = async (root: string, name: string) => {
  await writeFile(join(root, name), `committed ${name}\n`, "utf8");
  await runGit(root, ["add", name]);
  await runGit(root, [
    "-c",
    "user.name=Maia Test",
    "-c",
    "user.email=maia@example.invalid",
    "commit",
    "--quiet",
    "-m",
    `add ${name}`,
  ]);
  const head = await runGit(root, ["rev-parse", "HEAD"]);
  return head.trim();
};

describe("coding Session worktrees", () => {
  it("hands off 1 of 1 dirty and 1 of 1 untracked files to the kept branch and leaves both on disk", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    await writeFile(join(root, "README.md"), "edited\n", "utf8");
    await writeFile(join(root, "notes.txt"), "untracked\n", "utf8");
    const archived = await archive(fixture, session.id, session.revision);
    if (archived.method !== "session.archive")
      throw new Error("Not an archive.");
    const branch = session.worktree?.branch ?? "";
    expect(archived.archive?.snapshot).toBe("committed");
    const changed = await runGit(fixture.repository, [
      "diff",
      "--name-status",
      "main",
      branch,
    ]);
    expect(changed.trim().split("\n").toSorted()).toEqual([
      "A\tnotes.txt",
      "M\tREADME.md",
    ]);
    expect(
      await runGit(fixture.repository, ["show", `${branch}:README.md`]),
    ).toBe("edited\n");
    expect(
      await runGit(fixture.repository, ["show", `${branch}:notes.txt`]),
    ).toBe("untracked\n");
    expect(await readFile(join(root, "README.md"), "utf8")).toBe("edited\n");
    expect(await readFile(join(root, "notes.txt"), "utf8")).toBe("untracked\n");
  });

  it("keeps work the Session committed and never pushed on the kept branch, with the work the archive commits", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    const unpushed = await commitFile(root, "first.txt");
    await writeFile(join(root, "second.txt"), "left uncommitted\n", "utf8");
    const archived = await archive(fixture, session.id, session.revision);
    if (archived.method !== "session.archive") throw new Error("No archive.");
    const branch = session.worktree?.branch ?? "";
    expect(archived.archive).toMatchObject({ branch, snapshot: "committed" });
    expect(archived.archive?.branchRevision).not.toBe(unpushed);
    const kept = await Promise.all(
      ["first.txt", "second.txt"].map((file) =>
        runGit(fixture.repository, ["show", `${branch}:${file}`]),
      ),
    );
    expect(kept).toEqual(["committed first.txt\n", "left uncommitted\n"]);
    await runGit(fixture.repository, [
      "merge-base",
      "--is-ancestor",
      unpushed,
      branch,
    ]);
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(1);
    expect(await exists(root)).toBe(false);
    expect(
      await runGit(fixture.repository, ["rev-parse", "--verify", branch]),
    ).toBe(`${archived.archive?.branchRevision ?? ""}\n`);
    expect(await runGit(fixture.repository, ["remote"])).toBe("");
  });

  it("reports a clean snapshot and keeps the branch at the commit a Session left unpushed", async () => {
    const fixture = await fixtureWith();
    const session = await createCoding(fixture);
    const root = await worktreeRoot(fixture, session.workspaceId);
    const unpushed = await commitFile(root, "only.txt");
    const archived = await archive(fixture, session.id, session.revision);
    if (archived.method !== "session.archive") throw new Error("No archive.");
    expect(archived.archive).toMatchObject({
      branchRevision: unpushed,
      snapshot: "clean",
    });
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(1);
    expect(
      await runGit(fixture.repository, [
        "rev-parse",
        "--verify",
        session.worktree?.branch ?? "",
      ]),
    ).toBe(`${unpushed}\n`);
  });

  it("keeps copied files off the branch and the diff where the base does not ignore them", async () => {
    const fixture = await fixtureWith({
      committed: [
        ["README.md", "fixture\n"],
        ["config/local.json", "{}\n"],
      ],
      config: { copy: [".env", "config/local.json"], schemaVersion: 1 },
      ignored: [["config/local.json", '{"secret":1}\n']],
    });
    const base = fixture.head;
    await runGit(fixture.repository, [
      "rm",
      "--quiet",
      "--cached",
      "config/local.json",
    ]);
    await writeFile(
      join(fixture.repository, ".gitignore"),
      ".env\nconfig/local.json\n",
      "utf8",
    );
    await runGit(fixture.repository, ["add", ".gitignore"]);
    await runGit(fixture.repository, [
      "-c",
      "user.name=Maia Test",
      "-c",
      "user.email=maia@example.invalid",
      "commit",
      "--quiet",
      "-m",
      "ignore local files",
    ]);
    await expect(
      createCoding(fixture, { worktree: { baseRef: base } }),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
    expect(await exists(join(fixture.root, ".maia-worktrees"))).toBe(false);
    await writeFile(
      join(fixture.repository, ".maia/worktree.json"),
      JSON.stringify({ copy: [".env"], schemaVersion: 1 }),
      "utf8",
    );
    const session = await createCoding(fixture, {
      commandId: "command_create_old_base",
      worktree: { baseRef: base },
    });
    const root = await worktreeRoot(fixture, session.workspaceId);
    await writeFile(join(root, "work.txt"), "done\n", "utf8");
    const listed = await diff(fixture, session.id);
    expect(listed.files.map((file) => file.path)).toEqual(["work.txt"]);
    expect(listed.patch).not.toContain("TOKEN");
    await archive(fixture, session.id, session.revision);
    const tree = await runGit(fixture.repository, [
      "ls-tree",
      "-r",
      "--name-only",
      session.worktree?.branch ?? "",
    ]);
    expect(tree.split("\n")).not.toContain(".env");
    expect(await Effect.runPromise(fixture.service.pruneDue)).toBe(0);
    expect(await readFile(join(root, ".env"), "utf8")).toBe("TOKEN=fixture\n");
  });
});
