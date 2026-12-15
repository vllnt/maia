import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  inspectSkillsFiles,
  skillsPackageFolders,
  skillsPackageLimits,
  verifySkillsPackage,
} from "./skills-package.js";

type Input = Parameters<typeof inspectSkillsFiles>[0];

const inspect = (input: Input) =>
  Effect.runPromise(
    inspectSkillsFiles(input).pipe(Effect.provide(NodeFileSystem.layer)),
  );
const verify = (artifact: Awaited<ReturnType<typeof inspect>>) =>
  Effect.runPromise(
    verifySkillsPackage(artifact).pipe(Effect.provide(NodeFileSystem.layer)),
  );
const folderList = (moduleFile: string) =>
  Effect.runPromise(
    skillsPackageFolders(moduleFile).pipe(Effect.provide(NodeFileSystem.layer)),
  );
/** The refusal message, or an empty string when the check passed. */
const refusal = (input: Input) => inspect(input).then(() => "", String);
const verifyRefusal = (artifact: Awaited<ReturnType<typeof inspect>>) =>
  verify(artifact).then(() => "", String);

const roots: string[] = [];
afterEach(() => {
  roots.splice(0).forEach((root) => {
    rmSync(root, { force: true, recursive: true });
  });
});

const put = (path: string, text: string, mode = 0o644): void => {
  mkdirSync(join(path, ".."), { mode: 0o755, recursive: true });
  writeFileSync(path, text);
  chmodSync(path, mode);
};

const manifest = (name: string, extra: object = {}): string =>
  JSON.stringify({
    name,
    version: name === "skills" ? "1.7.0" : "1.0.0",
    ...extra,
  });

/** A stand-in install: the Node's module beside `node_modules` with skills, tar and yaml. */
const install = () => {
  const base = mkdtempSync(join(tmpdir(), "maia-skills-package-"));
  roots.push(base);
  const modules = join(base, "install/node_modules");
  put(join(modules, "@maiaos/node/package.json"), manifest("@maiaos/node"));
  put(join(modules, "@maiaos/node/main.mjs"), "");
  put(
    join(modules, "skills/package.json"),
    manifest("skills", {
      bin: { skills: "bin/cli.mjs" },
      dependencies: { tar: "^7", yaml: "^2" },
    }),
  );
  put(
    join(modules, "skills/bin/cli.mjs"),
    "import '../dist/cli.mjs';\n",
    0o755,
  );
  put(join(modules, "skills/dist/cli.mjs"), "import './chunk.mjs';\n");
  put(join(modules, "skills/dist/chunk.mjs"), "export const a = 1;\n");
  put(join(modules, "skills/README.md"), "notes\n");
  put(join(modules, "tar/package.json"), manifest("tar"));
  put(join(modules, "tar/index.js"), "module.exports = {};\n");
  put(join(modules, "yaml/package.json"), manifest("yaml"));
  put(join(modules, "yaml/index.js"), "module.exports = {};\n");
  [
    join(base, "install"),
    modules,
    join(modules, "@maiaos"),
    join(modules, "@maiaos/node"),
  ].forEach((path) => {
    chmodSync(path, 0o755);
  });
  return {
    base,
    fromUrl: pathToFileURL(join(modules, "@maiaos/node/main.mjs")).href,
    modules,
  };
};

