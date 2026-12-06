import { createHash } from "node:crypto";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Option } from "effect";
import { describe, expect, it } from "vitest";

import { maiaSkillOf } from "../maia-skills/index.js";

import {
  type MaiaSkillFolders,
  maiaSkillFoldersOf,
  readMaiaSkills,
} from "./maia-skills.js";

const WORKER = maiaSkillOf("maia-worker");
const ORCHESTRATION = maiaSkillOf("maia-orchestration");
const current = (skill: typeof WORKER) => `sha256:${skill.digest}`;
const digestOf = (text: string) =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`;

const EDIT = `${WORKER.markdown}\nA local note.\n`;
/** The first released `maia-worker`, byte for byte, from git history. */
const RELEASE_1 = fileURLToPath(
  new URL("fixtures/maia-worker-release-1.txt", import.meta.url),
);

type Use = (
  home: string,
  fileSystem: FileSystem.FileSystem,
) => Effect.Effect<unknown, unknown>;

/** A throwaway home under /tmp; the real one is never read. */
const withHome = (use: Use) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const home = yield* fileSystem.makeTempDirectoryScoped({
          directory: "/tmp",
          prefix: "maia-skills-home-",
        });
        yield* use(home, fileSystem);
      }),
    ).pipe(Effect.provide(NodeFileSystem.layer)),
  );

const foldersIn = (home: string): MaiaSkillFolders => {
  const folders = maiaSkillFoldersOf({ ["HOME"]: home });
  if (folders === undefined) throw new Error("A home was given.");
  return folders;
};

/** Writes `<folder>/SKILL.md`. */
const writeCopy = (
  fileSystem: FileSystem.FileSystem,
  folder: string,
  text: string,
) =>
  fileSystem
    .makeDirectory(folder, { recursive: true })
    .pipe(
      Effect.andThen(
        fileSystem.writeFileString(join(folder, "SKILL.md"), text),
      ),
    );

/** Every path under the home with its kind, size, mode and modification time. */
const treeOf = (
  fileSystem: FileSystem.FileSystem,
  home: string,
): Effect.Effect<readonly string[], unknown> =>
  Effect.gen(function* () {
    const paths = yield* fileSystem.readDirectory(home, { recursive: true });
    return yield* Effect.forEach(paths.toSorted(), (path) =>
      Effect.map(fileSystem.stat(join(home, path)), (info) =>
        [
          relative(home, join(home, path)),
          info.type,
          String(info.size),
          String(info.mode),
          String(Option.getOrUndefined(info.mtime)?.getTime()),
        ].join(" "),
      ),
    );
  });

describe("Maia skills in each harness's user folders", () => {
  it("reads Claude Code's config folder and Codex's home and agents folders, honouring their variables", () => {
    expect(maiaSkillFoldersOf({ ["HOME"]: "/h" })).toEqual({
      "claude-code": ["/h/.claude/skills"],
      "codex-cli": ["/h/.codex/skills", "/h/.agents/skills"],
    });
    expect(
      maiaSkillFoldersOf({
        ["CLAUDE_CONFIG_DIR"]: "/c",
        ["CODEX_HOME"]: "/x",
        ["HOME"]: "/h",
      }),
    ).toEqual({
      "claude-code": ["/c/skills"],
      "codex-cli": ["/x/skills", "/h/.agents/skills"],
    });
    expect(
      maiaSkillFoldersOf({
        ["CLAUDE_CONFIG_DIR"]: "",
        ["CODEX_HOME"]: "",
        ["HOME"]: "/h",
      }),
    ).toEqual(maiaSkillFoldersOf({ ["HOME"]: "/h" }));
    expect(maiaSkillFoldersOf({})).toBeUndefined();
    expect(
      maiaSkillFoldersOf({ ["CLAUDE_CONFIG_DIR"]: "/c", ["HOME"]: "" }),
    ).toBeUndefined();
  });

  it("names every Maia skill missing from an empty home", async () => {
    await withHome((home, fileSystem) =>
      Effect.gen(function* () {
        expect(yield* readMaiaSkills(fileSystem, foldersIn(home))).toEqual(
          [ORCHESTRATION, WORKER].map((skill) => ({
            digest: current(skill),
            harnesses: [
              { id: "claude-code", state: "missing" },
              { id: "codex-cli", state: "missing" },
            ],
            name: skill.name,
            version: skill.version,
          })),
        );
      }),
    );
  });

  it("tells an installed copy from an earlier release and a local edit, and writes nothing", async () => {
    await withHome((home, fileSystem) =>
      Effect.gen(function* () {
        const folders = foldersIn(home);
        const claude = join(home, ".claude/skills");
        const codex = join(home, ".codex/skills");
        const agents = join(home, ".agents/skills");
        const first = yield* fileSystem.readFileString(RELEASE_1);
        yield* writeCopy(
          fileSystem,
          join(claude, "maia-worker"),
          WORKER.markdown,
        );
        yield* writeCopy(fileSystem, join(claude, "maia-orchestration"), EDIT);
        yield* writeCopy(fileSystem, join(codex, "maia-worker"), first);
        yield* writeCopy(
          fileSystem,
          join(agents, "maia-orchestration"),
          ORCHESTRATION.markdown,
        );
        const before = yield* treeOf(fileSystem, home);
        const shown = yield* readMaiaSkills(fileSystem, folders);
        expect(yield* treeOf(fileSystem, home)).toEqual(before);
        expect(shown).toEqual([
          {
            digest: current(ORCHESTRATION),
            harnesses: [
              { digest: digestOf(EDIT), id: "claude-code", state: "edited" },
              {
                digest: current(ORCHESTRATION),
                id: "codex-cli",
                state: "installed",
                version: ORCHESTRATION.version,
              },
            ],
            name: "maia-orchestration",
            version: ORCHESTRATION.version,
          },
          {
            digest: current(WORKER),
            harnesses: [
              {
                digest: current(WORKER),
                id: "claude-code",
                state: "installed",
                version: WORKER.version,
              },
              {
                digest: WORKER.releases[0],
                id: "codex-cli",
                state: "outdated",
                version: 1,
              },
            ],
            name: "maia-worker",
            version: WORKER.version,
          },
        ]);
      }),
    );
  });

  it("shows the copy that most needs a person when Codex holds two", async () => {
    await withHome((home, fileSystem) =>
      Effect.gen(function* () {
        const first = yield* fileSystem.readFileString(RELEASE_1);
        const codex = join(home, ".codex/skills");
        const agents = join(home, ".agents/skills");
        const codexOf = (
          shown: Effect.Success<ReturnType<typeof readMaiaSkills>>,
        ) => shown.find(({ name }) => name === "maia-worker")?.harnesses[1];
        yield* writeCopy(
          fileSystem,
          join(codex, "maia-worker"),
          WORKER.markdown,
        );
        yield* writeCopy(fileSystem, join(agents, "maia-worker"), first);
        expect(
          codexOf(yield* readMaiaSkills(fileSystem, foldersIn(home))),
        ).toMatchObject({ state: "outdated", version: 1 });
        yield* writeCopy(fileSystem, join(codex, "maia-worker"), EDIT);
        expect(
          codexOf(yield* readMaiaSkills(fileSystem, foldersIn(home))),
        ).toEqual({ digest: digestOf(EDIT), id: "codex-cli", state: "edited" });
      }),
    );
  });

  it("reads no folder, oversized or special SKILL.md as a copy", async () => {
    await withHome((home, fileSystem) =>
      Effect.gen(function* () {
        const claude = join(home, ".claude/skills");
        yield* fileSystem.makeDirectory(
          join(claude, "maia-worker", "SKILL.md"),
          { recursive: true },
        );
        yield* writeCopy(
          fileSystem,
          join(claude, "maia-orchestration"),
          "x".repeat(256 * 1024 + 1),
        );
        const shown = yield* readMaiaSkills(fileSystem, foldersIn(home));
        expect(shown.map(({ harnesses }) => harnesses[0])).toEqual([
          { id: "claude-code", state: "missing" },
          { id: "claude-code", state: "missing" },
        ]);
      }),
    );
  });
});
