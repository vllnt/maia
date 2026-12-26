import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem } from "effect";
import { describe, expect, it } from "vitest";

import {
  setOf,
  skillDigestOfFolder,
  type SkillFolder,
  skillFolder,
} from "../../testing/storage/index.js";

import {
  applySet,
  readBlobs,
  readLocalSkills,
  type SkillsFolders,
} from "./files.js";
import { verifySet } from "./manifest.js";

const REVIEW = skillFolder("# review\n", ["notes/guide.md", "guide\n"]);
const EXTRA = skillFolder("extra\n");

type Use = (
  folders: SkillsFolders,
  fileSystem: FileSystem.FileSystem,
) => Effect.Effect<unknown, unknown>;

const withFolders = (use: Use) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const root = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "maia-skills-files-",
        });
        yield* use({ fileSystem, root, workspace: "team" }, fileSystem);
      }),
    ).pipe(Effect.provide(NodeFileSystem.layer)),
  );

const shared = (folders: SkillsFolders, ...path: string[]) =>
  join(folders.root, folders.workspace, "skills", ...path);

const writeText = (
  fileSystem: FileSystem.FileSystem,
  path: string,
  text: string,
) =>
  fileSystem
    .makeDirectory(join(path, ".."), { recursive: true })
    .pipe(Effect.andThen(fileSystem.writeFileString(path, text)));

const writeSkill = (
  folders: SkillsFolders,
  name: string,
  folder: SkillFolder,
) =>
  Effect.forEach(
    folder,
    ([path, text]) =>
      writeText(folders.fileSystem, shared(folders, name, path), text),
    { discard: true },
  );

const codeOf = (effect: Effect.Effect<unknown, { readonly code: string }>) =>
  effect.pipe(
    Effect.flip,
    Effect.map(({ code }) => code),
  );

describe("readLocalSkills", () => {
  it("holds nothing before the Workspace has a skills folder", async () => {
    await withFolders((folders) =>
      Effect.gen(function* () {
        expect(yield* readLocalSkills(folders)).toEqual(new Map());
      }),
    );
  });

  it("digests each skill folder as a set would, and never reads a private skill", async () => {
    await withFolders((folders, fileSystem) =>
      Effect.gen(function* () {
        yield* writeSkill(folders, "review", REVIEW);
        yield* writeText(
          fileSystem,
          join(folders.root, "team", "private", "secret", "SKILL.md"),
          "not for the fleet\n",
        );
        yield* writeText(
          fileSystem,
          shared(folders, "Not-A-Skill", "SKILL.md"),
          "x",
        );
        yield* writeText(
          fileSystem,
          shared(folders, ".hidden", "SKILL.md"),
          "x",
        );
        expect(yield* readLocalSkills(folders)).toEqual(
          new Map([["review", skillDigestOfFolder(REVIEW)]]),
        );
      }),
    );
  });

  it("refuses a link to a skill, a link inside one and a skills folder that is a link", async () => {
    await withFolders((folders, fileSystem) =>
      Effect.gen(function* () {
        const outside = join(folders.root, "outside");
        yield* writeText(fileSystem, join(outside, "SKILL.md"), "outside\n");
        yield* fileSystem.makeDirectory(shared(folders), { recursive: true });
        yield* fileSystem.symlink(outside, shared(folders, "linked"));
        expect(yield* codeOf(readLocalSkills(folders))).toBe(
          "configuration_invalid",
        );
        yield* fileSystem.remove(shared(folders, "linked"));

        yield* writeSkill(folders, "inner", skillFolder("x"));
        yield* fileSystem.symlink(
          join(outside, "SKILL.md"),
          shared(folders, "inner", "link.md"),
        );
        expect(yield* codeOf(readLocalSkills(folders))).toBe(
          "configuration_invalid",
        );
      }),
    );
    await withFolders((folders, fileSystem) =>
      Effect.gen(function* () {
        const elsewhere = join(folders.root, "elsewhere");
        yield* writeText(
          fileSystem,
          join(elsewhere, "review", "SKILL.md"),
          "x",
        );
        yield* fileSystem.makeDirectory(join(folders.root, "team"), {
          recursive: true,
        });
        yield* fileSystem.symlink(elsewhere, shared(folders));
        // A linked skills folder is the Node's own choice of a location; its skills still read.
        expect([...(yield* readLocalSkills(folders)).keys()]).toEqual([
          "review",
        ]);
      }),
    );
  });

  it("refuses a path the set cannot carry and a file over the size limit", async () => {
    await withFolders((folders, fileSystem) =>
      Effect.gen(function* () {
        yield* writeSkill(folders, "hidden", skillFolder("x", [".env", "x"]));
        expect(yield* codeOf(readLocalSkills(folders))).toBe(
          "configuration_invalid",
        );
        yield* fileSystem.remove(shared(folders, "hidden"), {
          recursive: true,
        });

        yield* writeSkill(
          folders,
          "deep",
          skillFolder("x", ["a/b/c/d/e.md", "x"]),
        );
        expect(yield* codeOf(readLocalSkills(folders))).toBe(
          "configuration_invalid",
        );
        yield* fileSystem.remove(shared(folders, "deep"), { recursive: true });

        yield* writeSkill(
          folders,
          "big",
          skillFolder("x", ["big.md", "x".repeat(131_073)]),
        );
        expect(yield* codeOf(readLocalSkills(folders))).toBe(
          "configuration_invalid",
        );
        yield* fileSystem.remove(shared(folders, "big"), { recursive: true });

        yield* fileSystem.makeDirectory(shared(folders, "empty"), {
          recursive: true,
        });
        expect(yield* codeOf(readLocalSkills(folders))).toBe(
          "configuration_invalid",
        );
      }),
    );
  });

  it("refuses a Workspace that holds more skills than a set may carry", async () => {
    await withFolders((folders, fileSystem) =>
      Effect.gen(function* () {
        yield* Effect.forEach(
          Array.from({ length: 65 }, (_, index) => `skill-${String(index)}`),
          (name) =>
            fileSystem.makeDirectory(shared(folders, name), {
              recursive: true,
            }),
          { discard: true },
        );
        expect(yield* codeOf(readLocalSkills(folders))).toBe(
          "configuration_invalid",
        );
      }),
    );
  });
});

