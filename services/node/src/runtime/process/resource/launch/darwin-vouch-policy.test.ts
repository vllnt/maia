import { createHash } from "node:crypto";
import { type BigIntStats, createReadStream, lstatSync } from "node:fs";
import {
  chmod,
  mkdtemp,
  open,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { failureDetailOf } from "../../../errors/index.js";
import type { RegisteredProcessResourceLaunchRequest } from "../contract/index.js";

import {
  canSkipReread,
  type DarwinVouchedAdapter,
  type DarwinVouchedTargetExpectation,
  identityKey,
  inspectDarwinVouchedTarget,
  managedPiVouchTarget,
  openDarwinVouchedTarget,
  retainDarwinVouchedAuthorizationTarget,
  verifyRetainedDarwinVouchedTargetPath,
} from "./darwin-vouch-policy.js";
import { ownershipProblem, readPosixUser } from "./private-group.js";

const describeDarwin = process.platform === "darwin" ? describe : describe.skip;
const g2ReleaseOnly =
  process.env.MAIA_DARWIN_G2_RELEASE_MANIFEST === undefined ? it.skip : it;
const roots: string[] = [];
const formerlyRejectedBytes = 64 * 1024 * 1024 + 1;
const maximumAdmittedBytes = 256 * 1024 * 1024;

const sparseExecutable = async (
  basename: string,
  bytes: number,
): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "maia-vouched-target-"));
  roots.push(root);
  const path = join(root, basename);
  const handle = await open(path, "w", 0o700);
  try {
    await handle.truncate(bytes);
  } finally {
    await handle.close();
  }
  await chmod(path, 0o700);
  return path;
};

/** A regular file root owns, standing in for `/usr/bin/bwrap`; a host without one skips that case. */
const rootOwnedFile = ["/usr/bin/true", "/bin/true"].find((path) => {
  try {
    const metadata = lstatSync(path);
    return metadata.isFile() && metadata.uid === 0;
  } catch {
    return false;
  }
});

const digest = (path: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path, { highWaterMark: 64 * 1024 });
    stream.on("data", (chunk) => {
      hash.update(chunk);
    });
    stream.once("error", reject);
    stream.once("end", () => {
      resolve(hash.digest("hex"));
    });
  });

const expectation = (
  executablePath: string,
  sha256: string,
): DarwinVouchedTargetExpectation => ({
  adapter: "codex",
  adapterVersion: "large-target-regression-v1",
  executablePath,
  ownerKinds: ["codex-probe"],
  sandboxPolicyRevision: "test-sandbox-v1",
  sha256,
  vouchPolicyRevision: "test-vouch-v1",
});

const claudeExpectation = (
  executablePath: string,
  sha256: string,
): DarwinVouchedTargetExpectation => ({
  ...expectation(executablePath, sha256),
  adapter: "claude-code",
  ownerKinds: ["claude-code-session"],
});

const piRpcExpectation = (
  executablePath: string,
  sha256: string,
): DarwinVouchedTargetExpectation => ({
  adapter: "pi-rpc",
  adapterVersion: "pi-rpc-v1",
  conversationPolicyRevision: "pi-conversation-offline-v1",
  executablePath,
  ownerKinds: ["pi-rpc-probe"],
  sandboxPolicyRevision: "pi-conversation-offline-v1",
  sha256,
  vouchPolicyRevision: "pi-vouch-v1",
});

const request = (
  executable: string,
): RegisteredProcessResourceLaunchRequest => ({
  arguments_: ["--version"],
  environment: {},
  executable,
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: 10_000,
  },
  owner: { commandId: "command_vouch_size", kind: "codex-probe" },
  selectedTier: "cooperative_multi_pgid",
  standardInput: "ignore",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: tmpdir(),
});

