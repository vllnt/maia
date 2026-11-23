import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { platformLayer } from "../testing/host.js";

import { readAgentPackage, readReleaseArtifacts } from "./artifacts.js";

const AGENT = fileURLToPath(
  new URL("../../../../../packages/agent/", import.meta.url),
);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** Paths below `panel/`, each with its content. */
type PanelFiles = readonly (readonly [path: string, body: string])[];

/** The local panel's build as a Node build places it in `panel/` beside the launcher. */
const PANEL_FILES: PanelFiles = [
  ["assets/index-abc123.js", "export {};"],
  ["index.html", "<!doctype html>"],
];

/** A release directory laid out as a linux-x64 build plus its worker package. */
const makeRelease = async (
  options: {
    readonly cli?: boolean;
    readonly helper?: boolean;
    readonly helperDigest?: string;
    readonly main?: boolean;
    /** The files of `panel/` the manifest lists; none lists no panel. */
    readonly panel?: PanelFiles;
  } = {},
) => {
  const root = await mkdtemp(join(tmpdir(), "maia-release-"));
  roots.push(root);
  await writeFile(join(root, "maia-node.mjs"), "bundle");
  if (options.main ?? true) {
    await writeFile(join(root, "maia-node-main.mjs"), "main");
  }
  if (options.cli ?? true) await writeFile(join(root, "maia.mjs"), "cli");
  await writeFile(join(root, "maia-process-host-linux-x64"), "helper");
  await writeFile(join(root, "node"), "runtime");
  const agent = join(root, "node_modules", "@maiaos", "agent");
  await mkdir(agent, { recursive: true });
  await Promise.all(
    ["package.json", "README.md", "dist"].map((entry) =>
      cp(join(AGENT, entry), join(agent, entry), { recursive: true }),
    ),
  );
  const panel = options.panel ?? [];
  await Promise.all(
    panel.map(async ([path, body]) => {
      await mkdir(dirname(join(root, "panel", path)), { recursive: true });
      await writeFile(join(root, "panel", path), body);
    }),
  );
  const manifest = {
    application: {
      name: "@maiaos/node",
      path: "services/node/dist/bin/maia-node.mjs",
      sha256: sha256("bundle"),
      version: "0.1.0-canary.2",
    },
    artifacts: [
      ...panel.map(([path, body]) => ({
        bytes: Buffer.byteLength(body),
        path: `services/node/dist/bin/panel/${path}`,
        role: "panel",
        sha256: sha256(body),
      })),
      {
        bytes: 4,
        path: "services/node/dist/bin/maia-node-main.mjs",
        role: "application-main",
        sha256: sha256("main"),
      },
      ...(options.helper === false
        ? []
        : [
            {
              bytes: 6,
              path: "services/node/dist/bin/maia-process-host-linux-x64",
              role: "native-helper",
              sha256: options.helperDigest ?? sha256("helper"),
            },
          ]),
    ].filter(
      ({ role }) => role !== "application-main" || options.main !== false,
    ),
    schemaVersion: "maia.release-manifest/v1",
  };
  await writeFile(
    join(root, "maia-node.release.json"),
    JSON.stringify(manifest),
  );
  return root;
};

/**
 * `<prefix>/node_modules/@maiaos/node/dist/bin` holding the release, with
 * `@maiaos/cli` beside the Node package. `linked` is the pnpm global layout:
 * both are links into `.pnpm/@maiaos+<name>@1/node_modules/@maiaos/`, whose
 * real paths have no sibling CLI, and `@maiaos/agent` sits beside the real
 * Node package, not in the release directory.
 */
const moveToNpmLayout = async (
  root: string,
  options: { readonly cliVersion?: string; readonly linked?: boolean } = {},
) => {
  const prefix = await mkdtemp(join(tmpdir(), "maia-npm-"));
  roots.push(prefix);
  const linked = options.linked === true;
  const scope = join(prefix, "node_modules", "@maiaos");
  const store = (name: string) =>
    join(prefix, ".pnpm", `@maiaos+${name}@1`, "node_modules", "@maiaos");
  const real = (name: string) =>
    linked ? join(store(name), name) : join(scope, name);
  await mkdir(scope, { recursive: true });
  await mkdir(join(real("node"), "dist", "bin"), { recursive: true });
  // The pnpm layout keeps the worker package beside the real Node package,
  // not inside the release directory.
  await cp(root, join(real("node"), "dist", "bin"), {
    filter: (path) => !linked || !path.includes("node_modules"),
    recursive: true,
  });
  if (linked) {
    await cp(
      join(root, "node_modules", "@maiaos", "agent"),
      join(store("node"), "agent"),
      { recursive: true },
    );
  }
  if (options.cliVersion !== undefined) {
    await mkdir(join(real("cli"), "dist", "bin"), { recursive: true });
    await writeFile(
      join(real("cli"), "package.json"),
      JSON.stringify({ version: options.cliVersion }),
    );
    await writeFile(join(real("cli"), "dist", "bin", "maia.mjs"), "cli");
  }
  if (options.linked === true) {
    await symlink(real("node"), join(scope, "node"));
    if (options.cliVersion !== undefined)
      await symlink(real("cli"), join(scope, "cli"));
  }
  return {
    agent: join(store("node"), "agent"),
    bin: join(scope, "node", "dist", "bin"),
    cli: join(scope, "cli", "dist", "bin", "maia.mjs"),
  };
};

