import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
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
  } = {},
) => {
  const root = await mkdtemp(join(tmpdir(), "maia-release-"));
  roots.push(root);
  await writeFile(join(root, "maia-node.mjs"), "bundle");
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
    artifacts:
      options.helper === false
        ? []
        : [
            {
              bytes: 6,
              path: "services/node/dist/bin/maia-process-host-linux-x64",
              role: "native-helper",
              sha256: options.helperDigest ?? sha256("helper"),
            },
          ],
    schemaVersion: "maia.release-manifest/v1",
  };
  await writeFile(
    join(root, "maia-node.release.json"),
    JSON.stringify(manifest),
  );
  return root;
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

  it("refuses a stage without the CLI worker MCP launches", async () => {
    const root = await makeRelease({ cli: false });
    expect(await readError(root)).toMatchObject({
      code: "artifacts_invalid",
      message:
        "The release has no maia.mjs; stage apps/cli/dist/bin/maia.mjs beside maia-node.mjs.",
    });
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