const claudeSessionRequest = (
  executable: string,
): RegisteredProcessResourceLaunchRequest => ({
  ...request(executable),
  owner: {
    commandId: "command_claude_vouch",
    kind: "claude-code-session",
    sessionId: "session_claude_vouch",
    workspaceId: "workspace_claude_vouch",
  },
});

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describeDarwin("darwin vouched target policy", () => {
  it("admits only the Pi owner through the independently named conversation tier", async () => {
    const path = await sparseExecutable("node-pi-rpc-fixture", 4096);
    const sha256 = await digest(path);
    const piRequest: RegisteredProcessResourceLaunchRequest = {
      ...request(path),
      owner: {
        commandId: "command_pi_rpc_vouch",
        kind: "pi-rpc-probe",
        sessionId: "session_pi_rpc_vouch",
      },
      selectedTier: "cooperative_pi_rpc_conversation",
    };
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const target = yield* openDarwinVouchedTarget(piRequest, [
            piRpcExpectation(path, sha256),
          ]);
          const denied = yield* Effect.result(
            openDarwinVouchedTarget(request(path), [
              piRpcExpectation(path, sha256),
            ]),
          );
          return { adapter: target.adapter, denied };
        }),
      ),
    );

    expect(result.adapter).toBe("pi-rpc");
    expect(result.denied).toMatchObject({
      _tag: "Failure",
      failure: { code: "transport_failed" },
    });
  });

  it("admits Claude Code only for its Session owner in the multi-PGID tier", async () => {
    const path = await sparseExecutable("claude", 4096);
    const claude = claudeExpectation(path, await digest(path));
    const claudeRequest = claudeSessionRequest(path);
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const target = yield* openDarwinVouchedTarget(claudeRequest, [
            claude,
          ]);
          const retained =
            yield* retainDarwinVouchedAuthorizationTarget(claude);
          const denied = yield* Effect.forEach(
            [
              openDarwinVouchedTarget(request(path), [claude]),
              openDarwinVouchedTarget(
                { ...claudeRequest, selectedTier: "vouched_runtime" },
                [claude],
              ),
              retainDarwinVouchedAuthorizationTarget({
                ...claude,
                ownerKinds: ["codex-session"],
              }),
              retainDarwinVouchedAuthorizationTarget({
                ...claude,
                adapter: "codex",
              }),
            ],
            (attempt) =>
              Effect.result(attempt).pipe(Effect.map(({ _tag }) => _tag)),
          );
          return {
            adapter: target.adapter,
            denied,
            retained: retained.adapter,
          };
        }),
      ),
    );

    expect(result).toEqual({
      adapter: "claude-code",
      denied: ["Failure", "Failure", "Failure", "Failure"],
      retained: "claude-code",
    });
  });

  it("admits the security tool only for the secret-store owner in the vouched tier", async () => {
    const path = await sparseExecutable("security", 4096);
    const sha256 = await digest(path);
    const security: DarwinVouchedTargetExpectation = {
      ...expectation(path, sha256),
      adapter: "security",
      ownerKinds: ["secret-store"],
    };
    const secretRequest: RegisteredProcessResourceLaunchRequest = {
      ...request(path),
      owner: { commandId: "command_secret_store", kind: "secret-store" },
      selectedTier: "vouched_runtime",
    };
    const denied = (
      launch: RegisteredProcessResourceLaunchRequest,
      target: DarwinVouchedTargetExpectation,
    ) =>
      Effect.result(openDarwinVouchedTarget(launch, [target])).pipe(
        Effect.map(({ _tag }) => _tag),
      );
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const target = yield* openDarwinVouchedTarget(secretRequest, [
            security,
          ]);
          return {
            adapter: target.adapter,
            denied: yield* Effect.all([
              denied(request(path), security),
              denied(
                { ...secretRequest, selectedTier: "cooperative_multi_pgid" },
                security,
              ),
              denied(secretRequest, { ...security, adapter: "git" }),
              denied(secretRequest, {
                ...security,
                ownerKinds: ["git-inspection"],
              }),
              denied(
                { ...secretRequest, executable: `${path}-other` },
                security,
              ),
            ]),
          };
        }),
      ),
    );

    expect(result).toEqual({
      adapter: "security",
      denied: ["Failure", "Failure", "Failure", "Failure", "Failure"],
    });
  });

  it("admits systemd-creds only for the secret-store owner in the hard-containment tier", async () => {
    const path = await sparseExecutable("systemd-creds", 4096);
    const sha256 = await digest(path);
    const creds: DarwinVouchedTargetExpectation = {
      ...expectation(path, sha256),
      adapter: "systemd-creds",
      ownerKinds: ["secret-store"],
    };
    const secretRequest: RegisteredProcessResourceLaunchRequest = {
      ...request(path),
      owner: { commandId: "command_secret_store", kind: "secret-store" },
      selectedTier: "hard_containment",
    };
    const outcome = (
      launch: RegisteredProcessResourceLaunchRequest,
      target: DarwinVouchedTargetExpectation,
    ) =>
      Effect.result(openDarwinVouchedTarget(launch, [target])).pipe(
        Effect.map(({ _tag }) => _tag),
      );
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const target = yield* openDarwinVouchedTarget(secretRequest, [creds]);
          return {
            adapter: target.adapter,
            denied: yield* Effect.all([
              outcome(request(path), creds),
              outcome(
                { ...secretRequest, selectedTier: "vouched_runtime" },
                creds,
              ),
              outcome(
                { ...secretRequest, selectedTier: "cooperative_multi_pgid" },
                creds,
              ),
              outcome(secretRequest, { ...creds, adapter: "security" }),
              outcome(secretRequest, {
                ...creds,
                ownerKinds: ["git-inspection"],
              }),
              outcome({ ...secretRequest, executable: `${path}-other` }, creds),
              Effect.result(retainDarwinVouchedAuthorizationTarget(creds)).pipe(
                Effect.map(({ _tag }) => _tag),
              ),
            ]),
          };
        }),
      ),
    );

    expect(result).toEqual({
      adapter: "systemd-creds",
      denied: Array.from({ length: 7 }, () => "Failure"),
    });
  });

  it.skipIf(rootOwnedFile === undefined)(
    "admits bubblewrap only for the execution-command owner in the hard-containment tier",
    async () => {
      const path = rootOwnedFile ?? "";
      const bwrap: DarwinVouchedTargetExpectation = {
        ...expectation(path, await digest(path)),
        adapter: "bubblewrap",
        ownerKinds: ["execution-command"],
      };
      const setupRequest: RegisteredProcessResourceLaunchRequest = {
        ...request(path),
        owner: {
          commandId: "command_setup",
          kind: "execution-command",
          workspaceId: "workspace_setup",
        },
        selectedTier: "hard_containment",
      };
      const outcome = (
        launch: RegisteredProcessResourceLaunchRequest,
        target: DarwinVouchedTargetExpectation,
      ) =>
        Effect.result(openDarwinVouchedTarget(launch, [target])).pipe(
          Effect.map(({ _tag }) => _tag),
        );
      const result = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const target = yield* openDarwinVouchedTarget(setupRequest, [
              bwrap,
            ]);
            return {
              adapter: target.adapter,
              denied: yield* Effect.all([
                outcome(request(path), bwrap),
                outcome(
                  {
                    ...setupRequest,
                    owner: { commandId: "c", kind: "git-inspection" },
                  },
                  bwrap,
                ),
                outcome(
                  { ...setupRequest, selectedTier: "vouched_runtime" },
                  bwrap,
                ),
                outcome(
                  { ...setupRequest, executable: `${path}-other` },
                  bwrap,
                ),
                outcome(setupRequest, {
                  ...bwrap,
                  ownerKinds: ["git-inspection"],
                }),
                Effect.result(
                  retainDarwinVouchedAuthorizationTarget(bwrap),
                ).pipe(Effect.map(({ _tag }) => _tag)),
              ]),
            };
          }),
        ),
      );

      expect(result).toEqual({
        adapter: "bubblewrap",
        denied: Array.from({ length: 6 }, () => "Failure"),
      });
    },
  );

  it.skipIf(process.getuid?.() === 0)(
    "refuses a bubblewrap that root does not own, which it would vouch as another tool",
    async () => {
      const path = await sparseExecutable("bwrap", 4096);
      const [asBwrap, asCreds] = await Promise.all(
        (["bubblewrap", "systemd-creds"] as const).map((adapter) =>
          Effect.runPromise(
            Effect.result(inspectDarwinVouchedTarget(path, adapter)),
          ),
        ),
      );

      expect(asBwrap?._tag).toBe("Failure");
      if (asBwrap?._tag === "Failure")
        expect(failureDetailOf(asBwrap.failure).message).toContain("not root");
      expect(asCreds?._tag).toBe("Success");
    },
  );

  g2ReleaseOnly(
    "hashes an exact Codex-sized class without retaining the whole executable",
    async () => {
      const path = await sparseExecutable(
        "codex-large-fixture",
        formerlyRejectedBytes,
      );
      const sha256 = await digest(path);

      const lease = await Effect.runPromise(
        Effect.scoped(
          openDarwinVouchedTarget(request(path), [
            expectation(path, sha256),
          ]).pipe(
            Effect.map((target) => ({
              adapter: target.adapter,
              path: target.path,
              sha256: target.sha256,
            })),
          ),
        ),
      );

      expect(lease).toEqual({ adapter: "codex", path, sha256 });
    },
  );

  it("rejects path replacement while the authorization target is retained", async () => {
    const path = await sparseExecutable("codex-retained-fixture", 4096);
    const sha256 = await digest(path);
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const lease = yield* retainDarwinVouchedAuthorizationTarget(
            expectation(path, sha256),
          );
          const replacement = `${path}.replacement`;
          yield* Effect.promise(async () => {
            await writeFile(replacement, "replacement", { mode: 0o700 });
            await chmod(replacement, 0o700);
            await rename(replacement, path);
          });
          return yield* Effect.try({
            catch: (error) => error,
            try: () => {
              verifyRetainedDarwinVouchedTargetPath(lease);
            },
          }).pipe(Effect.result);
        }),
      ),
    );

    expect(result).toMatchObject({
      _tag: "Failure",
      failure: { code: "transport_failed" },
    });
  });

  it("vouches a harness CLI over 256 MiB at plan, apply and launch, and refuses any other target over it", async () => {
    const path = await sparseExecutable("claude", maximumAdmittedBytes + 1);
    const sizeBytes = String(maximumAdmittedBytes + 1);
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const [planned, codex] = yield* Effect.all([
            inspectDarwinVouchedTarget(path, "claude-code"),
            inspectDarwinVouchedTarget(path, "codex"),
          ]);
          const approved = claudeExpectation(path, planned.sha256);
          const applied =
            yield* retainDarwinVouchedAuthorizationTarget(approved);
          yield* Effect.sync(() => {
            verifyRetainedDarwinVouchedTargetPath(applied);
          });
          const launched = yield* openDarwinVouchedTarget(
            claudeSessionRequest(path),
            [approved],
          );
          const others = yield* Effect.all([
            Effect.flip(inspectDarwinVouchedTarget(path, "git")),
            Effect.flip(inspectDarwinVouchedTarget(path, "terminal")),
            Effect.flip(
              retainDarwinVouchedAuthorizationTarget(
                piRpcExpectation(path, "0".repeat(64)),
              ),
            ),
          ]);
          return {
            harnesses: [
              planned.sizeBytes,
              codex.sizeBytes,
              String(applied.identity.size),
              String(launched.identity.size),
            ],
            others,
          };
        }),
      ),
    );
    const refusal = {
      code: "configuration_invalid",
      message: `The vouch policy refuses ${path}: ${sizeBytes} bytes, over the 256 MiB limit.`,
    };

    expect(result.harnesses).toEqual([
      sizeBytes,
      sizeBytes,
      sizeBytes,
      sizeBytes,
    ]);
    expect(result.others).toMatchObject([refusal, refusal, refusal]);
  }, 60_000);
});

