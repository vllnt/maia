import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Option, Semaphore } from "effect";
import { describe, expect, it } from "vitest";

import { maiaSkillOf } from "../maia-skills/index.js";

import { maiaSkillFoldersOf, readMaiaSkills } from "./maia-skills.js";

const SKILL = maiaSkillOf("maia-orchestration");
const CURRENT = `sha256:${SKILL.digest}`;
const digestOf = (text: string) =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`;
const EDIT = `${SKILL.markdown}\nA local note.\n`;
/** The first released `maia-orchestration`, byte for byte, from git history. */
const RELEASE_1 = fileURLToPath(
  new URL("fixtures/maia-orchestration-release-1.txt", import.meta.url),
);
const ROOT_USER = process.getuid?.() === 0;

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

const showIn = (
  fileSystem: FileSystem.FileSystem,
  home: string,
  reads?: Semaphore.Semaphore,
) =>
  Effect.flatMap(
    reads === undefined ? Semaphore.make(1) : Effect.succeed(reads),
    (permit) =>
      readMaiaSkills(
        fileSystem,
        maiaSkillFoldersOf({ ["HOME"]: home }),
        permit,
      ),
  );

/** The copy each harness shows, by harness. */
const copiesIn = (fileSystem: FileSystem.FileSystem, home: string) =>
  Effect.map(showIn(fileSystem, home), (shown) =>
    Object.fromEntries(
      (shown[0]?.harnesses ?? []).map((copy) => [copy.id, copy]),
    ),
  );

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

const claudeCopy = (home: string) =>
  join(home, ".claude/skills/maia-orchestration");
const codexCopy = (home: string) =>
  join(home, ".codex/skills/maia-orchestration");
const agentsCopy = (home: string) =>
  join(home, ".agents/skills/maia-orchestration");

/** Every path under the home with its kind, size, mode and modification time. */
const treeOf = (fileSystem: FileSystem.FileSystem, home: string) =>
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
  it("reads Claude Code's config folder and Codex's home and agents folders, each on its own", () => {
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
        ["CLAUDE_CONFIG_DIR"]: "relative",
        ["CODEX_HOME"]: "",
        ["HOME"]: "/h",
      }),
      "a variable that is not an absolute path falls back to the default",
    ).toEqual(maiaSkillFoldersOf({ ["HOME"]: "/h" }));
    expect(
      maiaSkillFoldersOf({ ["CODEX_HOME"]: "/x", ["HOME"]: "home" }),
      "Codex needs no Claude folder",
    ).toEqual({ "claude-code": [], "codex-cli": ["/x/skills"] });
    expect(maiaSkillFoldersOf({})).toEqual({
      "claude-code": [],
      "codex-cli": [],
    });
  });

  it("lists only the skills a person installs, each missing from an empty home", async () => {
    await withHome((home, fileSystem) =>
      Effect.gen(function* () {
        expect(yield* showIn(fileSystem, home)).toEqual([
          {
            digest: CURRENT,
            harnesses: [
              { id: "claude-code", state: "missing" },
              { id: "codex-cli", state: "missing" },
            ],
            name: "maia-orchestration",
            version: SKILL.version,
          },
        ]);
      }),
    );
  });

  it("tells an installed copy from an earlier release and a local edit, and writes nothing", async () => {
    await withHome((home, fileSystem) =>
      Effect.gen(function* () {
        const first = yield* fileSystem.readFileString(RELEASE_1);
        yield* writeCopy(fileSystem, claudeCopy(home), SKILL.markdown);
        yield* writeCopy(fileSystem, codexCopy(home), first);
        const before = yield* treeOf(fileSystem, home);
        expect(yield* copiesIn(fileSystem, home)).toEqual({
          "claude-code": {
            digest: CURRENT,
            id: "claude-code",
            state: "installed",
            version: SKILL.version,
          },
          "codex-cli": {
            digest: SKILL.releases[0],
            id: "codex-cli",
            state: "outdated",
            version: 1,
          },
        });
        expect(yield* treeOf(fileSystem, home)).toEqual(before);
        yield* writeCopy(fileSystem, claudeCopy(home), EDIT);
        expect((yield* copiesIn(fileSystem, home))["claude-code"]).toEqual({
          digest: digestOf(EDIT),
          id: "claude-code",
          state: "edited",
        });
      }),
    );
  });

  it("shows the copy that most needs a person when Codex holds two", async () => {
    await withHome((home, fileSystem) =>
      Effect.gen(function* () {
        const first = yield* fileSystem.readFileString(RELEASE_1);
        yield* writeCopy(fileSystem, codexCopy(home), SKILL.markdown);
        yield* writeCopy(fileSystem, agentsCopy(home), first);
        expect((yield* copiesIn(fileSystem, home))["codex-cli"]).toMatchObject({
          state: "outdated",
          version: 1,
        });
        yield* writeCopy(fileSystem, codexCopy(home), EDIT);
        expect((yield* copiesIn(fileSystem, home))["codex-cli"]).toEqual({
          digest: digestOf(EDIT),
          id: "codex-cli",
          state: "edited",
        });
      }),
    );
  });

  it("follows a link inside the harness folders and gives no digest for one that leaves them", async () => {
    await withHome((home, fileSystem) =>
      Effect.gen(function* () {
        yield* writeCopy(fileSystem, agentsCopy(home), SKILL.markdown);
        yield* fileSystem.makeDirectory(dirname(claudeCopy(home)), {
          recursive: true,
        });
        yield* fileSystem.symlink(agentsCopy(home), claudeCopy(home));
        expect(
          (yield* copiesIn(fileSystem, home))["claude-code"],
        ).toMatchObject({ state: "installed" });
        const outside = join(home, "outside");
        yield* writeCopy(fileSystem, outside, SKILL.markdown);
        yield* fileSystem.makeDirectory(codexCopy(home), { recursive: true });
        yield* fileSystem.symlink(
          join(outside, "SKILL.md"),
          join(codexCopy(home), "SKILL.md"),
        );
        yield* fileSystem.remove(agentsCopy(home), { recursive: true });
        expect((yield* copiesIn(fileSystem, home))["codex-cli"]).toEqual({
          id: "codex-cli",
          state: "unreadable",
        });
      }),
    );
  });

  it("reads a FIFO, a folder, an oversized file or a file it may not open as unreadable, without a digest", async () => {
    await withHome((home, fileSystem) =>
      Effect.gen(function* () {
        yield* fileSystem.makeDirectory(claudeCopy(home), { recursive: true });
        execFileSync("mkfifo", [join(claudeCopy(home), "SKILL.md")]);
        yield* fileSystem.makeDirectory(join(codexCopy(home), "SKILL.md"), {
          recursive: true,
        });
        expect(yield* copiesIn(fileSystem, home)).toEqual({
          "claude-code": { id: "claude-code", state: "unreadable" },
          "codex-cli": { id: "codex-cli", state: "unreadable" },
        });
        yield* fileSystem.remove(claudeCopy(home), { recursive: true });
        yield* writeCopy(
          fileSystem,
          claudeCopy(home),
          "x".repeat(256 * 1024 + 1),
        );
        yield* fileSystem.remove(codexCopy(home), { recursive: true });
        yield* writeCopy(fileSystem, codexCopy(home), SKILL.markdown);
        yield* fileSystem.chmod(join(codexCopy(home), "SKILL.md"), 0o000);
        expect(yield* copiesIn(fileSystem, home)).toEqual({
          "claude-code": { id: "claude-code", state: "unreadable" },
          "codex-cli": ROOT_USER
            ? expect.objectContaining({ state: "installed" })
            : { id: "codex-cli", state: "unreadable" },
        });
      }),
    );
  });

  it("refuses a file that grew past its stat, reading at most the bound and one byte", async () => {
    const sizes: number[] = [];
    await withHome((home, fileSystem) =>
      Effect.gen(function* () {
        yield* writeCopy(fileSystem, claudeCopy(home), SKILL.markdown);
        const growing: FileSystem.FileSystem = {
          ...fileSystem,
          open: (path, options) =>
            Effect.map(
              fileSystem.open(path, options),
              (file) =>
                new Proxy(file, {
                  get: (target, key) =>
                    key === "readAlloc"
                      ? (size: number, at?: { position?: bigint }) => {
                          sizes.push(size);
                          return Effect.map(
                            target.readAlloc(size, at),
                            Option.map((read) => new Uint8Array([...read, 10])),
                          );
                        }
                      : (Reflect.get(target, key) as unknown),
                }),
            ),
        };
        expect((yield* copiesIn(growing, home))["claude-code"]).toEqual({
          id: "claude-code",
          state: "unreadable",
        });
      }),
    );
    expect(sizes).toEqual([256 * 1024 + 1]);
  });

  it("gives up on an open that never returns, and a stuck open keeps the one permit, so no later read opens or waits", async () => {
    let opens = 0;
    await withHome((home, fileSystem) =>
      Effect.gen(function* () {
        yield* writeCopy(fileSystem, claudeCopy(home), SKILL.markdown);
        yield* writeCopy(fileSystem, codexCopy(home), SKILL.markdown);
        const stuck: FileSystem.FileSystem = {
          ...fileSystem,
          open: () => {
            opens += 1;
            return Effect.uninterruptible(Effect.never);
          },
        };
        const reads = yield* Semaphore.make(1);
        const unreadable = [
          { id: "claude-code", state: "unreadable" },
          { id: "codex-cli", state: "unreadable" },
        ];
        const first = Date.now();
        expect((yield* showIn(stuck, home, reads))[0]?.harnesses).toEqual(
          unreadable,
        );
        expect(Date.now() - first).toBeLessThan(4000);
        const second = Date.now();
        expect((yield* showIn(stuck, home, reads))[0]?.harnesses).toEqual(
          unreadable,
        );
        expect(Date.now() - second).toBeLessThan(1000);
        expect(opens).toBe(1);
      }),
    );
  });

  it("gives up on a harness folder whose real path never returns, and asks no second time while it hangs", async () => {
    let hangs = 0;
    await withHome((home, fileSystem) =>
      Effect.gen(function* () {
        yield* writeCopy(fileSystem, codexCopy(home), SKILL.markdown);
        const hung: FileSystem.FileSystem = {
          ...fileSystem,
          realPath: (path) => {
            if (!path.endsWith("/.claude/skills"))
              return fileSystem.realPath(path);
            hangs += 1;
            return Effect.never;
          },
        };
        const reads = yield* Semaphore.make(1);
        const started = Date.now();
        expect((yield* showIn(hung, home, reads))[0]?.harnesses).toEqual([
          { id: "claude-code", state: "unreadable" },
          { id: "codex-cli", state: "unreadable" },
        ]);
        expect(Date.now() - started).toBeLessThan(4000);
        yield* showIn(hung, home, reads);
        expect(hangs).toBe(1);
      }),
    );
  });
});
