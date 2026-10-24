import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  chmod,
  mkdtemp,
  open,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { failureDetailOf } from "../../../errors/index.js";
import type { RegisteredProcessResourceLaunchRequest } from "../contract/index.js";

import {
  type DarwinVouchedTargetExpectation,
  inspectDarwinVouchedTarget,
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
