import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Cause, Context, type Duration, Effect, Layer, Schedule } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  hasAuthorizedSpawn,
  makePosixSourceCandidateLayer,
  ProcessResourceManager,
  processResourceManagerAuthorizedSpawn,
  type ProcessResourceManagerService,
} from "../runtime/process/resource/index.js";
import type { NativeProcessHostReleaseIdentity } from "../runtime/process/resource/native-host/artifact/index.js";
import {
  CgroupDelegation,
  cgroupDelegationLayer,
} from "../runtime/process/resource/native-host/index.js";

import { makeSkillsListService } from "./skills-list.js";

/** The first read, with the package check, finishes inside the SDK's 5 s request deadline. */
const DEADLINE_MILLISECONDS = 5000;
/** About 200 bytes of JSON per Skill: 250 stay under the pinned CLI's 64 KiB pipe limit. */
const LARGE_LISTING = 250;
/** Processes still running a stand-in CLI from these tests. */
const standInProcesses = (): readonly string[] =>
  execFileSync("ps", ["-eo", "args"])
    .toString()
    .split("\n")
    .filter((line) => line.includes("maia-skills-misbehave-"));

/** The manager's own report once a run ends: it owns no tree and could not confirm none gone. */
const NOTHING_LEFT = {
  active: 0,
  cleanupUnknownTrees: 0,
  trackedTrees: 0,
} as const;
const OVER_PIPE_LIMIT = 400;

/** The helper's own delegation check, read once at load. */
const delegation = await Effect.runPromise(
  Effect.gen(function* () {
    const service = yield* CgroupDelegation;
    return yield* service.state;
  }).pipe(Effect.provide(cgroupDelegationLayer)),
);

const BUILD_SCRIPT = fileURLToPath(
  new URL("../../scripts/build-linux-process-host.mjs", import.meta.url),
);
const HELPER = "maia-process-host-linux-x64";
/** Building the helper compiles C and reads the source revision from Git. */
const BUILD_TIMEOUT_MILLISECONDS = 120_000;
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

const reason = notRunReason();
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
const describeContained =
  reason === undefined && abi >= SCOPED_LANDLOCK_ABI ? describe : describe.skip;
const describeRefused =
  reason === undefined && abi < SCOPED_LANDLOCK_ABI ? describe : describe.skip;

type BuiltHelper = {
  readonly identity: NativeProcessHostReleaseIdentity;
  readonly nodeExecutablePath: string;
  readonly root: string;
};

/** Builds the helper into a fresh directory and describes it the way the layer verifies it. */
const buildHelper = async (): Promise<BuiltHelper> => {
  const root = await mkdtemp(join(tmpdir(), "maia-skills-host-"));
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

const writeSkills = async (home: string, count: number): Promise<void> => {
  await Promise.all(
    Array.from({ length: count }, async (_unused, index) => {
      const folder = join(home, ".claude/skills", `skill-${String(index)}`);
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, "SKILL.md"),
        `---\nname: skill-${String(index)}\ndescription: A test Skill.\n---\nBody.\n`,
      );
    }),
  );
};

/** The listing over the real helper, with the real bundled CLI and a fixture home. */
type ListOptions = {
  /** Read a second time and report that reading as `second`. */
  readonly again?: boolean;
  readonly fromUrl?: string;
  readonly readDenials?: readonly string[];
  readonly timeout?: Duration.Input;
};

/** The manager, counting the launches it admits, so a test can tell a run that started the CLI. */
const countingLaunches = (
  manager: ProcessResourceManagerService,
  launches: { count: number; readonly refusals: string[] },
) => {
  if (!hasAuthorizedSpawn(manager)) throw new TypeError("No authorized spawn.");
  const spawn = manager[processResourceManagerAuthorizedSpawn];
  const counted = {
    ...manager,
    [processResourceManagerAuthorizedSpawn]: (
      ...input: Parameters<typeof spawn>
    ) => {
      launches.count += 1;
      return spawn(...input).pipe(
        Effect.tapCause((cause) =>
          Effect.sync(() => {
            launches.refusals.push(Cause.pretty(cause));
          }),
        ),
      );
    },
  };
  return counted;
};

const listFor = (home: string, options: ListOptions = {}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const manager = yield* managerInScope;
      const launches = { count: 0, refusals: [] as string[] };
      const service = yield* makeSkillsListService({
        environment: { ["HOME"]: home, ["PATH"]: "/usr/bin:/bin" },
        manager: countingLaunches(manager, launches),
        ...(options.fromUrl === undefined ? {} : { fromUrl: options.fromUrl }),
        ...(options.readDenials === undefined
          ? {}
          : { readDenials: options.readDenials }),
        ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
      });
      const started = Date.now();
      const reading = yield* service.list();
      const second = options.again === true ? yield* service.list() : undefined;
      const left = yield* Effect.gen(function* () {
        const health = yield* manager.health;
        return {
          active: yield* manager.activeCount,
          cleanupUnknownTrees: health.cleanupUnknownTrees,
          trackedTrees: health.supervision.trackedTrees,
        };
      }).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("50 millis"),
          times: 100,
          until: (report) => report.active === 0 && report.trackedTrees === 0,
        }),
      );
      return {
        launches: launches.count,
        left,
        milliseconds: Date.now() - started,
        reading,
        refusals: launches.refusals,
        second,
      };
    }),
  ).pipe(Effect.provide(platform));

