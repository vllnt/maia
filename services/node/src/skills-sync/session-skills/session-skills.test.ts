import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  skillDigestOfFolder,
  skillFolder,
  writeSyncedSkill,
} from "../../testing/storage/index.js";

import { fileDigestOf } from "./manifest.js";
import {
  readSessionSkillFiles,
  readSessionSkills,
  type SessionSkills,
  skillDescriptionOf,
} from "./session-skills.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

const syncRoot = async () => {
  const root = await mkdtemp(join(tmpdir(), "maia-session-skills-"));
  roots.push(root);
  return join(root, "skills-sync");
};

const read = (root: string) =>
  Effect.runPromise(
    Effect.flatMap(FileSystem.FileSystem, (fileSystem) =>
      readSessionSkills(fileSystem, root),
    ).pipe(Effect.provide(NodeFileSystem.layer)),
  );

const filesOf = (skills: SessionSkills, name: string) => {
  const skill = skills.delivered.find((candidate) => candidate.name === name);
  if (skill === undefined) throw new Error(`No Skill ${name}.`);
  return Effect.runPromise(
    Effect.flatMap(FileSystem.FileSystem, (fileSystem) =>
      readSessionSkillFiles(fileSystem, skill),
    ).pipe(
      Effect.provide(NodeFileSystem.layer),
      Effect.map((files) =>
        files.map(({ bytes, path }) => [path, new TextDecoder().decode(bytes)]),
      ),
    ),
  );
};

const NOTES = skillFolder("# notes\n", ["refs/guide.md", "guide\n"]);
const OTHER = skillFolder("# other notes\n");

describe("the synced Skills a Session gets", () => {
  it("gets none from a Node that holds no synced set", async () => {
    await expect(read(await syncRoot())).resolves.toEqual({
      delivered: [],
      skipped: [],
    });
  });

  it("takes sets in ascending key order: the first set holding a name wins, a later one is skipped", async () => {
    const root = await syncRoot();
    await writeSyncedSkill(root, ["zeta", "notes"], OTHER);
    await writeSyncedSkill(root, ["alpha", "notes"], NOTES);
    await writeSyncedSkill(root, ["zeta", "review"], OTHER);
    await writeSyncedSkill(root, ["zeta", "maia-worker"], OTHER);
    const skills = await read(root);
    expect(
      skills.delivered.map(({ digest, key, name }) => ({ digest, key, name })),
    ).toEqual([
      { digest: skillDigestOfFolder(NOTES), key: "alpha", name: "notes" },
      { digest: skillDigestOfFolder(OTHER), key: "zeta", name: "review" },
    ]);
    expect(skills.skipped).toEqual([
      { key: "zeta", name: "maia-worker", reason: "name_taken" },
      { key: "zeta", name: "notes", reason: "name_taken", winner: "alpha" },
    ]);
    expect(await filesOf(skills, "notes")).toEqual([
      ["SKILL.md", "# notes\n"],
      ["refs/guide.md", "guide\n"],
    ]);
  });

  it("skips a set it cannot read and keeps the others", async () => {
    const root = await syncRoot();
    await writeSyncedSkill(root, ["alpha", "linked"], NOTES);
    await rm(join(root, "alpha", "skills", "linked", "SKILL.md"));
    await symlink(
      "/etc/hosts",
      join(root, "alpha", "skills", "linked", "SKILL.md"),
    );
    await writeSyncedSkill(root, ["beta", "notes"], NOTES);
    const skills = await read(root);
    expect(skills.delivered.map(({ key, name }) => `${key}/${name}`)).toEqual([
      "beta/notes",
    ]);
    expect(skills.skipped).toEqual([]);
  });

  it("refuses a copy of a Skill a sync changed after the read", async () => {
    const root = await syncRoot();
    await writeSyncedSkill(root, ["alpha", "notes"], NOTES);
    const skills = await read(root);
    await writeFile(join(root, "alpha", "skills", "notes", "SKILL.md"), "x\n");
    await expect(filesOf(skills, "notes")).rejects.toMatchObject({
      code: "storage_conflict",
    });
    expect(skills.delivered[0]?.files).toContainEqual({
      digest: fileDigestOf(new TextEncoder().encode("# notes\n")),
      path: "SKILL.md",
    });
  });
});

const of = (text: string) => skillDescriptionOf(new TextEncoder().encode(text));

describe("a synced Skill's description", () => {
  it("reads the front matter's description, plain, quoted or as a block", () => {
    expect(of("---\nname: a\ndescription: Writes notes.\n---\nBody")).toBe(
      "Writes notes.",
    );
    expect(of('---\r\ndescription: "Quoted: yes"\r\n---\r\n')).toBe(
      "Quoted: yes",
    );
    expect(of("---\ndescription: >-\n  Two\n  lines.\nname: a\n---\n")).toBe(
      "Two lines.",
    );
    expect(of(`---\ndescription: ${"x".repeat(2000)}\n---\n`)).toHaveLength(
      1024,
    );
  });

  it("gives none without front matter or a description", () => {
    expect(of("# notes\n")).toBeUndefined();
    expect(of("---\nname: a\n---\n")).toBeUndefined();
    expect(of("---\ndescription: unterminated\n")).toBeUndefined();
    expect(of("---\ndescription:\n---\n")).toBeUndefined();
  });
});