const changes = (
  names: readonly string[],
  action: "add" | "remove" | "update" = "add",
) => names.map((name) => ({ action, name }));

describe("applySet and readBlobs", () => {
  it("writes each added skill and keeps every file by its digest", async () => {
    await withFolders((folders, fileSystem) =>
      Effect.gen(function* () {
        const set = verifySet(setOf({ extra: EXTRA, review: REVIEW }));
        yield* applySet(folders, {
          changes: changes(["extra", "review"]),
          set,
        });
        expect(yield* readLocalSkills(folders)).toEqual(
          new Map([
            ["extra", skillDigestOfFolder(EXTRA)],
            ["review", skillDigestOfFolder(REVIEW)],
          ]),
        );
        expect(
          yield* fileSystem.readFileString(
            shared(folders, "review", "notes", "guide.md"),
          ),
        ).toBe("guide\n");
        const info = yield* fileSystem.stat(
          shared(folders, "review", "SKILL.md"),
        );
        expect(info.mode & 0o777).toBe(0o600);
        const blobs = yield* readBlobs(folders, set.skills);
        expect(blobs.map(({ name }) => name)).toEqual(["extra", "review"]);
        expect(blobs[0]?.files.map(({ path }) => path)).toEqual(
          set.skills[0]?.files.map(({ path }) => path),
        );
      }),
    );
  });

  it("replaces an updated skill whole and removes a removed one", async () => {
    await withFolders((folders, fileSystem) =>
      Effect.gen(function* () {
        yield* applySet(folders, {
          changes: changes(["review", "old"]),
          set: verifySet(setOf({ old: skillFolder("old\n"), review: REVIEW })),
        });
        const next = skillFolder("# review v2\n");
        yield* applySet(folders, {
          changes: [
            ...changes(["review"], "update"),
            ...changes(["old"], "remove"),
          ],
          set: verifySet(setOf({ review: next })),
        });
        expect(yield* readLocalSkills(folders)).toEqual(
          new Map([["review", skillDigestOfFolder(next)]]),
        );
        expect(
          yield* fileSystem.exists(shared(folders, "review", "notes")),
        ).toBe(false);
        expect(yield* fileSystem.exists(shared(folders, "old"))).toBe(false);
        const aside = yield* fileSystem.readDirectory(
          join(folders.root, "team", ".aside"),
        );
        expect(aside).toEqual([]);
      }),
    );
  });

  it("is safe to repeat after a cut write: a leftover staging folder never reaches the skills", async () => {
    await withFolders((folders, fileSystem) =>
      Effect.gen(function* () {
        yield* writeText(
          fileSystem,
          join(folders.root, "team", ".staging", "review", "half.md"),
          "half a file",
        );
        const set = verifySet(setOf({ review: REVIEW }));
        yield* applySet(folders, { changes: changes(["review"]), set });
        yield* applySet(folders, {
          changes: changes(["review"], "update"),
          set,
        });
        expect(yield* readLocalSkills(folders)).toEqual(
          new Map([["review", skillDigestOfFolder(REVIEW)]]),
        );
      }),
    );
  });

  it("refuses a retained file that no longer hashes to its name", async () => {
    await withFolders((folders, fileSystem) =>
      Effect.gen(function* () {
        const set = verifySet(setOf({ review: REVIEW }));
        yield* applySet(folders, { changes: changes(["review"]), set });
        const [file] = set.skills[0]?.files ?? [];
        const blob = join(
          folders.root,
          ".blobs",
          (file?.digest ?? "").slice("sha256:".length),
        );
        yield* fileSystem.writeFileString(blob, "tampered");
        expect(yield* codeOf(readBlobs(folders, set.skills))).toBe(
          "storage_corrupt",
        );
      }),
    );
  });

  it("fails reading a blob that was never kept", async () => {
    await withFolders((folders) =>
      Effect.gen(function* () {
        const set = verifySet(setOf({ review: REVIEW }));
        expect(yield* codeOf(readBlobs(folders, set.skills))).toBe(
          "storage_failed",
        );
      }),
    );
  });
});
