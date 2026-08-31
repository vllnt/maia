import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  piRpcArtifactLimits,
  type ResolvedPiRpcArtifact,
  resolvePiRpcArtifact,
  verifyResolvedPiRpcArtifact,
} from "./artifact.js";
import { requirePiRpcManifest } from "./authorization/policy.js";
import type { PiRpcArtifactManifest } from "./authorization/types.js";
import { comparePiRpcManifestRelativePaths } from "./manifest-order.js";

const roots = new Set<string>();

type Fixture = {
  readonly entryPath: string;
  readonly executablePath: string;
  readonly packageRoot: string;
  readonly root: string;
};

const manifest = (bin = "dist/cli.js"): string =>
  JSON.stringify({
    bin: { pi: bin },
    name: "@earendil-works/pi-coding-agent",
    version: "0.84.2",
  });

const makeFixture = (): Fixture => {
  const root = mkdtempSync(join(tmpdir(), "maia-pi-artifact-"));
  roots.add(root);
  const packageRoot = join(root, "package");
  const entryPath = join(packageRoot, "dist", "cli.js");
  const executablePath = join(root, "bin", "pi");
  mkdirSync(join(packageRoot, "dist"), { recursive: true });
  mkdirSync(join(root, "bin"));
  writeFileSync(join(packageRoot, "package.json"), manifest());
  writeFileSync(join(packageRoot, "a.txt"), "alpha\n");
  mkdirSync(join(packageRoot, "node_modules", ".bin"), { recursive: true });
  writeFileSync(join(packageRoot, "node_modules", "runtime.js"), "runtime\n");
  symlinkSync(
    "../../dist/cli.js",
    join(packageRoot, "node_modules", ".bin", "pi"),
  );
  writeFileSync(join(packageRoot, "z.txt"), "omega\n");
  writeFileSync(entryPath, "#!/usr/bin/env node\n");
  chmodSync(entryPath, 0o755);
  symlinkSync("../package/dist/cli.js", executablePath);
  return { entryPath, executablePath, packageRoot, root };
};

const resolveFixture = (fixture: Fixture) =>
  resolvePiRpcArtifact({
    interpreterPath: process.execPath,
    piExecutablePath: fixture.executablePath,
  });

const sha256 = (value: string): string =>
  createHash("sha256").update(value, "utf8").digest("hex");

const persistedManifest = (
  artifact: ResolvedPiRpcArtifact,
): PiRpcArtifactManifest => {
  const packageManifestSha256 = artifact.entries.find(
    (entry) => entry.relativePath === "package.json",
  )?.sha256;
  if (packageManifestSha256 === undefined)
    throw new TypeError("The test artifact has no package manifest.");
  return {
    closureSha256: artifact.closureSha256,
    entries: artifact.entries,
    excludedBinEntryCount: artifact.excludedBinEntryCount,
    fileCount: artifact.fileCount,
    manifestBytes: artifact.manifestBytes,
    packageManifestSha256,
    packageName: artifact.packageName,
    packageRootIdentity: {
      device: Number(
        artifact.packageRootPhysicalIdentity.realpath.identity.device,
      ),
      inode: Number(
        artifact.packageRootPhysicalIdentity.realpath.identity.inode,
      ),
    },
    packageRootPath: artifact.packageRootPath,
    packageVersion: artifact.packageVersion,
    totalBytes: artifact.totalBytes,
  };
};

afterEach(() => {
  roots.forEach((root) => {
    rmSync(root, { force: true, recursive: true });
  });
  roots.clear();
});

