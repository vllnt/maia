import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

/** A release directory laid out as a linux-x64 build plus its worker package. */
const makeRelease = async (
  options: {
    readonly cli?: boolean;
    readonly helper?: boolean;
    readonly helperDigest?: string;
    readonly main?: boolean;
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
  const manifest = {
    application: {
      name: "@maiaos/node",
      path: "services/node/dist/bin/maia-node.mjs",
      sha256: sha256("bundle"),
      version: "0.1.0-canary.2",
    },
    artifacts: [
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
});
