import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  appendFileSync,
  chmodSync,
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import { runIsolatedGit } from "../lib/process.mjs";

import {
  assertRequiredNodeRuntime,
  assertSafeInspectRoot,
  assertSafeRepositoryRelativePath,
  collectEvidenceManifest,
  collectSourceIdentity,
  compareCodeUnits,
  digestDirtyTree,
  inspectProfileHome,
  observeRegularFile,
  parseEvidenceManifestArguments,
  parseReferenceClass,
  READ_ONLY_GIT_CONFIG_OVERRIDES,
  READ_ONLY_GIT_ENVIRONMENT_ISOLATORS,
  READ_ONLY_GIT_INHERITED_ENVIRONMENT_NAMES,
  readBoundedOpenedRegularFile,
  readBoundedRegularFileBytes,
  readDeclaredPackageVersion,
  readOnlyGitEnvironment,
  readOnlyGitPrefixArguments,
  regularFileOpenFlags,
  runEvidenceManifestCli,
  serializeEvidenceManifest,
  sortJsonValue,
  uniqueSorted,
} from "./evidence-manifest.mjs";
import {
  CLASSIFIED_REASONS,
  decodeEvidenceManifest,
  MAXIMUM_FLAG_BYTES,
  MAXIMUM_OUTPUT_BYTES,
  PACKED_PACKAGES,
  REQUIRED_NODE_VERSION,
  REQUIRED_PACKAGE_VERSION,
  SCHEMA_VERSION,
  STANDALONE_ARTIFACTS,
} from "./schema.mjs";

const collectorPath = fileURLToPath(
  new URL("evidence-manifest.mjs", import.meta.url),
);

const hostileRepositoryPaths = [
  "/etc/passwd",
  "../escape.txt",
  "foo/../../etc/passwd",
  "./../../outside",
  "C:/Windows/notepad.exe",
  "C:foo",
  "c:bar/baz",
  "D:readme",
  "\\\\server\\share\\secret",
  "foo\u0000bar",
  "foo\u0001bar",
  "",
];

const hostilePorcelainInputs = [
  " M /etc/passwd\0",
  " M ../escape.txt\0",
  " M foo/../../etc/passwd\0",
  "?? ./../../outside\0",
  " M C:/Windows/notepad.exe\0",
  "?? C:foo\0",
  " M c:bar/baz\0",
  "?? D:readme\0",
  " M \\\\server\\share\\secret\0",
  " M foo\u0001bar\0",
  " M \0",
];

