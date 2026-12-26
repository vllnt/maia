import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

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
} from "../../runtime/process/resource/index.js";
import {
  BUILD_TIMEOUT_MILLISECONDS,
  buildHelper,
  type BuiltHelper,
  describeContained,
  describeRefused,
  reason,
} from "../../testing/native-host/index.js";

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

  it("reads a new user's home, with no Skills folder yet, as ok with no folders", async () => {
    const home = await realpath(
      await mkdtemp(join(tmpdir(), "maia-skills-home-")),
    );
    const { reading } = await Effect.runPromise(listFor(home));
    await rm(home, { force: true, recursive: true });
    expect(reading).toEqual({ folders: [], status: "ok" });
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

    it("names the shared sticky folder above Maia's data when the helper refuses the read", async () => {
      const root = await realpath(
        await mkdtemp(join(process.cwd(), ".maia-skills-shared-")),
      );
      const shared = join(root, "shared");
      const data = join(shared, "maia");
      await mkdir(data, { recursive: true });
      // World-writable with the sticky bit, as /var/tmp is.
      await chmod(shared, 0o1777);
      const auth = join(data, "auth.json");
      await writeFile(auth, "{}");
      const { launches, left, reading } = await run("process.exit(0);\n", {
        readDenials: [auth],
      });
      await rm(root, { force: true, recursive: true });
      expect(launches).toBe(1);
      expect(reading).toEqual({
        folder: shared,
        reason: "read_denial_shared_ancestor",
        status: "unavailable",
      });
      expect(left).toEqual(NOTHING_LEFT);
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
