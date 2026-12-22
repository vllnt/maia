import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { access, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Context, Effect, Layer, Redacted } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/index.js";
import {
  makePosixSourceCandidateLayer,
  ProcessResourceManager,
} from "../../runtime/process/resource/index.js";
import type { NativeProcessHostReleaseIdentity } from "../../runtime/process/resource/native-host/artifact/index.js";
import { describeSecretStoreContract } from "../../testing/secret-store-contract.js";
import { MAXIMUM_CREDENTIAL_BYTES } from "../credentials/index.js";
import { gatewayKeyRef } from "../credentials/index.js";

import { parseSystemdMajor } from "./creds.js";
import { systemdCredsStoreFor } from "./creds-runner.js";

const TOOL = "/usr/bin/systemd-creds";
const BUILD_SCRIPT = fileURLToPath(
  new URL("../../../scripts/build-linux-process-host.mjs", import.meta.url),
);
const HELPER = "maia-process-host-linux-x64";
const STORE = "store_integration_0123";
const A = gatewayKeyRef("connection_a");
const SECRET = "sk-integration-secret-0123456789";

/** Building the helper compiles C and reads the source revision from Git. */
const BUILD_TIMEOUT_MILLISECONDS = 120_000;

/** The compiler and Git at the paths the helper build calls. */
const BUILD_TOOLS = ["/usr/bin/cc", "/usr/bin/git"] as const;

/** The controllers the helper enables in its parent cgroup for each tree. */
const TREE_CONTROLLERS = ["cpu", "memory", "pids"] as const;

const runs = (tool: string): boolean => {
  try {
    execFileSync(tool, ["--version"], { env: {}, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

/**
 * Whether the helper this process starts can give a tree its own cgroup: the
 * parent of this process's cgroup v2 cgroup belongs to this user and offers
 * the tree's controllers, as in the Node's systemd user unit. Elsewhere, such
 * as an SSH login session, the helper refuses every launch by design.
 */
const inDelegatedCgroup = (): boolean => {
  try {
    const lines = readFileSync("/proc/self/cgroup", "utf8").trimEnd();
    if (!lines.startsWith("0::/") || lines.includes("\n")) return false;
    const parent = dirname(join("/sys/fs/cgroup", lines.slice(3)));
    const controllers = new Set(
      readFileSync(join(parent, "cgroup.controllers"), "utf8")
        .trim()
        .split(" "),
    );
    return (
      statSync(parent).uid === process.getuid?.() &&
      TREE_CONTROLLERS.every((controller) => controllers.has(controller))
    );
  } catch {
    return false;
  }
};

/** Why the real tool cannot run on this host, or nothing when it can. */
const notRunReason = (): string | undefined => {
  if (process.platform !== "linux")
    return `this host is ${process.platform}, not Linux`;
  if (process.arch !== "x64")
    return `this host is ${process.arch}, and the Linux helper builds for x64 only`;
  if (process.getuid?.() === 0)
    return "the tests run as root, and the custody claim is for a non-root user";
  const missing = BUILD_TOOLS.find((tool) => !runs(tool));
  if (missing !== undefined)
    return `${missing} did not run, and the helper build needs it`;
  try {
    const major = parseSystemdMajor(
      execFileSync(TOOL, ["--version"], { encoding: "utf8", env: {} }),
    );
    if (major === undefined || major < 256)
      return `systemd-creds reports major version ${String(major)}, below 256`;
  } catch {
    return `${TOOL} did not run`;
  }
  return inDelegatedCgroup()
    ? undefined
    : "the tests run outside a cgroup v2 subtree delegated to this user, and the process host needs one; run them under 'systemd-run --user --scope'";
};

const reason = notRunReason();
const describeReal = reason === undefined ? describe : describe.skip;

type BuiltHelper = {
  readonly identity: NativeProcessHostReleaseIdentity;
  readonly nodeExecutablePath: string;
  readonly root: string;
};

/**
 * Builds the Linux process-host helper into a fresh directory, as the Node's
 * release does, and describes it the way the layer verifies it. The Node
 * executable path names the directory the helper sits next to.
 */
const buildHelper = async (): Promise<BuiltHelper> => {
  const root = await mkdtemp(join(tmpdir(), "maia-creds-host-"));
  const output = join(root, HELPER);
  await promisify(execFile)(process.execPath, [
    BUILD_SCRIPT,
    "--output",
    output,
  ]);
  await access(output);
  return {
    identity: {
      basename: HELPER,
      protocolVersion: 3,
      sha256: createHash("sha256")
        .update(await readFile(output))
        .digest("hex"),
      targetTriple: "linux-x64",
    },
    nodeExecutablePath: join(root, "maia-node"),
    root,
  };
};

let helper: BuiltHelper;

const platform = Layer.mergeAll(NodeFileSystem.layer, NodeCrypto.layer);

/** A real process manager over the built helper for as long as the scope lives. */
const managerInScope = Effect.suspend(() =>
  Layer.build(
    makePosixSourceCandidateLayer({
      identity: helper.identity,
      nodeExecutablePath: helper.nodeExecutablePath,
    }),
  ),
).pipe(
  Effect.map((context) => Context.get(context, ProcessResourceManager)),
  Effect.orDie,
);

const temporaryDirectory = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "maia-creds-real-"))),
  (path) => Effect.promise(() => rm(path, { force: true, recursive: true })),
);

/** The store a marker names, over the real process manager and the real tool. */
const open = (
  manager: ProcessResourceManagerService,
  directory: string,
  intent: "activate" | "open",
) =>
  systemdCredsStoreFor(manager)(
    { backend: "systemd-creds", directory, storeId: STORE, version: 1 },
    intent,
  );

describe("systemd-creds tests on a Linux host", () => {
  it("run where systemd-creds 256 or later, a compiler and Git run for a non-root user on x64 in a delegated cgroup", (context) => {
    if (reason !== undefined) context.skip(`NOT RUN: ${reason}`);
    expect(reason).toBeUndefined();
  });
});

describeReal("systemd-creds secret store on the real tool", () => {
  beforeAll(async () => {
    helper = await buildHelper();
  }, BUILD_TIMEOUT_MILLISECONDS);

  afterAll(async () => {
    await rm(helper.root, { force: true, recursive: true });
  });

  describeSecretStoreContract(
    "systemd-creds (real tool, real process manager)",
    Effect.gen(function* () {
      const manager = yield* managerInScope;
      const root = yield* temporaryDirectory;
      return yield* open(manager, join(root, "secret-store"), "activate");
    }).pipe(Effect.orDie, Effect.provide(platform)),
  );

  it("keeps a secret across a restart and seals the largest value within the file bound", async () => {
    const largest = "k".repeat(2048);

    const outcome = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const manager = yield* managerInScope;
          const root = yield* temporaryDirectory;
          const directory = join(root, "secret-store");
          const first = yield* open(manager, directory, "activate");
          const stored = yield* first.put(A, Redacted.make(largest));
          const restarted = yield* open(manager, directory, "open");
          const [entry = ""] = yield* Effect.promise(() => readdir(directory));
          const { size } = yield* Effect.promise(() =>
            stat(join(directory, entry)),
          );
          return {
            again: yield* restarted.put(A, Redacted.make(SECRET)),
            size,
            stored,
            value: Redacted.value(yield* restarted.get(A)),
          };
        }),
      ).pipe(Effect.provide(platform)),
    );

    expect(outcome).toMatchObject({
      again: "kept",
      stored: "stored",
      value: largest,
    });
    expect(outcome.size).toBeLessThan(MAXIMUM_CREDENTIAL_BYTES);
  });
});