/** @param {(root: string) => void} run */
const withTemporary = (run) => {
  const root = mkdtempSync(join(tmpdir(), "maia-t0-evidence-"));
  try {
    run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** @param {string} root */
const initializeIsolatedRepository = (root) => {
  runIsolatedGit({ arguments: ["init", "--quiet"], cwd: root });
  runIsolatedGit({
    arguments: ["config", "user.email", "tooling-test@example.invalid"],
    cwd: root,
  });
  runIsolatedGit({
    arguments: ["config", "user.name", "Maia tooling test"],
    cwd: root,
  });
  writeFileSync(join(root, "README.md"), "fixture\n");
  runIsolatedGit({ arguments: ["add", "README.md"], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "-m", "fixture"],
    cwd: root,
  });
};

/** @param {string} root */
const writeWorkspaceManifests = (root) => {
  PACKED_PACKAGES.forEach((entry) => {
    mkdirSync(join(root, entry.directory), { recursive: true });
    writeFileSync(
      join(root, entry.directory, "package.json"),
      `${JSON.stringify({ name: entry.id, version: "0.0.0" })}\n`,
    );
  });
};

/** @param {string} root */
const collectIsolated = (root) => {
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  initializeIsolatedRepository(root);
  writeWorkspaceManifests(root);
  return collectEvidenceManifest({
    home,
    now: new Date("2026-08-15T00:00:00.000Z"),
    root,
  });
};

/** @param {readonly string[]} argumentList */
const runCli = (argumentList) =>
  spawnSync(process.execPath, [collectorPath, ...argumentList], {
    encoding: "utf8",
    timeout: 8000,
  });

void test("rejects excess properties and unknown schema versions", () => {
  const manifest = collectEvidenceManifest();
  assert.throws(() => decodeEvidenceManifest({ ...manifest, extra: true }));
  assert.throws(() =>
    decodeEvidenceManifest({
      ...manifest,
      schemaVersion: "maia.t0/evidence-manifest-v0",
    }),
  );
  assert.throws(() =>
    decodeEvidenceManifest({
      ...manifest,
      outcome: { ...manifest.outcome, extra: true },
    }),
  );
});

void test("dry-run is diagnostic and never claims a win or T0 close", () => {
  const capturedAt = "2026-08-15T00:00:00.000Z";
  const first = collectEvidenceManifest({ now: new Date(capturedAt) });
  const second = collectEvidenceManifest({ now: new Date(capturedAt) });
  assert.equal(first.mode, "dry-run");
  assert.equal(first.schemaVersion, SCHEMA_VERSION);
  assert.equal(first.winClaim, false);
  assert.equal(first.outcome.t0Complete, false);
  assert.equal(first.outcome.overall, "fail_closed");
  assert.equal(first.completeness, "diagnostic");
  assert.equal(first.requiredNode, REQUIRED_NODE_VERSION);
  assert.deepEqual(first.outcome.reasons, [...CLASSIFIED_REASONS]);
  assert.deepEqual(sortJsonValue(first), sortJsonValue(second));
});

void test("defaults the CLI to dry-run and rejects mutating flags", () => {
  const parsed = parseEvidenceManifestArguments([]);
  assert.equal(parsed.mode, "dry-run");
  assert.equal(parsed.referenceClass, "local-unqualified");
  assert.throws(() => parseEvidenceManifestArguments(["--execute"]));
  assert.throws(() => parseEvidenceManifestArguments(["--out", "/tmp/x"]));
  assert.throws(() => parseEvidenceManifestArguments(["--fixture"]));
  assert.throws(() => parseEvidenceManifestArguments(["--unknown"]));
  assert.throws(() => parseReferenceClass("darwin-g2-soak"));
});

void test("rejects hostile argv size and traversal", () => {
  const oversized = `--${"x".repeat(MAXIMUM_FLAG_BYTES)}`;
  assert.throws(() => parseEvidenceManifestArguments([oversized]));
  assert.throws(() =>
    parseEvidenceManifestArguments(["--root", "relative/path"]),
  );
  assert.throws(() =>
    parseEvidenceManifestArguments(["--root", "/tmp/foo/../bar"]),
  );
  assert.throws(() =>
    parseEvidenceManifestArguments(["--root", "/tmp/foo\u0000bar"]),
  );
  assert.throws(() =>
    parseEvidenceManifestArguments(
      Array.from({ length: 9 }, () => "--dry-run"),
    ),
  );
});

void test("rejects file, symlink, and profile inspect roots", () => {
  withTemporary((root) => {
    writeFileSync(join(root, "file"), "nope\n");
    assert.throws(() => {
      assertSafeInspectRoot(join(root, "file"));
    });
    symlinkSync(root, join(root, "link"));
    assert.throws(() => {
      assertSafeInspectRoot(join(root, "link"));
    });
    const profile = join(root, "home", ".maia");
    mkdirSync(profile, { recursive: true });
    assert.throws(() => {
      assertSafeInspectRoot(profile, join(root, "home"));
    });
  });
});

void test("fail-closes with classified reasons and no fabricated zeros", () => {
  withTemporary((root) => {
    const manifest = collectIsolated(root);
    assert.deepEqual(manifest.outcome.reasons, [...CLASSIFIED_REASONS]);
    assert.equal(
      manifest.artifacts.every(
        (entry) =>
          entry.status === "unavailable" && entry.reason === "artifact_missing",
      ),
      true,
    );
    assert.equal("ids" in manifest.commandIds, false);
    assert.equal("ids" in manifest.entityIds, false);
    assert.equal(manifest.nodeAvailability.reason, "maia_node_unavailable");
    assert.equal(manifest.fixture.reason, "fixture_required");
    assert.equal(
      manifest.networkIsolation.reason,
      "network_isolation_unproven",
    );
    assert.equal(manifest.cleanup.status, "unused");
    assert.equal(manifest.rawOutputs.status, "unavailable");
  });
});

void test("records declared 0.0.0 package versions beside missing tarballs", () => {
  withTemporary((root) => {
    const packed = collectIsolated(root).artifacts.filter(
      (entry) => entry.kind === "npm-tarball",
    );
    assert.equal(
      packed.every(
        (entry) =>
          entry.status === "unavailable" &&
          entry.requiredVersion === REQUIRED_PACKAGE_VERSION &&
          entry.declaredVersion === "0.0.0",
      ),
      true,
    );
  });
});

void test("observes an existing regular tarball digest without packing", () => {
  withTemporary((root) => {
    const protocol = PACKED_PACKAGES.find(
      (entry) => entry.id === "@maiaos/protocol",
    );
    assert.notEqual(protocol, undefined);
    mkdirSync(join(root, protocol?.directory ?? ""), { recursive: true });
    initializeIsolatedRepository(root);
    writeWorkspaceManifests(root);
    writeFileSync(
      join(root, protocol?.directory ?? "", protocol?.tarball ?? ""),
      "not-a-release-but-present\n",
    );
    const observed = collectEvidenceManifest({
      home: join(root, "home"),
      root,
    }).artifacts.find((entry) => entry.id === "@maiaos/protocol");
    assert.equal(observed?.status, "observed");
    assert.ok(observed && "sha256" in observed && observed.bytes > 0);
    assert.ok(
      collectEvidenceManifest({
        home: join(root, "home"),
        root,
      }).outcome.reasons.includes("artifact_missing"),
    );
  });
});

void test("does not follow artifact symlinks", () => {
  withTemporary((root) => {
    initializeIsolatedRepository(root);
    writeWorkspaceManifests(root);
    const outside = mkdtempSync(join(tmpdir(), "maia-t0-outside-"));
    const secret = join(outside, "secret.tgz");
    const protocol = PACKED_PACKAGES.find(
      (entry) => entry.id === "@maiaos/protocol",
    );
    writeFileSync(secret, "v1\n");
    symlinkSync(
      secret,
      join(root, protocol?.directory ?? "", protocol?.tarball ?? ""),
    );
    try {
      assert.equal(
        observeRegularFile(
          join(root, protocol?.directory ?? "", protocol?.tarball ?? ""),
        ).status,
        "unavailable",
      );
    } finally {
      rmSync(outside, { force: true, recursive: true });
    }
  });
});

void test("does not follow dirty-tree symlinks", () => {
  withTemporary((root) => {
    initializeIsolatedRepository(root);
    const outside = mkdtempSync(join(tmpdir(), "maia-t0-outside-"));
    const secret = join(outside, "secret.txt");
    writeFileSync(join(root, "tracked.txt"), "keep\n");
    runIsolatedGit({ arguments: ["add", "tracked.txt"], cwd: root });
    runIsolatedGit({
      arguments: ["commit", "--quiet", "-m", "tracked"],
      cwd: root,
    });
    rmSync(join(root, "tracked.txt"));
    writeFileSync(secret, "v1\n");
    symlinkSync(secret, join(root, "link.txt"));
    const first = collectSourceIdentity(root);
    writeFileSync(secret, "v2-changed\n");
    const second = collectSourceIdentity(root);
    rmSync(outside, { force: true, recursive: true });
    assert.equal(first.kind, "working-tree");
    assert.equal(second.digest, first.digest);
  });
});

void test("hashes an isolated dirty repository without mutating refs", () => {
  withTemporary((root) => {
    initializeIsolatedRepository(root);
    const headBefore = runIsolatedGit({
      arguments: ["rev-parse", "HEAD"],
      cwd: root,
    }).trim();
    const referencesBefore = runIsolatedGit({
      arguments: ["show-ref", "--head"],
      cwd: root,
    });
    writeFileSync(join(root, "dirty.txt"), "changed\n");
    const identity = collectSourceIdentity(root);
    assert.equal(identity.kind, "working-tree");
    assert.equal(identity.revision, headBefore);
    assert.equal(
      runIsolatedGit({ arguments: ["rev-parse", "HEAD"], cwd: root }).trim(),
      headBefore,
    );
    assert.equal(
      runIsolatedGit({ arguments: ["show-ref", "--head"], cwd: root }),
      referencesBefore,
    );
  });
});

void test("CLI dry-run prints bounded JSON and does not spawn Maia", () => {
  const started = Date.now();
  const result = runCli(["--dry-run"]);
  const encoded = result.stdout;
  const parsed = /** @type {unknown} */ (JSON.parse(encoded));
  const record = /** @type {Record<string, unknown>} */ (
    parsed && typeof parsed === "object" ? parsed : {}
  );
  const outcome = /** @type {Record<string, unknown>} */ (
    record.outcome && typeof record.outcome === "object" ? record.outcome : {}
  );
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.equal(record.mode, "dry-run");
  assert.equal(record.winClaim, false);
  assert.deepEqual(outcome.reasons, [...CLASSIFIED_REASONS]);
  assert.ok(Buffer.byteLength(encoded, "utf8") <= MAXIMUM_OUTPUT_BYTES);
  assert.ok(Date.now() - started < 5000);
});

void test("CLI execute path is rejected without writing state", () => {
  withTemporary((root) => {
    const home = join(root, "home");
    mkdirSync(home);
    const environment = { ...process.env };
    environment.HOME = home;
    const result = spawnSync(process.execPath, [collectorPath, "--execute"], {
      cwd: root,
      encoding: "utf8",
      env: environment,
      timeout: 8000,
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /read-only/iu);
    assert.equal(result.stdout, "");
    assert.equal(inspectProfileHome(home).reason, "maia_node_unavailable");
  });
});

void test("serialize refuses oversized manifests and keeps key order", () => {
  const manifest = collectEvidenceManifest({
    now: new Date("2026-08-15T00:00:00.000Z"),
  });
  const parsed = /** @type {unknown} */ (
    JSON.parse(serializeEvidenceManifest(manifest))
  );
  const keys = Object.keys(parsed && typeof parsed === "object" ? parsed : {});
  assert.deepEqual(keys, keys.toSorted(compareCodeUnits));
  assert.deepEqual(
    uniqueSorted([
      "network_isolation_unproven",
      "artifact_missing",
      "artifact_missing",
    ]),
    ["artifact_missing", "network_isolation_unproven"],
  );
  assert.throws(() => {
    serializeEvidenceManifest({
      ...manifest,
      claim: "x".repeat(MAXIMUM_OUTPUT_BYTES),
    });
  });
});

void test("in-process CLI does not accept a repository-relative root", () => {
  assert.throws(() => runEvidenceManifestCli(["--root", "scripts/t0"]));
  assert.equal(
    readDeclaredPackageVersion("/tmp/missing-package.json"),
    "unavailable",
  );
  assert.equal(STANDALONE_ARTIFACTS[1]?.id, "maia-node-standalone");
});

void test("CLI fail-closes on a non-required Node runtime before collection", () => {
  assert.throws(() => {
    assertRequiredNodeRuntime("v22.19.0");
  });
  assert.throws(() => {
    assertRequiredNodeRuntime("v24.19.1");
  });
  assert.doesNotThrow(() => {
    assertRequiredNodeRuntime(REQUIRED_NODE_VERSION);
  });
  assert.throws(
    () =>
      runEvidenceManifestCli(["--root", "/tmp/maia-t0-missing-root"], {
        nodeRuntime: "v22.19.0",
      }),
    /requires Node v24\.22\.1/u,
  );
});

void test("rejects absolute, traversal, and control repository paths", () => {
  withTemporary((root) => {
    initializeIsolatedRepository(root);
    writeFileSync(join(root, "dirty.txt"), "changed\n");
    assert.equal(
      assertSafeRepositoryRelativePath(root, "dirty.txt"),
      join(root, "dirty.txt"),
    );
    hostileRepositoryPaths.forEach((gitPath) => {
      assert.throws(() => {
        assertSafeRepositoryRelativePath(root, gitPath);
      });
    });
  });
});

void test("rejects synthetic malicious porcelain before lstat or hash", () => {
  withTemporary((root) => {
    initializeIsolatedRepository(root);
    writeFileSync(join(root, "dirty.txt"), "changed\n");
    const legitimate = digestDirtyTree(root, "?? dirty.txt\0");
    assert.match(legitimate, /^[0-9a-f]{64}$/u);
    assert.equal(digestDirtyTree(root, "?? dirty.txt\0"), legitimate);
    hostilePorcelainInputs.forEach((porcelain) => {
      assert.throws(() => {
        digestDirtyTree(root, porcelain);
      });
    });
  });
});

void test("hashes rename destinations and skips origin records", () => {
  withTemporary((root) => {
    initializeIsolatedRepository(root);
    writeFileSync(join(root, "dest.txt"), "dest\n");
    const hashed = digestDirtyTree(root, "R  dest.txt\0origin.txt\0");
    assert.equal(digestDirtyTree(root, "R  dest.txt\0/etc/passwd\0"), hashed);
    assert.match(
      digestDirtyTree(root, "C  dest.txt\0origin.txt\0"),
      /^[0-9a-f]{64}$/u,
    );
    assert.throws(() => {
      digestDirtyTree(root, "R  /etc/passwd\0origin.txt\0");
    });
    assert.throws(() => {
      digestDirtyTree(root, "R  dest.txt\0");
    });
  });
});

void test("rejects drive-relative Windows paths on every platform", () => {
  withTemporary((root) => {
    initializeIsolatedRepository(root);
    ["C:foo", "c:bar/baz", "D:readme"].forEach((gitPath) => {
      assert.throws(() => {
        assertSafeRepositoryRelativePath(root, gitPath);
      });
    });
    assert.equal(
      assertSafeRepositoryRelativePath(root, "C-foo"),
      join(root, "C-foo"),
    );
  });
});

/** @param {(root: string, outside: string) => void} run */
const withOutsideTree = (run) => {
  withTemporary((root) => {
    const outside = mkdtempSync(join(tmpdir(), "maia-t0-outside-"));
    try {
      run(root, outside);
    } finally {
      rmSync(outside, { force: true, recursive: true });
    }
  });
};

const outsideSecretPayload = "outside-secret-must-not-be-opened\n";

/** @param {string} root @param {string} outside */
const plantIntermediateSymlink = (root, outside) => {
  initializeIsolatedRepository(root);
  mkdirSync(join(root, "dir"));
  writeFileSync(join(root, "dir", "nested.txt"), "nested\n");
  writeFileSync(join(root, "gone.txt"), "gone\n");
  writeFileSync(join(outside, "secret.txt"), outsideSecretPayload);
  symlinkSync(outside, join(root, "via"));
  symlinkSync(join(outside, "secret.txt"), join(root, "leaf.txt"));
};

void test("rejects intermediate directory symlinks before opening outside content", () => {
  withOutsideTree((root, outside) => {
    plantIntermediateSymlink(root, outside);
    const leakedDigest = createHash("sha256")
      .update(
        `??\tvia/secret.txt\t${createHash("sha256").update(outsideSecretPayload).digest("hex")}`,
      )
      .digest("hex");
    assert.throws(() => {
      digestDirtyTree(root, "?? via/secret.txt\0");
    }, /hostile/u);
    const nested = digestDirtyTree(root, "?? dir/nested.txt\0");
    const leaf = digestDirtyTree(root, "?? leaf.txt\0");
    rmSync(join(root, "gone.txt"));
    const missing = digestDirtyTree(root, " D gone.txt\0");
    assert.match(nested, /^[0-9a-f]{64}$/u);
    assert.match(leaf, /^[0-9a-f]{64}$/u);
    assert.match(missing, /^[0-9a-f]{64}$/u);
    assert.notEqual(nested, leakedDigest);
    assert.notEqual(leaf, leakedDigest);
  });
});

void test("rejects a crafted index path that crosses an intermediate symlink", () => {
  withOutsideTree((root, outside) => {
    plantIntermediateSymlink(root, outside);
    const blob = runIsolatedGit({
      arguments: ["hash-object", join(outside, "secret.txt")],
      cwd: root,
    }).trim();
    runIsolatedGit({
      arguments: [
        "update-index",
        "--add",
        "--cacheinfo",
        `100644,${blob},via/secret.txt`,
      ],
      cwd: root,
    });
    assert.throws(() => {
      collectSourceIdentity(root);
    }, /hostile/u);
  });
});

void test("does not execute a repository-configured filesystem monitor", () => {
  withTemporary((root) => {
    initializeIsolatedRepository(root);
    writeFileSync(join(root, "dirty.txt"), "changed\n");
    const sentinel = join(root, "fsmonitor-ran");
    const monitor = join(root, "fsmonitor.sh");
    writeFileSync(
      monitor,
      `#!/bin/sh\nprintf invoked > ${JSON.stringify(sentinel)}\n`,
    );
    chmodSync(monitor, 0o700);
    runIsolatedGit({
      arguments: ["config", "core.fsmonitor", monitor],
      cwd: root,
    });
    const identity = collectSourceIdentity(root);
    assert.equal(identity.kind, "working-tree");
    assert.throws(
      () => {
        accessSync(sentinel);
      },
      { code: "ENOENT" },
    );
  });
});

const expectedGitInheritedNames = [
  "HOME",
  "LANG",
  "LC_ALL",
  "LOCALAPPDATA",
  "PATH",
  "SystemRoot",
  "TEMP",
  "TMP",
  "TMPDIR",
  "USERPROFILE",
];

const expectedGitIsolators = Object.fromEntries([
  ["GIT_CONFIG_GLOBAL", devNull],
  ["GIT_CONFIG_NOSYSTEM", "1"],
  ["GIT_OPTIONAL_LOCKS", "0"],
  ["GIT_PAGER", "cat"],
  ["GIT_TERMINAL_PROMPT", "0"],
]);

const expectedGitOverrides = [
  "core.fsmonitor=false",
  `core.hooksPath=${devNull}`,
  "core.untrackedCache=false",
  "core.useBuiltinFSMonitor=false",
  "credential.helper=",
];

const hostileGitEnvironment = Object.fromEntries([
  ["EXTRA", "drop-me"],
  ["GIT_CONFIG_GLOBAL", "/hostile/config"],
  ["GIT_DIR", "/hostile/git"],
  ["HOME", "/tmp/home"],
  ["PATH", "/usr/bin"],
]);

void test("uses an exact read-only git environment and -c policy", () => {
  const environment = readOnlyGitEnvironment(hostileGitEnvironment);
  assert.deepEqual(
    [...READ_ONLY_GIT_INHERITED_ENVIRONMENT_NAMES],
    expectedGitInheritedNames,
  );
  assert.deepEqual(READ_ONLY_GIT_ENVIRONMENT_ISOLATORS, expectedGitIsolators);
  assert.deepEqual([...READ_ONLY_GIT_CONFIG_OVERRIDES], expectedGitOverrides);
  assert.deepEqual(
    readOnlyGitPrefixArguments,
    expectedGitOverrides.flatMap((override) => ["-c", override]),
  );
  assert.equal(environment.GIT_CONFIG_GLOBAL, devNull);
  assert.equal(environment.GIT_CONFIG_NOSYSTEM, "1");
  assert.equal(environment.GIT_DIR, undefined);
  assert.equal(environment.EXTRA, undefined);
  assert.equal(environment.HOME, "/tmp/home");
  assert.equal(environment.PATH, "/usr/bin");
});

void test("inspects a .maia worktree that is not the process profile", () => {
  withTemporary((parent) => {
    const home = join(parent, "home");
    mkdirSync(home);
    const worktree = join(parent, "checkout", ".maia");
    mkdirSync(worktree, { recursive: true });
    initializeIsolatedRepository(worktree);
    writeWorkspaceManifests(worktree);
    const manifest = collectEvidenceManifest({
      home,
      now: new Date("2026-08-15T00:00:00.000Z"),
      root: worktree,
    });
    assert.ok(manifest.source.digest.length > 0);
    assert.equal(manifest.winClaim, false);
    assert.equal(manifest.outcome.t0Complete, false);
  });
});

const helperByteLimit = 16;
const helperOversizePayload = "0123456789abcdef!";

/** @param {string} root @param {string} name @param {string} contents */
const writeHelperFile = (root, name, contents) => {
  const path = join(root, name);
  writeFileSync(path, contents);
  return { meta: lstatSync(path), path };
};

/** @param {{ size?: number; status: string }} read @param {number} [minimumSize] */
const assertOversizedHelperRead = (read, minimumSize) => {
  assert.equal(read.status, "oversized");
  assert.equal("bytes" in read, false);
  if (minimumSize !== undefined) {
    assert.ok(typeof read.size === "number" && read.size >= minimumSize);
  }
};

void test("bounded helper reports oversize without hashing the body", () => {
  withTemporary((root) => {
    const file = writeHelperFile(root, "oversize.bin", helperOversizePayload);
    const read = readBoundedRegularFileBytes(
      file.path,
      file.meta,
      helperByteLimit,
    );
    assertOversizedHelperRead(read, file.meta.size);
    if (read.status === "oversized") {
      assert.equal(read.size, file.meta.size);
    }
  });
});

void test("bounded helper rejects same-inode growth past the byte bound", () => {
  withTemporary((root) => {
    const file = writeHelperFile(root, "grown.bin", "small\n");
    appendFileSync(file.path, helperOversizePayload);
    assert.equal(lstatSync(file.path).ino, file.meta.ino);
    const read = readBoundedRegularFileBytes(
      file.path,
      file.meta,
      helperByteLimit,
    );
    assertOversizedHelperRead(read, helperByteLimit + 1);
  });
});

void test("bounded helper rejects same-inode growth that stays under the bound", () => {
  withTemporary((root) => {
    const file = writeHelperFile(root, "changed.bin", "ab");
    appendFileSync(file.path, "cd");
    assert.equal(lstatSync(file.path).ino, file.meta.ino);
    assert.throws(() => {
      readBoundedRegularFileBytes(file.path, file.meta, helperByteLimit);
    }, /could not be read/u);
  });
});

void test("opened helper rejects same-inode oversize after open", () => {
  withTemporary((root) => {
    const file = writeHelperFile(root, "opened.bin", "small\n");
    const descriptor = openSync(file.path, regularFileOpenFlags);
    try {
      appendFileSync(file.path, helperOversizePayload);
      assert.equal(lstatSync(file.path).ino, file.meta.ino);
      const read = readBoundedOpenedRegularFile(
        descriptor,
        file.meta,
        helperByteLimit,
      );
      assertOversizedHelperRead(read, helperByteLimit + 1);
    } finally {
      closeSync(descriptor);
    }
  });
});

void test("opened helper rejects same-inode change after open", () => {
  withTemporary((root) => {
    const file = writeHelperFile(root, "opened-change.bin", "ab");
    const descriptor = openSync(file.path, regularFileOpenFlags);
    try {
      appendFileSync(file.path, "cd");
      assert.throws(() => {
        readBoundedOpenedRegularFile(descriptor, file.meta, helperByteLimit);
      }, /could not be read/u);
    } finally {
      closeSync(descriptor);
    }
  });
});

void test("bounded helper hashes a stable file and keeps compact observation", () => {
  withTemporary((root) => {
    const file = writeHelperFile(root, "stable.bin", "ok\n");
    const read = readBoundedRegularFileBytes(
      file.path,
      file.meta,
      helperByteLimit,
    );
    assert.equal(read.status, "bytes");
    if (read.status !== "bytes") return;
    assert.equal(read.bytes.toString("utf8"), "ok\n");
    assert.equal(
      createHash("sha256").update(read.bytes).digest("hex"),
      createHash("sha256").update("ok\n").digest("hex"),
    );
    const observed = observeRegularFile(file.path);
    assert.equal(observed.status, "observed");
    assert.ok("bytes" in observed && observed.bytes === 3);
  });
});