describe("bundled Skills package identity", () => {
  it("binds the entry and the closure", async () => {
    const { fromUrl, modules } = install();
    const artifact = await inspect({ fromUrl });
    expect(artifact.entryPath.endsWith("skills/bin/cli.mjs")).toBe(true);
    expect(artifact.version).toBe("1.7.0");
    expect(
      artifact.files.map((file) => relative(realpathSync(modules), file)),
    ).toEqual(
      expect.arrayContaining([
        join("skills", "dist", "chunk.mjs"),
        join("tar", "index.js"),
        join("yaml", "index.js"),
      ]),
    );
    expect(await verifyRefusal(artifact)).toBe("");
  });

  it("reports the files by their real paths when the install sits behind a link", async () => {
    const { base, fromUrl } = install();
    const link = `${base}-link`;
    symlinkSync(base, link);
    roots.push(link);
    const artifact = await inspect({
      fromUrl: fromUrl.replace(base, link),
    });
    const real = realpathSync(base);
    expect(artifact.files.every((file) => file.startsWith(`${real}/`))).toBe(
      true,
    );
    expect(await verifyRefusal(artifact)).toBe("");
  });

  it("refuses a nested dependency planted inside the package after the check", async () => {
    const { fromUrl, modules } = install();
    const artifact = await inspect({ fromUrl });
    put(join(modules, "skills/node_modules/tar/package.json"), manifest("tar"));
    put(join(modules, "skills/node_modules/tar/index.js"), "// planted\n");
    expect(await verifyRefusal(artifact)).toMatch(/Skills/u);
  });

  it("refuses a swapped file whose size and modification time were restored exactly", async () => {
    const { fromUrl, modules } = install();
    const chunk = join(modules, "skills/dist/chunk.mjs");
    // Whole seconds survive the round trip through a JavaScript number, so the restored time equals the old one to the nanosecond.
    utimesSync(chunk, 1_700_000_000, 1_700_000_000);
    const artifact = await inspect({ fromUrl });
    const before = statSync(chunk, { bigint: true });
    writeFileSync(chunk, "export const a = 2;\n");
    utimesSync(chunk, 1_700_000_000, 1_700_000_000);
    const after = statSync(chunk, { bigint: true });
    expect(after.size).toBe(before.size);
    expect(after.mtimeNs).toBe(before.mtimeNs);
    expect(after.ctimeNs).not.toBe(before.ctimeNs);
    expect(await verifyRefusal(artifact)).toMatch(/Skills/u);
  });

  it("refuses a file changed through a shared writable mapping, which moves no timestamp", async () => {
    const { fromUrl, modules } = install();
    const artifact = await inspect({ fromUrl });
    const chunk = join(modules, "skills/dist/chunk.mjs");
    // The first write through a mapping may move the times; the check hashes every code file in full, so it must refuse either way.
    execFileSync(
      "python3",
      [
        "-I",
        "-S",
        "-B",
        "-c",
        "import mmap, os, sys\nfd = os.open(sys.argv[1], os.O_RDWR)\nm = mmap.mmap(fd, 0, flags=mmap.MAP_SHARED, prot=mmap.PROT_READ | mmap.PROT_WRITE)\nm[0] = m[0] ^ 1",
        chunk,
      ],
      { timeout: 30_000 },
    );
    expect(await verifyRefusal(artifact)).toMatch(/Skills/u);
  });

  it("refuses an added file, a removed file and an unsafe mode after the check", async () => {
    const { fromUrl, modules } = install();
    const artifact = await inspect({ fromUrl });
    const chunk = join(modules, "skills/dist/chunk.mjs");
    chmodSync(chunk, 0o666);
    expect(await verifyRefusal(artifact)).toMatch(/Skills/u);
    chmodSync(chunk, 0o644);
    expect(await verifyRefusal(artifact)).toBe("");
    put(join(modules, "skills/dist/extra.mjs"), "// added\n");
    expect(await verifyRefusal(artifact)).toMatch(/Skills/u);
    rmSync(join(modules, "skills/dist/extra.mjs"));
    rmSync(chunk);
    expect(await verifyRefusal(artifact)).toMatch(/Skills/u);
  });

  it("refuses an install a login umask of 002 left group-writable until chmod -R go-w clears its node_modules", async () => {
    const { fromUrl, modules } = install();
    chmodSync(join(modules, "tar"), 0o775);
    chmodSync(join(modules, "skills/dist/chunk.mjs"), 0o664);
    expect(await refusal({ fromUrl })).toMatch(/Skills/u);
    execFileSync("chmod", ["-R", "go-w", modules]);
    expect(await refusal({ fromUrl })).toBe("");
  });

  it("names, for a fix command, exactly the real folders whose files the check reads", async () => {
    const { fromUrl, modules } = install();
    const artifact = await inspect({ fromUrl });
    const folders = await folderList(fileURLToPath(fromUrl));
    const real = realpathSync(modules);

    expect(folders.toSorted()).toEqual(
      ["@maiaos/node", "skills", "tar", "yaml"].map((name) => join(real, name)),
    );
    expect(
      artifact.files.every((file) =>
        folders.some((folder) => file.startsWith(`${folder}/`)),
      ),
    ).toBe(true);
    expect(await folderList(join(real, "missing.mjs"))).toEqual([]);
  });

  it("passes once a chmod of the named folders clears an install a login umask of 002 left writable, the Node's manifest included", async () => {
    const { fromUrl, modules } = install();
    chmodSync(join(modules, "@maiaos/node/package.json"), 0o664);
    chmodSync(join(modules, "skills/dist"), 0o775);
    expect(await refusal({ fromUrl })).toMatch(/Skills/u);
    const folders = await folderList(fileURLToPath(fromUrl));
    execFileSync("chmod", ["-R", "go-w", ...folders]);
    expect(await refusal({ fromUrl })).toBe("");
  });

  it("binds a nested dependency that exists at the check", async () => {
    const { fromUrl, modules } = install();
    put(join(modules, "skills/node_modules/tar/package.json"), manifest("tar"));
    put(join(modules, "skills/node_modules/tar/index.js"), "// nested\n");
    chmodSync(join(modules, "skills/node_modules"), 0o755);
    chmodSync(join(modules, "skills/node_modules/tar"), 0o755);
    const artifact = await inspect({ fromUrl });
    expect(
      artifact.files.some((file) => file.includes("skills/node_modules/tar/")),
    ).toBe(true);
    expect(artifact.files.includes(join(modules, "tar/index.js"))).toBe(false);
  });

  it("refuses a package beside the Node's install, not under it", async () => {
    const { base, modules } = install();
    const app = join(base, "app/node_modules/@maiaos/node");
    put(join(app, "package.json"), manifest("@maiaos/node"));
    put(join(app, "main.mjs"), "");
    [
      join(base, "app"),
      join(base, "app/node_modules"),
      join(base, "app/node_modules/@maiaos"),
      app,
    ].forEach((path) => {
      chmodSync(path, 0o755);
    });
    expect(modules.startsWith(base)).toBe(true);
    put(
      join(base, "node_modules/skills/package.json"),
      manifest("skills", { bin: { skills: "bin/cli.mjs" } }),
    );
    put(join(base, "node_modules/skills/bin/cli.mjs"), "", 0o755);
    chmodSync(join(base, "node_modules"), 0o755);
    expect(
      await refusal({ fromUrl: pathToFileURL(join(app, "main.mjs")).href }),
    ).toMatch(/Skills/u);
  });

  it("accepts the CLI nested in the Node's own package folder", async () => {
    const { fromUrl, modules } = install();
    const nested = join(modules, "@maiaos/node/node_modules");
    mkdirSync(nested, { mode: 0o755, recursive: true });
    renameSync(join(modules, "skills"), join(nested, "skills"));
    expect(await refusal({ fromUrl })).toBe("");
  });

  it("refuses an oversize file before reading it", async () => {
    const { fromUrl, modules } = install();
    put(
      join(modules, "skills/dist/huge.mjs"),
      "x".repeat(skillsPackageLimits.maximumFileBytes + 1),
    );
    expect(await refusal({ fromUrl })).toMatch(/Skills/u);
  });

  it("refuses a package with too many entries", async () => {
    const { fromUrl, modules } = install();
    mkdirSync(join(modules, "skills/dist/many"), { mode: 0o755 });
    Array.from({ length: skillsPackageLimits.maximumEntries + 1 }).forEach(
      (_unused, index) => {
        writeFileSync(
          join(modules, `skills/dist/many/f${String(index)}.txt`),
          "",
        );
      },
    );
    expect(await refusal({ fromUrl })).toMatch(/Skills/u);
  });

  it.each([
    ["the entry file", "skills/bin/cli.mjs"],
    ["the CLI bundle", "skills/dist/cli.mjs"],
    ["an imported chunk", "skills/dist/chunk.mjs"],
    ["the manifest", "skills/package.json"],
    ["a dependency", "tar/index.js"],
    ["a dependency manifest", "yaml/package.json"],
  ])("refuses a launch after %s changed", async (_name, file) => {
    const { fromUrl, modules } = install();
    const artifact = await inspect({ fromUrl });
    const path = join(modules, file);
    writeFileSync(path, `${file.endsWith(".json") ? "{}" : ""}// changed\n`);
    chmodSync(path, 0o755);
    expect(await verifyRefusal(artifact)).toMatch(/Skills/u);
  });

  it("refuses a file added to the closure after the check", async () => {
    const { fromUrl, modules } = install();
    const artifact = await inspect({ fromUrl });
    put(join(modules, "skills/dist/extra.mjs"), "export {};\n");
    expect(await verifyRefusal(artifact)).toMatch(/Skills/u);
  });

  it.each([
    [
      "a wrong version",
      (modules: string) => {
        put(
          join(modules, "skills/package.json"),
          JSON.stringify({
            bin: { skills: "bin/cli.mjs" },
            name: "skills",
            version: "1.6.0",
          }),
        );
      },
    ],
    [
      "a bin outside the package",
      (modules: string) => {
        put(
          join(modules, "skills/package.json"),
          JSON.stringify({
            bin: { skills: "../tar/index.js" },
            name: "skills",
            version: "1.7.0",
          }),
        );
      },
    ],
    [
      "a group-writable code file",
      (modules: string) => {
        chmodSync(join(modules, "skills/dist/chunk.mjs"), 0o664);
      },
    ],
    [
      "a world-writable dependency",
      (modules: string) => {
        chmodSync(join(modules, "yaml/index.js"), 0o666);
      },
    ],
    [
      "a group-writable directory",
      (modules: string) => {
        chmodSync(join(modules, "skills/dist"), 0o775);
      },
    ],
    [
      "a missing dependency",
      (modules: string) => {
        rmSync(join(modules, "yaml"), { recursive: true });
      },
    ],
    [
      "a link inside the package",
      (modules: string) => {
        symlinkSync(
          join(modules, "tar/index.js"),
          join(modules, "skills/dist/link.mjs"),
        );
      },
    ],
  ])("refuses %s at the check", async (_name, damage) => {
    const { fromUrl, modules } = install();
    damage(modules);
    expect(await refusal({ fromUrl })).toMatch(/Skills/u);
  });

  it("allows a package-manager link and refuses a substitute outside the install", async () => {
    const { fromUrl, modules } = install();
    const store = join(modules, ".store/tar");
    mkdirSync(join(store, ".."), { mode: 0o755, recursive: true });
    rmSync(join(modules, "tar"), { recursive: true });
    put(join(store, "package.json"), manifest("tar"));
    put(join(store, "index.js"), "module.exports = {};\n");
    chmodSync(store, 0o755);
    symlinkSync(store, join(modules, "tar"));
    expect(await refusal({ fromUrl })).toBe("");
    const outside = mkdtempSync(join(tmpdir(), "maia-skills-outside-"));
    roots.push(outside);
    put(join(outside, "package.json"), manifest("tar"));
    put(join(outside, "index.js"), "module.exports = {};\n");
    chmodSync(outside, 0o755);
    rmSync(join(modules, "tar"));
    symlinkSync(outside, join(modules, "tar"));
    expect(await refusal({ fromUrl })).toMatch(/Skills/u);
  });

  it("refuses a package that resolves from a different install", async () => {
    const other = mkdtempSync(join(tmpdir(), "maia-skills-other-"));
    roots.push(other);
    put(join(other, "main.mjs"), "");
    expect(
      await refusal({ fromUrl: pathToFileURL(join(other, "main.mjs")).href }),
    ).toMatch(/Skills/u);
  });
});
