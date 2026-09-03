import {
  chmod,
  cp,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  inspectManagedPiWorkerArtifact,
  readEmbeddedManagedPiWorkerReleaseIdentity,
  releaseIdentityOf,
  verifyResolvedManagedPiWorkerArtifact,
} from "./managed-pi-artifact.js";

const roots = new Set<string>();

afterEach(async () => {
  await Promise.all(
    [...roots].map((root) => rm(root, { force: true, recursive: true })),
  );
  roots.clear();
});

const packageRoot = (): string => {
  const entry = fileURLToPath(
    import.meta.resolve("@maiaos/agent-harness/managed-worker"),
  );
  return dirname(dirname(dirname(entry)));
};

const copiedPackage = async (): Promise<string> => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "maia-managed-artifact-")),
  );
  roots.add(root);
  const target = join(root, "agent-harness");
  await cp(packageRoot(), target, { recursive: true });
  return target;
};

describe("managed Pi worker artifact authority", () => {
  it("binds the interpreter, entry, package identity, and exact closure", async () => {
    const entryPath = fileURLToPath(
      import.meta.resolve("@maiaos/agent-harness/managed-worker"),
    );
    const artifact = inspectManagedPiWorkerArtifact({ entryPath });

    expect(artifact).toMatchObject({
      entryPath: await realpath(entryPath),
      interpreterVersion: "24.19.0",
      packageName: "@maiaos/agent-harness",
    });
    expect(artifact.closurePhysicalIdentities.length).toBeGreaterThan(
      artifact.entries.length,
    );
    expect(artifact.entries.map(({ relativePath }) => relativePath)).toEqual(
      expect.arrayContaining([
        "README.md",
        "dist/managed-worker/main.js",
        "package.json",
      ]),
    );
    expect(() => {
      verifyResolvedManagedPiWorkerArtifact(artifact);
    }).not.toThrow();
  });

  it("rejects a worker graph with an external package import", async () => {
    const root = await copiedPackage();
    const entryPath = join(root, "dist/managed-worker/main.js");
    const metafilePath = join(root, "dist/managed-worker/main.meta.json");
    const metafile = JSON.parse(await readFile(metafilePath, "utf8")) as {
      outputs: Record<string, { imports: unknown[] }>;
    };
    const output = Object.values(metafile.outputs)[0];
    if (output === undefined) throw new Error("Missing worker output.");
    output.imports.push({ external: true, path: "unverified-package" });
    await writeFile(metafilePath, JSON.stringify(metafile), "utf8");

    expect(() => inspectManagedPiWorkerArtifact({ entryPath })).toThrow();
  });

  it("rejects closure replacement after authorization", async () => {
    const root = await copiedPackage();
    const entryPath = join(root, "dist/managed-worker/main.js");
    const artifact = inspectManagedPiWorkerArtifact({ entryPath });
    await writeFile(entryPath, "throw new Error('replacement');\n", "utf8");

    expect(() => {
      verifyResolvedManagedPiWorkerArtifact(artifact);
    }).toThrow();
  });

  it("rejects closure identity changes after authorization", async () => {
    const root = await copiedPackage();
    const entryPath = join(root, "dist/managed-worker/main.js");
    const artifact = inspectManagedPiWorkerArtifact({ entryPath });
    await chmod(join(root, "README.md"), 0o600);

    expect(() => {
      verifyResolvedManagedPiWorkerArtifact(artifact);
    }).toThrow();
  });

  it("treats a source build without embedded identity as unqualified", () => {
    expect(readEmbeddedManagedPiWorkerReleaseIdentity()).toBeUndefined();
  });

  it("rejects an embedded release identity from a different closure", () => {
    const entryPath = fileURLToPath(
      import.meta.resolve("@maiaos/agent-harness/managed-worker"),
    );
    const artifact = inspectManagedPiWorkerArtifact({ entryPath });

    expect(() =>
      inspectManagedPiWorkerArtifact({
        entryPath,
        expectedRelease: {
          ...releaseIdentityOf(artifact),
          entrySha256: "0".repeat(64),
        },
      }),
    ).toThrow();
  });
});