const managedPiEntry = "/opt/maia/agent/dist/managed-worker.mjs";

const managedPiExpectation = (
  executablePath: string,
  sha256: string,
): DarwinVouchedTargetExpectation => ({
  adapter: "pi-managed",
  adapterVersion: "0.1.0",
  entryPath: managedPiEntry,
  executablePath,
  ownerKinds: ["pi-managed-session"],
  sandboxPolicyRevision: "pi-managed-session-1",
  sha256,
  vouchPolicyRevision: "pi-managed-session-1",
});

const managedPiRequest = (
  executable: string,
): RegisteredProcessResourceLaunchRequest => ({
  ...request(executable),
  arguments_: [managedPiEntry],
  environment: { ["LANG"]: "C", ["LC_ALL"]: "C" },
  owner: {
    commandId: "command_managed_pi_vouch",
    kind: "pi-managed-session",
    sessionId: "session_managed_pi_vouch",
    workspaceId: "workspace_managed_pi_vouch",
  },
  selectedTier: "hard_containment",
  standardInput: "pipe",
});

describe("the interpreter of a managed Pi Session", () => {
  it("is admitted only for its own owner and tier, on its worker entry, at its exact path and digest", async () => {
    const path = await sparseExecutable("node-managed-pi", 4096);
    const target = managedPiExpectation(path, await digest(path));
    const launch = managedPiRequest(path);
    const { entryPath, ...withoutEntry } = target;
    const outcome = (
      attempt: RegisteredProcessResourceLaunchRequest,
      expected: DarwinVouchedTargetExpectation,
    ) =>
      Effect.result(openDarwinVouchedTarget(attempt, [expected])).pipe(
        Effect.map(({ _tag }) => _tag),
      );
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const admitted = yield* openDarwinVouchedTarget(launch, [target]);
          return {
            adapter: admitted.adapter,
            denied: yield* Effect.all([
              // Another owner kind, even one that runs Pi.
              outcome(
                {
                  ...launch,
                  owner: { ...launch.owner, kind: "pi-rpc-session" },
                },
                target,
              ),
              outcome(
                { ...launch, owner: { commandId: "c", kind: "codex-probe" } },
                target,
              ),
              // A target that claims another owner kind for the same file.
              outcome(launch, { ...target, ownerKinds: ["pi-rpc-session"] }),
              outcome({ ...launch, selectedTier: "vouched_runtime" }, target),
              // Another worker entry, an extra argument, or a target with no entry.
              outcome(
                { ...launch, arguments_: ["/opt/maia/agent/dist/other.mjs"] },
                target,
              ),
              outcome(
                { ...launch, arguments_: [managedPiEntry, "--inspect"] },
                target,
              ),
              outcome(launch, withoutEntry),
              // Another interpreter path, or a digest the file does not have.
              outcome({ ...launch, executable: `${path}-other` }, target),
              outcome(launch, { ...target, sha256: "0".repeat(64) }),
            ]),
          };
        }),
      ),
    );

    expect(entryPath).toBe(launch.arguments_[0]);
    expect(result).toEqual({
      adapter: "pi-managed",
      denied: Array.from({ length: 9 }, () => "Failure"),
    });
  });

  it("is the interpreter the Session's managed Pi artifact names, on that artifact's entry", () => {
    const sha256 = "a".repeat(64);
    expect(
      managedPiVouchTarget({
        entryPath: managedPiEntry,
        interpreterPath: "/opt/node/bin/node",
        interpreterSha256: sha256,
        packageVersion: "0.1.0",
      }),
    ).toEqual(managedPiExpectation("/opt/node/bin/node", sha256));
  });
});

