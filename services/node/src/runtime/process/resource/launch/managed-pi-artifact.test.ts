import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, openSync, truncateSync, writeFileSync } from "node:fs";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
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

describe("managed Pi worker artifact authority", () => {
  it("binds the interpreter, entry, package identity, and exact closure", async () => {
    const entryPath = fileURLToPath(
      import.meta.resolve("@maiaos/agent/managed-worker"),
    );
    const artifact = inspectManagedPiWorkerArtifact({ entryPath });

    expect(artifact).toMatchObject({
      entryPath: await realpath(entryPath),
      interpreterVersion: "24.22.1",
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
    "names the package folder and the command that removes group write when %s is writable by group, and that command clears it",
    async (_kind, path) => {
      const root = await copiedPackage();
      const folder = await realpath(root);
      const entryPath = join(root, "dist/managed-worker/main.js");
      await chmod(join(root, path), path === "dist" ? 0o775 : 0o664);

      expect(() => inspectManagedPiWorkerArtifact({ entryPath })).toThrow(
        expect.objectContaining({
          code: "path_invalid",
          message: expect.stringContaining(
            `worker package is writable by group or others, as an install under a login umask of 002 leaves it. Remove that access from the whole install, then start the Node again: chmod -R go-w '${folder}'.`,
          ) as unknown,
        }),
      );

      await chmod(join(root, path), path === "dist" ? 0o755 : 0o644);
      expect(() => inspectManagedPiWorkerArtifact({ entryPath })).not.toThrow();
    },
  );

  it("names the install's node_modules folder, so the one command also clears the bundled Skills CLI beside the package", async () => {
    const base = await realpath(
      await mkdtemp(join(tmpdir(), "maia-managed-install-")),
    );
    roots.add(base);
    const modules = join(base, "install/node_modules");
    const agent = join(modules, ".pnpm/agent@1/node_modules/@maiaos/agent");
    const skills = join(modules, ".pnpm/skills@1.7.0/node_modules/skills");
    await cp(packageRoot(), agent, { recursive: true });
    await mkdir(skills, { recursive: true });
    await chmod(join(agent, "dist"), 0o775);
    await chmod(skills, 0o775);
    const entryPath = join(agent, "dist/managed-worker/main.js");

    const failure = (() => {
      try {
        inspectManagedPiWorkerArtifact({ entryPath });
        return "";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    })();
    const command = /chmod -R go-w '([^']+)'/u.exec(failure);

    expect(command?.[1]).toBe(modules);
    execFileSync("chmod", ["-R", "go-w", command?.[1] ?? ""]);
    expect(() => inspectManagedPiWorkerArtifact({ entryPath })).not.toThrow();
    const { mode } = await stat(skills);
    expect(mode & 0o022).toBe(0);
  });

  it("names the Node.js runtime when group or others can write it", async () => {
    const root = await copiedPackage();
    const runtime = join(root, "node");
    await writeFile(runtime, "", { mode: 0o775 });
    await chmod(runtime, 0o775);
    const original = process.execPath;
    process.execPath = runtime;
    try {
      expect(() =>
        inspectManagedPiWorkerArtifact({
          entryPath: join(root, "dist/managed-worker/main.js"),
          interpreterPath: runtime,
        }),
      ).toThrow(
        expect.objectContaining({
          code: "path_invalid",
          message: expect.stringContaining(
            "only you or root can write",
          ) as unknown,
        }),
      );
    } finally {
      process.execPath = original;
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