describe("Skills listing on a Linux host", () => {
  it("runs where a compiler and Git run for a non-root user on x64 in a delegated cgroup", (context) => {
    // CI sets the variable, so a missing delegated cgroup fails there.
    if (
      reason !== undefined &&
      process.env.MAIA_NODE_RUN_LINUX_HOST === undefined
    ) {
      context.skip(`NOT RUN: ${reason}`);
    }
    expect(reason).toBeUndefined();
  });
});

/** An install whose `skills` runs `body`; it passes the identity check. */
const installWith = async (body: string): Promise<string> => {
  const base = await realpath(
    await mkdtemp(join(tmpdir(), "maia-skills-misbehave-")),
  );
  const modules = join(base, "node_modules");
  const own = join(modules, "@maiaos/node");
  const cli = join(modules, "skills");
  await mkdir(join(cli, "bin"), { recursive: true });
  await mkdir(own, { recursive: true });
  await writeFile(
    join(own, "package.json"),
    JSON.stringify({ name: "@maiaos/node", version: "1.0.0" }),
  );
  await writeFile(join(own, "main.mjs"), "");
  await writeFile(
    join(cli, "package.json"),
    JSON.stringify({
      bin: { skills: "bin/cli.mjs" },
      name: "skills",
      version: "1.7.0",
    }),
  );
  await writeFile(join(cli, "bin/cli.mjs"), body);
  await Promise.all(
    [base, modules, join(modules, "@maiaos"), own, cli, join(cli, "bin")].map(
      (path) => chmod(path, 0o755),
    ),
  );
  await Promise.all(
    [
      join(own, "package.json"),
      join(own, "main.mjs"),
      join(cli, "package.json"),
      join(cli, "bin/cli.mjs"),
    ].map((path) => chmod(path, 0o644)),
  );
  return pathToFileURL(join(own, "main.mjs")).href;
};

const run = async (
  body: string,
  options: {
    again?: boolean;
    readDenials?: readonly string[];
    timeout?: Duration.Input;
  } = {},
) => {
  const fromUrl = await installWith(body);
  const home = await realpath(
    await mkdtemp(join(tmpdir(), "maia-skills-home-")),
  );
  const outcome = await Effect.runPromise(
    listFor(home, {
      fromUrl,
      ...(options.readDenials === undefined
        ? {}
        : { readDenials: options.readDenials }),
      ...(options.again === true ? { again: true } : {}),
      ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
    }),
  );
  await rm(home, { force: true, recursive: true });
  await rm(dirname(dirname(dirname(dirname(fileURLToPath(fromUrl))))), {
    force: true,
    recursive: true,
  });
  return outcome;
};