const read = (root: string) =>
  Effect.runPromise(
    readReleaseArtifacts({
      releaseManifest: join(root, "maia-node.release.json"),
      runtime: join(root, "node"),
    }).pipe(Effect.provide(platformLayer)),
  );

const readError = (root: string) =>
  Effect.runPromise(
    readReleaseArtifacts({
      releaseManifest: join(root, "maia-node.release.json"),
      runtime: join(root, "node"),
    }).pipe(Effect.flip, Effect.provide(platformLayer)),
  );

describe("release artifacts", () => {
  it("hashes the bundle, CLI, helper, runtime and worker package", async () => {
    const root = await makeRelease();
    const artifacts = await read(root);
    expect(artifacts.maiaVersion).toBe("0.1.0-canary.2");
    expect(artifacts.bundle).toEqual({
      bytes: 6,
      path: join(root, "maia-node.mjs"),
      sha256: sha256("bundle"),
    });
    expect(artifacts.main).toEqual({
      bytes: 4,
      path: join(root, "maia-node-main.mjs"),
      sha256: sha256("main"),
    });
    expect(artifacts.runtime.sha256).toBe(sha256("runtime"));
    expect(artifacts.cli).toEqual({
      bytes: 3,
      path: join(root, "maia.mjs"),
      sha256: sha256("cli"),
    });
    expect(artifacts.agent.files.map((file) => file.path)).toEqual(
      expect.arrayContaining([
        "package.json",
        "README.md",
        "dist/managed-worker/main.js",
      ]),
    );
    expect(artifacts.agent.sha256).toMatch(/^[0-9a-f]{64}$/u);
  });

  it("refuses a helper that does not match the manifest", async () => {
    const root = await makeRelease({ helperDigest: sha256("other") });
    expect(await readError(root)).toMatchObject({
      code: "artifacts_invalid",
      message: expect.stringContaining(
        "maia-process-host-linux-x64 does not match",
      ),
    });
  });

  it("refuses a release whose manifest lists no bundle for the launcher", async () => {
    const root = await makeRelease({ main: false });
    expect(await readError(root)).toMatchObject({
      code: "artifacts_invalid",
      message: "The release has no maia-node-main.mjs; rebuild the Node.",
    });
  });

  it("refuses a stage that lacks the bundle file the manifest lists", async () => {
    const root = await makeRelease();
    await rm(join(root, "maia-node-main.mjs"));
    expect(await readError(root)).toMatchObject({ code: "artifacts_invalid" });
  });

  it("refuses a bundle that does not match the manifest", async () => {
    const root = await makeRelease();
    await writeFile(join(root, "maia-node-main.mjs"), "other");
    expect(await readError(root)).toMatchObject({
      code: "artifacts_invalid",
      message: expect.stringContaining("maia-node-main.mjs does not match"),
    });
  });

  it("refuses a stage without the CLI worker MCP launches", async () => {
    const root = await makeRelease({ cli: false });
    expect(await readError(root)).toMatchObject({
      code: "artifacts_invalid",
      message:
        "The release has no maia.mjs; stage apps/cli/dist/bin/maia.mjs beside maia-node.mjs, or install @maiaos/cli beside @maiaos/node.",
    });
  });

  describe("a global install", () => {
    [
      ["npm", false],
      ["pnpm (linked into .pnpm/)", true],
    ].forEach(([name, linked]) => {
      it(`takes the CLI from the @maiaos/cli package beside @maiaos/node under ${String(name)}`, async () => {
        const root = await makeRelease({ cli: false });
        const layout = await moveToNpmLayout(root, {
          cliVersion: "0.1.0-canary.2",
          linked: linked === true,
        });
        const artifacts = await read(layout.bin);
        expect(artifacts.cli).toEqual({
          bytes: 3,
          path: layout.cli,
          sha256: sha256("cli"),
        });
        // The worker package is the one beside the real Node package, not a
        // package a parent folder of the link may hold.
        if (linked === true) {
          expect(artifacts.agent.root).toBe(await realpath(layout.agent));
        }
      });
    });

    it("refuses a CLI at another version than the release, naming both", async () => {
      const root = await makeRelease({ cli: false });
      const layout = await moveToNpmLayout(root, {
        cliVersion: "0.1.0-canary.1",
      });
      expect(await readError(layout.bin)).toMatchObject({
        code: "artifacts_invalid",
        message:
          "The installed @maiaos/cli is 0.1.0-canary.1 but the release is 0.1.0-canary.2; install both packages at the same version.",
      });
    });

    it("refuses when @maiaos/cli is not installed beside it", async () => {
      const root = await makeRelease({ cli: false });
      const layout = await moveToNpmLayout(root);
      expect(await readError(layout.bin)).toMatchObject({
        code: "artifacts_invalid",
        message: expect.stringContaining("install @maiaos/cli beside"),
      });
    });
  });

  it("looks for no sibling CLI outside an npm package layout", async () => {
    const root = await makeRelease({ cli: false });
    const prefix = await mkdtemp(join(tmpdir(), "maia-other-"));
    roots.push(prefix);
    const bin = join(prefix, "other", "node", "dist", "bin");
    await mkdir(bin, { recursive: true });
    await cp(root, bin, { recursive: true });
    const cliBin = join(prefix, "other", "cli", "dist", "bin");
    await mkdir(cliBin, { recursive: true });
    await writeFile(join(cliBin, "maia.mjs"), "stray");
    expect(await readError(bin)).toMatchObject({ code: "artifacts_invalid" });
  });

  it("refuses a build without the linux-x64 helper", async () => {
    const root = await makeRelease({ helper: false });
    const error = await readError(root);
    expect(error.message).toContain("build it on linux-x64");
  });

  it("refuses a worker package that holds a symbolic link", async () => {
    const root = await makeRelease();
    const agent = join(root, "node_modules", "@maiaos", "agent");
    await symlink("/etc/hosts", join(agent, "dist", "linked"));
    const error = await Effect.runPromise(
      readAgentPackage(join(root, "maia-node.mjs")).pipe(
        Effect.flip,
        Effect.provide(platformLayer),
      ),
    );
    expect(error.message).toContain("holds a symbolic link");
  });
  describe("the local panel", () => {
    it("reads each file the manifest lists, relative to panel/ beside the launcher", async () => {
      const root = await makeRelease({ panel: PANEL_FILES });
      const { panel } = await read(root);
      expect(panel?.root).toBe(join(root, "panel"));
      expect(panel?.files).toEqual(
        expect.arrayContaining([
          {
            bytes: 10,
            path: "assets/index-abc123.js",
            sha256: sha256("export {};"),
          },
          {
            bytes: 15,
            path: "index.html",
            sha256: sha256("<!doctype html>"),
          },
        ]),
      );
      expect(panel?.files).toHaveLength(2);
      expect(panel?.bytes).toBe(25);
    });

    it("ships no panel when the manifest lists none, as for a release built before the panel", async () => {
      const root = await makeRelease();
      const artifacts = await read(root);
      expect(artifacts).not.toHaveProperty("panel");
    });

    it("carries the listed files alone, never another file of panel/", async () => {
      const root = await makeRelease({ panel: PANEL_FILES });
      await writeFile(join(root, "panel", "stray.txt"), "not listed");
      const { panel } = await read(root);
      expect(panel?.files.map(({ path }) => path)).not.toContain("stray.txt");
    });

    it("refuses a panel file that does not match the manifest", async () => {
      const root = await makeRelease({ panel: PANEL_FILES });
      await writeFile(join(root, "panel", "assets/index-abc123.js"), "evil();");
      expect(await readError(root)).toMatchObject({
        code: "artifacts_invalid",
        message:
          "panel/assets/index-abc123.js does not match the SHA-256 in the release manifest.",
      });
    });

    it("refuses a stage that lacks a panel file the manifest lists", async () => {
      const root = await makeRelease({ panel: PANEL_FILES });
      await rm(join(root, "panel", "index.html"));
      expect(await readError(root)).toMatchObject({
        code: "artifacts_invalid",
        message: expect.stringContaining("Could not read the panel build"),
      });
    });

    it("refuses a panel without its page, which the Node would answer with 404 everywhere", async () => {
      const root = await makeRelease({
        panel: [["assets/index-abc123.js", "export {};"]],
      });
      expect(await readError(root)).toMatchObject({
        code: "artifacts_invalid",
        message: "The release panel has no panel/index.html.",
      });
    });

    it("refuses a panel file listed outside panel/ beside the launcher", async () => {
      const root = await makeRelease({ panel: PANEL_FILES });
      const path = join(root, "maia-node.release.json");
      const manifest = JSON.parse(await readFile(path, "utf8")) as {
        artifacts: { path: string; role: string }[];
      };
      manifest.artifacts.forEach((artifact) => {
        if (artifact.path.endsWith("index.html")) {
          artifact.path = "services/node/dist/index.html";
        }
      });
      await writeFile(path, JSON.stringify(manifest));
      expect(await readError(root)).toMatchObject({
        code: "artifacts_invalid",
        message: expect.stringContaining(
          "is not in panel/ beside the launcher",
        ),
      });
    });

    it("refuses a panel file that is a symbolic link", async () => {
      const root = await makeRelease({ panel: PANEL_FILES });
      await rm(join(root, "panel", "assets/index-abc123.js"));
      await symlink(
        "/etc/hostname",
        join(root, "panel", "assets/index-abc123.js"),
      );
      expect(await readError(root)).toMatchObject({
        code: "artifacts_invalid",
        message: expect.stringContaining(
          "The panel build holds a symbolic link",
        ),
      });
    });
  });
});
