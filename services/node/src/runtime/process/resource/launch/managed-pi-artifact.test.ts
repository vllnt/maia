import { createHash } from "node:crypto";
import { closeSync, openSync, truncateSync, writeFileSync } from "node:fs";
import {
  chmod,
  cp,
  link,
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
  hashDescriptor,
  inspectManagedPiWorkerArtifact,
  readEmbeddedManagedPiWorkerReleaseIdentity,
  releaseIdentityOf,
  verifyResolvedManagedPiWorkerArtifact,
  writablePackageFolder,
} from "./managed-pi-artifact.js";

const roots = new Set<string>();

const withFile = async (
  bytes: Buffer,
  run: (descriptor: number, path: string) => void,
): Promise<void> => {
  const root = await mkdtemp(join(tmpdir(), "maia-hash-"));
  roots.add(root);
  const path = join(root, "file");
  await writeFile(path, bytes);
  const descriptor = openSync(path, "r");
  try {
    run(descriptor, path);
  } finally {
    closeSync(descriptor);
  }
};

afterEach(async () => {
  await Promise.all(
    [...roots].map((root) => rm(root, { force: true, recursive: true })),
  );
  roots.clear();
});

const packageRoot = (): string => {
  const entry = fileURLToPath(
    import.meta.resolve("@maiaos/agent/managed-worker"),
  );
  return dirname(dirname(dirname(entry)));
};

const copiedPackage = async (): Promise<string> => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "maia-managed-artifact-")),
  );
  roots.add(root);
  const target = join(root, "agent");
  await cp(packageRoot(), target, { recursive: true });
  return target;
};

const workspaceIdentity = (root: string) =>
  releaseIdentityOf(
    inspectManagedPiWorkerArtifact({
      entryPath: join(root, "dist/managed-worker/main.js"),
    }),
  );

/** What the inspection throws when the Node runs as `runtime`. */
const runtimeRefusal = (root: string, runtime: string): unknown => {
  const original = process.execPath;
  process.execPath = runtime;
  try {
    inspectManagedPiWorkerArtifact({
      entryPath: join(root, "dist/managed-worker/main.js"),
      interpreterPath: runtime,
    });
    return undefined;
  } catch (error) {
    return error;
  } finally {
    process.execPath = original;
  }
};