describeContained("Skills listing through the real process host", () => {
  beforeAll(async () => {
    helper = await buildHelper();
  }, BUILD_TIMEOUT_MILLISECONDS);

  afterAll(async () => {
    await rm(helper.root, { force: true, recursive: true });
  });

  it("runs the bundled CLI under hard containment and lists a user Skills folder", async () => {
    const home = await realpath(
      await mkdtemp(join(tmpdir(), "maia-skills-home-")),
    );
    await writeSkills(home, 1);
    const { reading } = await Effect.runPromise(listFor(home));
    await rm(home, { force: true, recursive: true });
    expect(reading).toEqual({
      folders: [{ harness: "claude-code", path: "~/.claude/skills" }],
      status: "ok",
    });
  });

  it("lists a large Skills folder inside the request deadline", async () => {
    const home = await realpath(
      await mkdtemp(join(tmpdir(), "maia-skills-home-")),
    );
    await writeSkills(home, LARGE_LISTING);
    // On the shipped 4 s deadline. The first read costs 2.3 to 3.6 s at load 8 to 14
    // for 1 to 250 Skills alike: the package check dominates, not the count.
    const { milliseconds, reading } = await Effect.runPromise(listFor(home));
    await rm(home, { force: true, recursive: true });
    expect(reading.status).toBe("ok");
    expect(milliseconds).toBeLessThan(DEADLINE_MILLISECONDS);
  });

  it("reads a listing past the pinned CLI's 64 KiB pipe limit as unavailable or complete, never a partial ok", async () => {
    const home = await realpath(
      await mkdtemp(join(tmpdir(), "maia-skills-home-")),
    );
    await writeSkills(home, OVER_PIPE_LIMIT);
    const { reading } = await Effect.runPromise(listFor(home));
    await rm(home, { force: true, recursive: true });
    // The CLI exits before stdout drains, so it cuts the listing at the pipe
    // limit when its exit wins the race with the reader; under host load the
    // whole listing sometimes arrives. A cut listing never decodes.
    expect([
      { reason: "invalid_output", status: "unavailable" },
      {
        folders: [{ harness: "claude-code", path: "~/.claude/skills" }],
        status: "ok",
      },
    ]).toContainEqual(reading);
  });

  describe("with a stand-in CLI that misbehaves", { timeout: 30_000 }, () => {
    it("ends a hung CLI at the host's wall-time limit and leaves no process the manager owns", async () => {
      // The read deadline also covers the package check (up to 3.6 s at load 14). Past
      // that check plus the 3 s wall limit, the host ends the CLI first at any load;
      // the unit tests cover the deadline's own timeout.
      const { launches, left, reading } = await run(
        "setInterval(() => {}, 1000);\n",
        { timeout: "8 seconds" },
      );
      expect(launches).toBe(1);
      expect(reading).toEqual({ reason: "failed", status: "unavailable" });
      expect(left).toEqual(NOTHING_LEFT);
    });

    it("reads a paced flood of output as too large and leaves no process the manager owns", async () => {
      const { left, reading } = await run(
        "setInterval(() => process.stdout.write('x'.repeat(16 * 1024)), 5);\n",
      );
      expect(reading).toEqual({
        reason: "output_too_large",
        status: "unavailable",
      });
      expect(left).toEqual(NOTHING_LEFT);
    });

    it("fails closed when the CLI floods faster than the host can pass it on, then starts nothing more", async () => {
      const { launches, left, reading, second } = await run(
        "process.stdout.write('x'.repeat(1024 * 1024));\nsetInterval(() => {}, 1000);\n",
        { again: true },
      );
      // Whether the burst outruns the host's queue depends on the load. When
      // it does, the host fails its protocol, the manager keeps the tree
      // fenced as cleanup_unknown and the listing starts nothing more; when
      // the reader keeps up, the flood reads as too large and nothing remains.
      // Either way the read is unavailable, never ok. The unit test "reads an
      // unknown cleanup as failed, even after a clean exit, and starts the CLI
      // no more" in skills-list.test.ts proves the latch deterministically.
      expect(["failed", "output_too_large"]).toContain(
        reading.status === "unavailable" ? reading.reason : "ok",
      );
      if (left.cleanupUnknownTrees === 0) {
        expect(left).toEqual(NOTHING_LEFT);
      } else {
        // One fenced tree: the latch stops a second launch. A clean first
        // read followed by a fenced second one makes two launches.
        expect(second).toEqual({ reason: "failed", status: "unavailable" });
        expect(launches).toBe(
          reading.status === "unavailable" && reading.reason === "failed"
            ? 1
            : 2,
        );
        expect(left).toEqual({
          active: 1,
          cleanupUnknownTrees: 1,
          trackedTrees: 1,
        });
      }
      expect(standInProcesses()).toEqual([]);
    });

    it("keeps a denied path unreadable to the CLI's tree", async () => {
      const secret = join(
        await realpath(
          await mkdtemp(join(process.cwd(), ".maia-skills-secret-")),
        ),
        "auth.json",
      );
      // The helper refuses a denial under a shared sticky folder such as /tmp.
      await writeFile(secret, "{}");
      // The stand-in prints "read" (invalid output) when the read works and an empty listing when it fails.
      const body = `import { readFileSync } from "node:fs";\ntry { readFileSync(${JSON.stringify(secret)}); process.stdout.write("read"); } catch { process.stdout.write("[]"); }\n`;
      const control = await run(body);
      const denied = await run(body, { readDenials: [secret] });
      await rm(dirname(secret), { force: true, recursive: true });
      expect(control.reading).toEqual({
        reason: "invalid_output",
        status: "unavailable",
      });
      expect(denied.reading).toEqual({ folders: [], status: "ok" });
    });

    it("reads a failing exit as failed", async () => {
      const { left, reading } = await run("process.exit(3);\n");
      expect(reading).toEqual({ reason: "failed", status: "unavailable" });
      expect(left).toEqual(NOTHING_LEFT);
    });
  });
});

/** A kernel below the scoped ABI cannot contain a tree, so the helper refuses every launch. */
describeRefused("Skills listing on a kernel without scoped Landlock", () => {
  beforeAll(async () => {
    helper = await buildHelper();
  }, BUILD_TIMEOUT_MILLISECONDS);

  afterAll(async () => {
    await rm(helper.root, { force: true, recursive: true });
  });

  it("reads failed because the helper refuses the launch, never ok", async () => {
    const home = await realpath(
      await mkdtemp(join(tmpdir(), "maia-skills-home-")),
    );
    await writeSkills(home, 1);
    const { launches, reading, refusals } = await Effect.runPromise(
      listFor(home),
    );
    await rm(home, { force: true, recursive: true });
    expect(reading).toEqual({ reason: "failed", status: "unavailable" });
    expect(launches).toBe(1);
    expect(refusals.join("\n")).toContain("landlock_unavailable");
  });
});