const inspected = (path: string) =>
  Effect.runPromise(Effect.result(inspectDarwinVouchedTarget(path, "codex")));

const withMode = async (
  mode: number,
  basename = "codex.js",
): Promise<string> => {
  const path = await sparseExecutable(basename, 4096);
  await chmod(path, mode);
  return path;
};

const skillsExpectation = (
  executablePath: string,
  sha256: string,
): DarwinVouchedTargetExpectation => ({
  adapter: "skills",
  adapterVersion: "1.7.0",
  executablePath,
  ownerKinds: ["skills-listing"],
  sandboxPolicyRevision: "skills-listing-1",
  sha256,
  vouchPolicyRevision: "skills-listing-1",
});

const retainSkills = (path: string, sha256: string) =>
  Effect.runPromise(
    Effect.result(
      Effect.scoped(
        retainDarwinVouchedAuthorizationTarget(skillsExpectation(path, sha256)),
      ),
    ),
  );

describe("the interpreter of a Skills listing", () => {
  it("is vouched again for the running Node binary, and the same file twice", async () => {
    const { sha256 } = await Effect.runPromise(
      inspectDarwinVouchedTarget(process.execPath, "skills"),
    );
    const first = await retainSkills(process.execPath, sha256);
    const second = await retainSkills(process.execPath, sha256);
    expect([first._tag, second._tag]).toEqual(["Success", "Success"]);
  }, 30_000);

  it("reads any other interpreter in full, so a swap with the old size and modification time is refused", async () => {
    const path = await sparseExecutable("node-skills", 4096);
    const inspectedTarget = await Effect.runPromise(
      inspectDarwinVouchedTarget(path, "skills"),
    );
    const { sha256 } = inspectedTarget;
    const first = await retainSkills(path, sha256);
    expect(first._tag).toBe("Success");
    const before = await stat(path);
    await writeFile(path, Buffer.alloc(4096, 1));
    await chmod(path, 0o700);
    await utimes(path, before.atime, before.mtime);
    const after = await stat(path);
    expect(after.size).toBe(before.size);
    const second = await retainSkills(path, sha256);
    expect(second._tag).toBe("Failure");
  });
});

