import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { Effect } from "effect";
import { describe, it } from "vitest";

import type { NativeProcessHostReleaseIdentity } from "../../runtime/process/resource/native-host/artifact/index.js";
import {
  CgroupDelegation,
  cgroupDelegationLayer,
} from "../../runtime/process/resource/native-host/index.js";

/**
 * The real Linux process host for integration tests: whether this machine can
 * run it (a non-root user in a delegated cgroup, a compiler, scoped Landlock)
 * and a fresh build of it.
 */

/** The helper's own delegation check, read once at load. */
const delegation = await Effect.runPromise(
  Effect.gen(function* () {
    const service = yield* CgroupDelegation;
    return yield* service.state;
  }).pipe(Effect.provide(cgroupDelegationLayer)),
);

const BUILD_SCRIPT = fileURLToPath(
  new URL("../../../scripts/build-linux-process-host.mjs", import.meta.url),
);
const HELPER = "maia-process-host-linux-x64";
/** Building the helper compiles C and reads the source revision from Git. */
export const BUILD_TIMEOUT_MILLISECONDS = 120_000;
/** The compiler and Git at the paths the helper build calls. */
const BUILD_TOOLS = ["/usr/bin/cc", "/usr/bin/git"] as const;

const runs = (tool: string): boolean => {
  try {
    execFileSync(tool, ["--version"], { env: {}, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

/** Why the real helper cannot run on this host, or nothing when it can. */
const notRunReason = (): string | undefined => {
  if (process.platform !== "linux") return `this host is ${process.platform}`;
  if (process.arch !== "x64") return `this host is ${process.arch}`;
  if (process.getuid?.() === 0) return "the tests run as root";
  const missing = BUILD_TOOLS.find((tool) => !runs(tool));
  if (missing !== undefined) return `${missing} did not run`;
  return delegation === "delegated"
    ? undefined
    : "the tests run outside a cgroup v2 subtree delegated to this user; run them under 'systemd-run --user --scope'";
};

export const reason = notRunReason();
/** The scoped Landlock ABI the helper needs for hard containment. */
const SCOPED_LANDLOCK_ABI = 6;
const LANDLOCK_ABI_QUERY =
  "import ctypes; l = ctypes.CDLL(None, use_errno=True); f = l.syscall; f.restype = ctypes.c_long; f.argtypes = [ctypes.c_long, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_uint32]; r = f(444, None, 0, 1); print(r if r >= 0 else 0)";
/** The kernel's Landlock ABI, from the same syscall the helper makes; a bad answer throws, so no test skips by accident. */
const landlockAbi = (): number => {
  const value = Number(
    execFileSync("python3", ["-I", "-S", "-B", "-c", LANDLOCK_ABI_QUERY], {
      encoding: "utf8",
    }),
  );
  if (!Number.isInteger(value) || value < 0) {
    throw new TypeError("The Landlock ABI probe did not print a count.");
  }
  return value;
};
const abi = reason === undefined ? landlockAbi() : 0;
/** CI sets this to run the suites through the real host, so a host that cannot run it must fail them. */
const REQUIRED_VARIABLE = "MAIA_NODE_RUN_LINUX_HOST";
const required = process.env[REQUIRED_VARIABLE] !== undefined;

export type SuiteMode = "fail" | "run" | "skip";
/**
 * What a suite does on a host. Where the helper cannot run (`unrunnable` is
 * its reason), a run that requires the host fails the suite, so a green job
 * proves the suites ran, and any other run skips it. Where the helper runs,
 * the suite runs when it `fits` the kernel and skips when it does not.
 */
export const suiteMode = (
  unrunnable: string | undefined,
  mustRun: boolean,
  fits: boolean,
): SuiteMode => {
  if (unrunnable !== undefined) return mustRun ? "fail" : "skip";
  return fits ? "run" : "skip";
};

type Suite = (name: string, factory: () => void) => void;
const suiteFor = (fits: boolean): Suite => {
  const mode = suiteMode(reason, required, fits);
  if (mode === "run") return describe;
  if (mode === "skip") return describe.skip;
  return (name) => {
    describe(name, () => {
      it("needs the real process host", () => {
        throw new Error(
          `${REQUIRED_VARIABLE} is set, so the real process host must run, but it cannot: ${String(reason)}`,
        );
      });
    });
  };
};
/** Runs the suite where the helper runs at all (a Terminal needs no Landlock). */
export const describeHost: Suite = suiteFor(true);
/** Runs the suite where the helper can contain a tree. */
export const describeContained: Suite = suiteFor(abi >= SCOPED_LANDLOCK_ABI);
/** Runs the suite where the helper refuses to launch (a kernel before scoped Landlock). */
export const describeRefused: Suite = suiteFor(abi < SCOPED_LANDLOCK_ABI);

export type BuiltHelper = {
  readonly identity: NativeProcessHostReleaseIdentity;
  readonly nodeExecutablePath: string;
  readonly root: string;
};

/** Builds the helper into a fresh directory and describes it the way the layer verifies it. */
export const buildHelper = async (): Promise<BuiltHelper> => {
  const root = await mkdtemp(join(tmpdir(), "maia-linux-host-"));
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
