import { realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  makeRelease,
  moveToNpmLayout,
  read,
  readError,
  sha256,
  useReleaseStages,
} from "./testing/release-stage.js";

useReleaseStages();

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
        "The release has no maia.mjs; stage apps/cli/dist/bin/maia.mjs beside maia-node.mjs, or rebuild the Node.",
    });
  });

  describe("a global install", () => {
    [
      ["npm", false],
      ["pnpm (linked into .pnpm/)", true],
    ].forEach(([name, linked]) => {
      it(`takes the CLI the Node package carries beside its bundle under ${String(name)}`, async () => {
        const root = await makeRelease();
        const layout = await moveToNpmLayout(root, {
          linked: linked === true,
        });
        const artifacts = await read(layout.bin);
        expect(artifacts.cli).toEqual({
          bytes: 3,
          path: join(layout.bin, "maia.mjs"),
          sha256: sha256("cli"),
        });
        // The worker package is the one beside the real Node package, not a
        // package a parent folder of the link may hold.
        if (linked === true) {
          expect(artifacts.agent.root).toBe(await realpath(layout.agent));
        }
      });
    });

    it("never takes the CLI from a @maiaos/cli package beside @maiaos/node", async () => {
      const root = await makeRelease({ cli: false });
      const layout = await moveToNpmLayout(root, {
        cliVersion: "0.1.0-canary.2",
      });
      expect(await readError(layout.bin)).toMatchObject({
        code: "artifacts_invalid",
        message: expect.stringContaining("The release has no maia.mjs"),
      });
    });
  });

  it("refuses a build without the linux-x64 helper", async () => {
    const root = await makeRelease({ helper: false });
    const error = await readError(root);
    expect(error.message).toContain("build it on linux-x64");
  });
});