describe("the skip decision for a Skills interpreter", () => {
  const running = {
    ctimeNs: 5n,
    dev: 1n,
    ino: 2n,
    mode: 0o10_0755n,
    mtimeNs: 4n,
    size: 100n,
    uid: 1000n,
  } as BigIntStats;
  const decide = (
    changes: Partial<BigIntStats> = {},
    options: {
      readonly adapter?: DarwinVouchedAdapter;
      readonly filesystemType?: bigint;
      readonly platform?: NodeJS.Platform;
    } = {},
  ) => {
    const metadata = { ...running, ...changes };
    const filesystemType = options.filesystemType ?? 61_267n;
    return canSkipReread({
      adapter: options.adapter ?? "skills",
      metadata,
      platform: options.platform ?? "linux",
      remembered: identityKey(running),
      running: [{ filesystemType, identity: running }],
    });
  };

  it("skips an unchanged running Node binary", () => {
    expect(decide()).toBe(true);
  });

  it.each([
    ["dev", { dev: 9n }],
    ["ino", { ino: 9n }],
    ["size", { size: 101n }],
    ["mode", { mode: 0o10_0775n }],
    ["owner", { uid: 0n }],
    ["ctime", { ctimeNs: 6n }],
    ["mtime", { mtimeNs: 5n }],
  ])("reads in full when the %s differs", (_name, changes) => {
    expect(decide(changes)).toBe(false);
  });

  it.each([
    ["ext4", 61_267n, true],
    ["xfs", 1_481_003_842n, true],
    ["btrfs", 2_435_016_766n, true],
    ["tmpfs", 16_914_836n, true],
    ["FUSE", 1_702_057_286n, false],
    ["NFS", 26_985n, false],
    ["unknown", 0n, false],
  ])("on %s skips only a local file system", (_name, filesystemType, skips) => {
    expect(decide({}, { filesystemType })).toBe(skips);
  });

  it("never skips off Linux or for another adapter", () => {
    expect(decide({}, { platform: "darwin" })).toBe(false);
    expect(decide({}, { adapter: "git" })).toBe(false);
  });
});