describe("managed Pi worker artifact authority", () => {
  it("binds the interpreter, entry, package identity, and exact closure", async () => {
    const entryPath = fileURLToPath(
      import.meta.resolve("@maiaos/agent/managed-worker"),
    );
    const artifact = inspectManagedPiWorkerArtifact({ entryPath });

    expect(artifact).toMatchObject({
      entryPath: await realpath(entryPath),
      interpreterVersion: "24.24.0",
      packageName: "@maiaos/agent",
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

  it.each([
    ["a directory", "dist"],
    ["a file", "README.md"],
    ["the entry", "dist/managed-worker/main.js"],
  ])(
    "refuses the package with its folder when %s is writable by group, and passes once that is removed",
    async (_kind, path) => {
      const root = await copiedPackage();
      const folder = await realpath(root);
      const entryPath = join(root, "dist/managed-worker/main.js");
      await chmod(join(root, path), path === "dist" ? 0o775 : 0o664);

      const failure = (() => {
        try {
          return inspectManagedPiWorkerArtifact({ entryPath });
        } catch (error) {
          return error;
        }
      })();
      expect(failure).toMatchObject({
        code: "path_invalid",
        message: expect.stringContaining(
          "managed Pi worker package is writable by group or others",
        ) as unknown,
      });
      expect(writablePackageFolder(failure, entryPath)).toBe(folder);
      expect(writablePackageFolder(new Error("other"), entryPath)).toBe(
        undefined,
      );

      await chmod(join(root, path), path === "dist" ? 0o755 : 0o644);
      expect(() => inspectManagedPiWorkerArtifact({ entryPath })).not.toThrow();
    },
  );

  it("names the Node.js runtime and the command that fixes it when group or others can write it", async () => {
    const root = await copiedPackage();
    const runtime = join(root, "node");
    await writeFile(runtime, "", { mode: 0o775 });
    await chmod(runtime, 0o775);
    const real = await realpath(runtime);
    expect(runtimeRefusal(root, runtime)).toMatchObject({
      code: "path_invalid",
      message: expect.stringContaining(
        `The Node.js runtime ${real} is writable by group or others. Remove that access, then start the Node again: chmod go-w '${real}'.`,
      ) as unknown,
    });
  });

  it("names the Node.js runtime when it has a second hard link, not a damaged package", async () => {
    const root = await copiedPackage();
    const runtime = join(root, "node");
    await writeFile(runtime, "", { mode: 0o755 });
    await chmod(runtime, 0o755);
    await link(runtime, join(root, "node-copy"));
    const real = await realpath(runtime);
    expect(runtimeRefusal(root, runtime)).toMatchObject({
      code: "path_invalid",
      message: `The Node.js runtime ${real} has more than one hard link, so it can change under another name. Use a Node.js installation whose node file has one link, such as a copy of it.`,
    });
  });

  it("names the Node.js version the release needs when the Node runs on another", async () => {
    const root = await copiedPackage();
    const original = Object.getOwnPropertyDescriptor(process.versions, "node");
    Object.defineProperty(process.versions, "node", { value: "24.22.1" });
    try {
      expect(runtimeRefusal(root, process.execPath)).toMatchObject({
        code: "transport_failed",
        message:
          "The Node runs on Node.js 24.22.1, and this release needs Node.js 24.24.0. Start it with Node.js 24.24.0.",
      });
    } finally {
      if (original !== undefined) {
        Object.defineProperty(process.versions, "node", original);
      }
    }
  });

  describe("hashing a file through an open descriptor", () => {
    it("matches a whole-file digest for any chunk size", async () => {
      const bytes = Buffer.from("0123456789".repeat(1000));
      await withFile(bytes, (descriptor) => {
        expect(hashDescriptor(descriptor, bytes.length, 7)).toEqual({
          byteCount: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        });
      });
    });

    it("hashes a file of many short reads without growing the stack", async () => {
      const bytes = Buffer.alloc(20_000, 7);
      await withFile(bytes, (descriptor) => {
        expect(hashDescriptor(descriptor, bytes.length, 1)).toEqual({
          byteCount: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        });
      });
    });

    it("fails when the file grew past the opened size", async () => {
      const bytes = Buffer.alloc(100, 1);
      await withFile(bytes, (descriptor, path) => {
        writeFileSync(path, Buffer.alloc(150, 1));
        expect(() => hashDescriptor(descriptor, bytes.length, 10)).toThrow(
          expect.objectContaining({
            message: "The packaged managed Pi worker artifact is invalid.",
          }),
        );
      });
    });

    it("reports a short read when the file shrank below the opened size", async () => {
      const bytes = Buffer.alloc(100, 1);
      await withFile(bytes, (descriptor, path) => {
        truncateSync(path, 40);
        expect(hashDescriptor(descriptor, bytes.length, 10).byteCount).toBe(40);
      });
    });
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

  describe("a package as `pnpm pack` ships it", () => {
    const releaseVersion = "0.1.0-nightly.20261023.1";

    /** What `prepare --version` and `pnpm pack` do to the manifest. */
    const packManifest = async (
      root: string,
      change?: (manifest: Record<string, unknown>) => void,
    ): Promise<void> => {
      const path = join(root, "package.json");
      const manifest = JSON.parse(await readFile(path, "utf8")) as Record<
        string,
        unknown
      >;
      ["dependencies", "devDependencies", "packageManager"].forEach((name) => {
        Reflect.deleteProperty(manifest, name);
      });
      const shipped = {
        dependencies: { effect: "4.0.0" },
        ...manifest,
        version: releaseVersion,
      };
      change?.(shipped);
      await writeFile(path, JSON.stringify(shipped, undefined, 2), "utf8");
    };

    it("matches the identity embedded from the workspace package", async () => {
      const root = await copiedPackage();
      const embedded = {
        ...workspaceIdentity(root),
        packageVersion: releaseVersion,
      };
      await packManifest(root);

      expect(
        inspectManagedPiWorkerArtifact({
          entryPath: join(root, "dist/managed-worker/main.js"),
          expectedRelease: embedded,
        }),
      ).toMatchObject({ packageVersion: releaseVersion });
    });

    it("rejects a package of another version", async () => {
      const root = await copiedPackage();
      const embedded = workspaceIdentity(root);
      await packManifest(root);

      expect(() =>
        inspectManagedPiWorkerArtifact({
          entryPath: join(root, "dist/managed-worker/main.js"),
          expectedRelease: embedded,
        }),
      ).toThrow();
    });

    it.each([
      ["type", { type: "commonjs" }],
      ["imports", { imports: Object.fromEntries([["#x", "./dist/x.js"]]) }],
      ["piConfig name", { piConfig: { name: "other" } }],
      ["piConfig config directory", { piConfig: { configDir: ".other" } }],
      ["piConfig that is not an object", { piConfig: 42 }],
    ])("rejects a package whose manifest changes %s", async (_name, change) => {
      const root = await copiedPackage();
      const embedded = {
        ...workspaceIdentity(root),
        packageVersion: releaseVersion,
      };
      await packManifest(root, (manifest) => {
        Object.assign(manifest, change);
      });

      expect(() =>
        inspectManagedPiWorkerArtifact({
          entryPath: join(root, "dist/managed-worker/main.js"),
          expectedRelease: embedded,
        }),
      ).toThrow();
    });
  });

  it("treats a source build without embedded identity as unqualified", () => {
    expect(readEmbeddedManagedPiWorkerReleaseIdentity()).toBeUndefined();
  });

  it("rejects an embedded release identity from a different closure", () => {
    const entryPath = fileURLToPath(
      import.meta.resolve("@maiaos/agent/managed-worker"),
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