describe("Pi RPC artifact resolver", () => {
  it("resolves exact physical identity and canonical closure deterministically", () => {
    const fixture = makeFixture();
    const first = resolveFixture(fixture);
    const second = resolveFixture(fixture);
    expect(first).toEqual(second);
    expect(first).toMatchObject({
      entryPath: realpathSync.native(fixture.entryPath),
      excludedBinEntryCount: 1,
      fileCount: 5,
      interpreterPath: process.execPath,
      interpreterVersion: "24.19.0",
      packageName: "@earendil-works/pi-coding-agent",
      packageRootPath: realpathSync.native(fixture.packageRoot),
      packageVersion: "0.84.2",
      totalBytes: expect.any(Number),
    });
    expect(first.entryPhysicalIdentity.nofollow.identity.type).toBe("symlink");
    expect(first.entryPhysicalIdentity.realpath.identity.type).toBe("file");
    expect(first.entries.map((entry) => entry.relativePath)).toEqual([
      "a.txt",
      "dist/cli.js",
      "node_modules/runtime.js",
      "package.json",
      "z.txt",
    ]);
    expect(first.entries.map((entry) => entry.ordinal)).toEqual([
      0, 1, 2, 3, 4,
    ]);
    expect(first.entries[1]?.executable).toBe(true);
    const canonical = JSON.stringify(
      first.entries.map(
        ({ byteCount, executable, relativePath, sha256: entrySha256 }) => ({
          byteCount,
          executable,
          relativePath,
          sha256: entrySha256,
        }),
      ),
    );
    expect(first.manifestBytes).toBe(Buffer.byteLength(canonical));
    expect(first.closureSha256).toBe(sha256(canonical));
    expect(first.packageClosureSha256).toBe(sha256(canonical));
    expect(() => {
      verifyResolvedPiRpcArtifact(first);
    }).not.toThrow();
  });

  it("shares raw canonical ordering for punctuation, case, and non-ASCII paths", () => {
    const fixture = makeFixture();
    const hostilePaths = [
      "!punctuation.txt",
      "0-number.txt",
      "A-upper.txt",
      "[bracket].txt",
      "_underscore.txt",
      "a-lower.txt",
      "é-latin.txt",
      "Ω-greek.txt",
    ];
    hostilePaths.forEach((relativePath) => {
      writeFileSync(join(fixture.packageRoot, relativePath), relativePath);
    });

    const artifact = resolveFixture(fixture);
    const paths = artifact.entries.map((entry) => entry.relativePath);
    const expected = [...paths].sort(comparePiRpcManifestRelativePaths);

    expect(paths).toEqual(expected);
    expect(paths.filter((path) => hostilePaths.includes(path))).toEqual(
      [...hostilePaths].sort(comparePiRpcManifestRelativePaths),
    );
    expect(() =>
      requirePiRpcManifest(persistedManifest(artifact)),
    ).not.toThrow();
  });

  it("rejects the wrong package or bin.pi binding", () => {
    const fixture = makeFixture();
    writeFileSync(
      join(fixture.packageRoot, "package.json"),
      manifest("other.js"),
    );
    expect(() => resolveFixture(fixture)).toThrow(/selected Pi RPC artifact/u);
    writeFileSync(
      join(fixture.packageRoot, "package.json"),
      JSON.stringify({
        bin: { pi: "dist/cli.js" },
        name: "attacker-package",
        version: "0.84.2",
      }),
    );
    expect(() => resolveFixture(fixture)).toThrow(/selected Pi RPC artifact/u);
  });

  it("rejects a non-current interpreter and non-absolute executable", () => {
    const fixture = makeFixture();
    expect(() =>
      resolvePiRpcArtifact({
        interpreterPath: fixture.entryPath,
        piExecutablePath: fixture.executablePath,
      }),
    ).toThrow(/selected Pi RPC artifact/u);
    expect(() =>
      resolvePiRpcArtifact({
        interpreterPath: process.execPath,
        piExecutablePath: "pi",
      }),
    ).toThrow(/selected Pi RPC artifact/u);
  });

  it("rejects symlink and hardlink entries in the package closure", () => {
    const symlinkFixture = makeFixture();
    symlinkSync("a.txt", join(symlinkFixture.packageRoot, "linked.txt"));
    expect(() => resolveFixture(symlinkFixture)).toThrow(
      /selected Pi RPC artifact/u,
    );

    const hardlinkFixture = makeFixture();
    linkSync(
      join(hardlinkFixture.packageRoot, "a.txt"),
      join(hardlinkFixture.packageRoot, "hard.txt"),
    );
    expect(() => resolveFixture(hardlinkFixture)).toThrow(
      /selected Pi RPC artifact/u,
    );
  });

  it("enforces the per-file limit before reading content", () => {
    const fixture = makeFixture();
    const oversized = join(fixture.packageRoot, "oversized.bin");
    writeFileSync(oversized, "");
    truncateSync(oversized, piRpcArtifactLimits.maximumFileBytes + 1);
    expect(() => resolveFixture(fixture)).toThrow(/selected Pi RPC artifact/u);
  });

  it("detects content drift and exact entry replacement", () => {
    const contentFixture = makeFixture();
    const contentArtifact = resolveFixture(contentFixture);
    writeFileSync(join(contentFixture.packageRoot, "a.txt"), "bravo\n");
    expect(() => {
      verifyResolvedPiRpcArtifact(contentArtifact);
    }).toThrow(/selected Pi RPC artifact/u);

    const replacementFixture = makeFixture();
    const replacementArtifact = resolveFixture(replacementFixture);
    const oldEntry = `${replacementFixture.entryPath}.old`;
    renameSync(replacementFixture.entryPath, oldEntry);
    writeFileSync(replacementFixture.entryPath, "#!/usr/bin/env node\n");
    chmodSync(replacementFixture.entryPath, 0o755);
    expect(() => {
      verifyResolvedPiRpcArtifact(replacementArtifact);
    }).toThrow(/selected Pi RPC artifact/u);
  });

  it("publishes the accepted hard bounds", () => {
    expect(piRpcArtifactLimits).toMatchObject({
      maximumFileBytes: 16 * 1024 * 1024,
      maximumFiles: 16_384,
      maximumManifestBytes: 8 * 1024 * 1024,
      maximumTotalBytes: 256 * 1024 * 1024,
    });
  });
});

const installedPiExecutable = "/opt/homebrew/bin/pi";

it.runIf(
  existsSync(installedPiExecutable) && process.versions.node === "24.19.0",
)(
  "resolves the installed Pi closure using only the bounded .bin exclusion",
  () => {
    const artifact = resolvePiRpcArtifact({
      interpreterPath: process.execPath,
      piExecutablePath: installedPiExecutable,
    });
    expect(artifact).toMatchObject({
      excludedBinEntryCount: 8,
      packageName: "@earendil-works/pi-coding-agent",
      packageVersion: "0.84.2",
    });
    expect(artifact.excludedBinEntryCount).toBeLessThanOrEqual(
      piRpcArtifactLimits.maximumExcludedBinEntries,
    );
    expect(
      artifact.entries.some((entry) => entry.relativePath === "dist/cli.js"),
    ).toBe(true);
    expect(
      artifact.entries.some((entry) =>
        entry.relativePath.includes("node_modules/.bin"),
      ),
    ).toBe(false);
  },
  20_000,
);