describe("vouched target ownership", () => {
  it("admits a file only its owner can write", async () => {
    const path = await withMode(0o755);
    expect(await inspected(path)).toMatchObject({
      _tag: "Success",
      success: { path, sha256: await digest(path) },
    });
  });

  it("refuses a world-writable file with its path, mode and fix, even in a cut failure detail", async () => {
    const directory = join(tmpdir(), "maia-vouched-target-xxxxxx");
    const padding = "c".repeat(Math.max(1, 120 - directory.length - 10));
    const path = await withMode(0o757, `${padding}-codex.js`);
    const { gid } = await stat(path);
    const result = await inspected(path);
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: {
        code: "configuration_invalid",
        message: `The vouch policy refuses ${path}: mode 0757, gid ${String(gid)}, writable by others or a shared group; fix: chmod go-w on it.`,
      },
    });
    expect(path.length).toBeGreaterThan(110);
    expect(
      result._tag === "Failure" && failureDetailOf(result.failure).message,
    ).toMatch(/fix: chmod go-w on it\.$/u);
  });

  it("admits a group-writable file exactly when its group is the user's private group", async () => {
    const path = await withMode(0o775);
    const metadata = await stat(path);
    const user = await Effect.runPromise(readPosixUser);
    const result = await inspected(path);
    if (ownershipProblem(metadata, user) === undefined) {
      expect(result).toMatchObject({ _tag: "Success" });
      return;
    }
    expect(user.privateGroupId).not.toBe(metadata.gid);
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: {
        code: "configuration_invalid",
        message: expect.stringContaining(`${path}: mode 0775,`) as unknown,
      },
    });
  });

  it("refuses a file its owner cannot execute and says how to fix it", async () => {
    const path = await withMode(0o644);
    expect(await inspected(path)).toMatchObject({
      _tag: "Failure",
      failure: {
        code: "configuration_invalid",
        message: `The vouch policy refuses ${path}: mode 0644, not executable by its owner; fix: chmod u+x on it.`,
      },
    });
  });
});
