import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { Duration, Effect, Fiber, FileSystem, Layer, Schedule } from "effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import { afterEach, describe, expect, it as plain } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../../runtime/process/resource/contract/index.js";
import { SharedReadDenialError } from "../../runtime/process/resource/index.js";
import { passedVariables } from "../../testing/launcher-environment.js";
import { PINNED_SKILLS_LIST_OUTPUT } from "../testing/pinned-skills-output.js";
import { makeSkillsTestManager } from "../testing/skills-manager.js";

import { makeSkillsListService } from "./skills-list.js";

const platform = Layer.merge(NodeFileSystem.layer, NodeCrypto.layer);

type Fixture = {
  /** The folder that stands in for the bundled package. */
  readonly cli: string;
  /** A file inside the stand-in install; the package resolves from here. */
  readonly fromUrl: string;
  readonly home: string;
  readonly records: string;
  readonly root: string;
  /** Where the service starts the CLI. */
  readonly state: string;
};

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

type Behavior = {
  readonly exit?: number;
  readonly flood?: boolean;
  readonly hang?: boolean;
  readonly oversize?: boolean;
  readonly stdout?: string;
};

/** The fake pinned CLI: records how it ran and prints what `skills list -g --json` would. */
const fakeCli = (records: string, behavior: Behavior): string =>
  [
    "#!/usr/bin/env node",
    'const fs = require("node:fs");',
    `const records = ${JSON.stringify(records)};`,
    'fs.writeFileSync(records + "/argv", process.argv.slice(2).join("\\n"));',
    'fs.writeFileSync(records + "/cwd", process.cwd());',
    'fs.writeFileSync(records + "/env", Object.entries(process.env).map(([k, v]) => k + "=" + v).join("\\n"));',
    behavior.hang === true
      ? [
          'const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });',
          'fs.writeFileSync(records + "/pids", process.pid + "\\n" + child.pid);',
          "setTimeout(() => {}, 30000);",
        ].join("\n")
      : "",
    behavior.oversize === true
      ? 'process.stdout.write("x".repeat(300000));'
      : "",
    behavior.flood === true ? 'process.stderr.write("e".repeat(40000));' : "",
    behavior.hang === true || behavior.oversize === true
      ? ""
      : 'process.stdout.write(fs.readFileSync(records + "/stdout", "utf8"));',
    behavior.hang === true
      ? ""
      : `process.exitCode = ${String(behavior.exit ?? 0)};`,
    "",
  ].join("\n");

const writePackage = async (
  folder: string,
  source: string,
  version = "1.7.0",
) => {
  await mkdir(join(folder, "bin"), { recursive: true });
  await writeFile(
    join(folder, "package.json"),
    JSON.stringify({ bin: { skills: "bin/cli.js" }, name: "skills", version }),
  );
  await writeFile(join(folder, "bin/cli.js"), source);
  // The package check refuses anything a group or other can write, whatever the umask.
  await chmod(folder, 0o755);
  await chmod(join(folder, "bin"), 0o755);
  await chmod(join(folder, "package.json"), 0o644);
  await chmod(join(folder, "bin/cli.js"), 0o755);
};

/** A provisioned folder (`cli`, 0700) holding the fake pinned CLI, and an empty home. */
const fixture = async (behavior: Behavior): Promise<Fixture> => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "maia-skills-list-")),
  );
  roots.push(root);
  const install = join(root, "install");
  const cli = join(install, "node_modules/skills");
  const nodeRoot = join(install, "node_modules/@maiaos/node");
  const fromUrl = pathToFileURL(join(nodeRoot, "main.mjs")).href;
  const state = join(root, "state");
  const records = join(root, "records");
  const home = join(root, "home");
  await Promise.all(
    [records, home, state].map((path) => mkdir(path, { recursive: true })),
  );
  await writeFile(join(records, "stdout"), behavior.stdout ?? "[]");
  await writePackage(cli, fakeCli(records, behavior));
  await mkdir(nodeRoot, { recursive: true });
  await writeFile(join(nodeRoot, "main.mjs"), "");
  await writeFile(
    join(nodeRoot, "package.json"),
    JSON.stringify({ name: "@maiaos/node", version: "1.0.0" }),
  );
  await Promise.all(
    [
      install,
      join(install, "node_modules"),
      join(install, "node_modules/@maiaos"),
      nodeRoot,
    ].map((path) => chmod(path, 0o755)),
  );
  await chmod(join(nodeRoot, "main.mjs"), 0o644);
  await chmod(join(nodeRoot, "package.json"), 0o644);
  return { cli, fromUrl, home, records, root, state };
};

const environmentOf = (fakes: Fixture, home = fakes.home) => ({
  ["AWS_SECRET_ACCESS_KEY"]: "ambient-aws",
  ["GITHUB_TOKEN"]: "ambient-github",
  ["HOME"]: home,
  ["MAIA_SESSION_CREDENTIAL"]: "ambient-session",
  ["NODE_OPTIONS"]: "--require=/ambient.js",
  ["NODE_PATH"]: "/ambient/node_modules",
  ["npm_config_registry"]: "http://ambient.example",
  ["NPM_TOKEN"]: "ambient-npm",
  ["PATH"]: "/usr/bin:/bin",
  ["SSH_AUTH_SOCK"]: "/ambient/agent.sock",
  ["USER"]: "person",
  ["XDG_STATE_HOME"]: join(fakes.home, ".state"),
});

const reader = (
  fakes: Fixture,
  options: {
    readonly home?: string;
    /** Replaces the file system the reader resolves folders with. */
    readonly layer?: Layer.Layer<
      FileSystem.FileSystem | SecureRandom.SecureRandom
    >;
    readonly manager?: ProcessResourceManagerService;
    readonly platform?: NodeJS.Platform;
    readonly timeout?: Duration.Input;
    readonly warmUpTimeout?: Duration.Input;
  } = {},
) =>
  makeSkillsListService({
    environment: environmentOf(fakes, options.home),
    fromUrl: fakes.fromUrl,
    manager: options.manager ?? makeSkillsTestManager(),
    platform: options.platform ?? "linux",
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
    ...(options.warmUpTimeout === undefined
      ? {}
      : { warmUpTimeout: options.warmUpTimeout }),
  }).pipe(Effect.provide(options.layer ?? platform));

const record = (fakes: Fixture, name: string) =>
  Effect.tryPromise(() => readFile(join(fakes.records, name), "utf8"));

const skillFolders = async (home: string, paths: readonly string[]) => {
  await Promise.all(
    paths.map((path) => mkdir(join(home, path), { recursive: true })),
  );
};

const listing = (entries: readonly { agents: string[]; path: string }[]) =>
  JSON.stringify(
    entries.map((entry) => ({ ...entry, name: "x", scope: "global" })),
  );

/** Creates Skill folders under the fixture home and makes the fake CLI list them for `agents`. */
const withListing = (
  fakes: Fixture,
  names: readonly string[],
  agents: string[] = ["Claude Code"],
) =>
  Effect.promise(async () => {
    await skillFolders(fakes.home, names);
    await writeFile(
      join(fakes.records, "stdout"),
      listing(names.map((name) => ({ agents, path: join(fakes.home, name) }))),
    );
  });

const unavailable = (reason: string) => ({ reason, status: "unavailable" });

const NOTHING_LEFT = {
  active: 0,
  cleanupUnknownTrees: 0,
  trackedTrees: 0,
} as const;

/** What the manager reports about the trees it ran: the ones it still owns and any it could not confirm gone. */
const managerReport = (manager: ProcessResourceManagerService) =>
  Effect.gen(function* () {
    const active = yield* manager.activeCount;
    const health = yield* manager.health;
    return {
      active,
      cleanupUnknownTrees: health.cleanupUnknownTrees,
      trackedTrees: health.supervision.trackedTrees,
    };
  }).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("25 millis"),
      times: 200,
      until: (report) => report.active === 0 && report.trackedTrees === 0,
    }),
  );

/** A package check that hangs on its first file-system call, and what interrupted it. */
const hungFirstCheck = (fakes: Fixture) => {
  const seen = { calls: 0, checks: 0, interrupted: false };
  const entry = fileURLToPath(fakes.fromUrl);
  const layer = Layer.effect(
    FileSystem.FileSystem,
    FileSystem.FileSystem.use((real) =>
      Effect.succeed({
        ...real,
        realPath: (path: string) => {
          seen.calls += 1;
          if (path === entry) seen.checks += 1;
          return seen.calls === 1
            ? Effect.sleep("1 hour").pipe(
                Effect.onInterrupt(() =>
                  Effect.sync(() => {
                    seen.interrupted = true;
                  }),
                ),
                Effect.andThen(real.realPath(path)),
              )
            : real.realPath(path);
        },
      }),
    ),
  ).pipe(Layer.provide(platform));
  return { layer: Layer.mergeAll(platform, layer), seen };
};

describe("pinned skills CLI listing", () => {
  it.effect(
    "reads the pinned 1.7.0 output of four Skills and one unmatched",
    () =>
      Effect.gen(function* () {
        const fakes = yield* Effect.promise(() => fixture({}));
        yield* Effect.promise(async () => {
          await skillFolders(fakes.home, [
            ".agents/skills/gamma",
            ".claude/skills/alpha",
            ".codex/skills/beta",
            ".cursor/skills/delta",
            ".unmatched/skills/epsilon",
          ]);
          await writeFile(
            join(fakes.records, "stdout"),
            PINNED_SKILLS_LIST_OUTPUT(fakes.home),
          );
        });
        const service = yield* reader(fakes);
        expect(yield* service.list()).toEqual({
          folders: [
            { harness: "codex-cli", path: "~/.agents/skills" },
            { harness: "claude-code", path: "~/.claude/skills" },
            { harness: "codex-cli", path: "~/.codex/skills" },
          ],
          status: "ok",
        });
      }),
  );

  it.effect(
    "runs the package file with the Node's runtime, from the real home, with an allowlisted environment",
    () =>
      Effect.gen(function* () {
        const fakes = yield* Effect.promise(() => fixture({}));
        const service = yield* reader(fakes);
        yield* service.list();
        expect((yield* record(fakes, "argv")).split("\n")).toEqual([
          "list",
          "-g",
          "--json",
        ]);
        expect(yield* record(fakes, "cwd")).toBe(fakes.home);
        const keys = (yield* record(fakes, "env"))
          .split("\n")
          .map((line) => line.slice(0, line.indexOf("=")));
        expect(passedVariables(keys)).toEqual([
          "DISABLE_TELEMETRY",
          "DO_NOT_TRACK",
          "HOME",
          "NODE_DISABLE_COMPILE_CACHE",
          "PATH",
          "USER",
          "XDG_STATE_HOME",
        ]);
      }),
  );

  it.effect(
    "keeps a hostile NODE_PATH, NODE_OPTIONS and token out of the child",
    () =>
      Effect.gen(function* () {
        const fakes = yield* Effect.promise(() => fixture({}));
        const service = yield* reader(fakes);
        yield* service.list();
        const text = yield* record(fakes, "env");
        expect(text).not.toMatch(/NODE_PATH|NODE_OPTIONS|ambient|npm_config/u);
      }),
  );

  it.effect(
    "shows folders under a symlinked HOME relative to the real home",
    () =>
      Effect.gen(function* () {
        const fakes = yield* Effect.promise(() => fixture({}));
        const link = join(fakes.root, "home-link");
        yield* Effect.promise(async () => {
          await symlink(fakes.home, link);
          await skillFolders(fakes.home, [".claude/skills/a"]);
          await writeFile(
            join(fakes.records, "stdout"),
            listing([
              {
                agents: ["Claude Code"],
                path: join(link, ".claude/skills/a"),
              },
            ]),
          );
        });
        const service = yield* reader(fakes, { home: link });
        expect(yield* service.list()).toEqual({
          folders: [{ harness: "claude-code", path: "~/.claude/skills" }],
          status: "ok",
        });
      }),
  );

  it.effect.each([
    [
      "names the shared folder the helper refuses",
      new SharedReadDenialError("/var/tmp"),
      {
        folder: "/var/tmp",
        reason: "read_denial_shared_ancestor",
        status: "unavailable",
      },
    ],
    [
      "keeps the shared-folder reason when the helper names no folder",
      new SharedReadDenialError(""),
      { reason: "read_denial_shared_ancestor", status: "unavailable" },
    ],
    [
      "reads any other launch refusal as failed",
      makeNodeRuntimeError("transport_failed", "refused"),
      { reason: "failed", status: "unavailable" },
    ],
  ] as const)("%s", ([, refusal, expected]) =>
    Effect.gen(function* () {
      const fakes = yield* Effect.promise(() => fixture({}));
      const service = yield* reader(fakes, {
        manager: makeSkillsTestManager({ refusal }),
      });
      expect(yield* service.list()).toEqual(expected);
    }),
  );

  it.live(
    "ends a slow folder pass at the one deadline",
    () =>
      Effect.gen(function* () {
        const fakes = yield* Effect.promise(() => fixture({}));
        yield* withListing(fakes, [".claude/skills/a"]);
        // The listed Skill folder is slow; the home and the package resolve at once.
        const slow = Layer.effect(
          FileSystem.FileSystem,
          FileSystem.FileSystem.use((real) =>
            Effect.succeed({
              ...real,
              realPath: (path: string) =>
                path.includes("/.claude/")
                  ? Effect.sleep("5 seconds").pipe(
                      Effect.andThen(real.realPath(path)),
                    )
                  : real.realPath(path),
            }),
          ),
        ).pipe(Layer.provide(platform));
        const service = yield* reader(fakes, {
          layer: Layer.mergeAll(platform, slow),
          timeout: Duration.seconds(2),
        });
        expect(yield* service.list()).toEqual(unavailable("timeout"));
      }),
    10_000,
  );

  it.effect.each([
    ["Claude Code", 9, "output_too_large"],
    ["Codex", 9, "output_too_large"],
    ["Claude Code", 8, undefined],
  ] as const)(
    "reads %s with %s distinct folders as %s",
    ([agent, count, reason]) =>
      Effect.gen(function* () {
        const fakes = yield* Effect.promise(() => fixture({}));
        const names = Array.from({ length: count }, (_unused, index) =>
          join(".agents", `group-${String(index)}`, "x"),
        );
        yield* withListing(fakes, names, [agent]);
        const service = yield* reader(fakes);
        const reading = yield* service.list();
        expect(reading.status).toBe(
          reason === undefined ? "ok" : "unavailable",
        );
        if (reason !== undefined) expect(reading).toEqual(unavailable(reason));
      }),
  );

  it.effect("keeps both harnesses' full 8 folders", () =>
    Effect.gen(function* () {
      const fakes = yield* Effect.promise(() => fixture({}));
      const names = Array.from({ length: 8 }, (_unused, index) =>
        join(".agents", `group-${String(index)}`, "x"),
      );
      yield* withListing(fakes, names, ["Claude Code", "Codex"]);
      const service = yield* reader(fakes);
      const reading = yield* service.list();
      expect(reading.status === "ok" ? reading.folders : []).toHaveLength(16);
    }),
  );

  it.effect("drops a folder whose shown path passes 512 characters", () =>
    Effect.gen(function* () {
      const fakes = yield* Effect.promise(() => fixture({}));
      const long = join(
        ".claude/skills",
        "d".repeat(100),
        "e".repeat(100),
        "f".repeat(100),
        "g".repeat(100),
        "h".repeat(100),
        "i".repeat(30),
      );
      yield* Effect.promise(async () => {
        await skillFolders(fakes.home, [long, ".claude/skills/short"]);
        await writeFile(
          join(fakes.records, "stdout"),
          listing(
            [long, ".claude/skills/short"].map((name) => ({
              agents: ["Claude Code"],
              path: join(fakes.home, name),
            })),
          ),
        );
      });
      const service = yield* reader(fakes);
      expect(yield* service.list()).toEqual({
        folders: [{ harness: "claude-code", path: "~/.claude/skills" }],
        status: "ok",
      });
    }),
  );

  it.live(
    "keeps one package check running past a deadline that cut a read short, and starts no second",
    () =>
      Effect.gen(function* () {
        const fakes = yield* Effect.promise(() => fixture({}));
        yield* withListing(fakes, [".claude/skills/a"]);
        // The service's own package check stalls once in its first call; reads
        // after the deadline wait for that same check, never a parallel one.
        const calls = { checks: 0, count: 0 };
        const entry = fileURLToPath(fakes.fromUrl);
        const stalls = Layer.effect(
          FileSystem.FileSystem,
          FileSystem.FileSystem.use((real) =>
            Effect.succeed({
              ...real,
              realPath: (path: string) => {
                calls.count += 1;
                if (path === entry) calls.checks += 1;
                return calls.count === 1
                  ? Effect.sleep("4 seconds").pipe(
                      Effect.andThen(real.realPath(path)),
                    )
                  : real.realPath(path);
              },
            }),
          ),
        ).pipe(Layer.provide(platform));
        const service = yield* reader(fakes, {
          layer: Layer.mergeAll(platform, stalls),
          timeout: Duration.millis(3500),
        });
        // Let the background warm-up take its place before the first read.
        yield* Effect.sleep("200 millis");
        expect(yield* service.list()).toEqual(unavailable("timeout"));
        expect((yield* service.list()).status).toBe("ok");
        expect((yield* service.list()).status).toBe("ok");
        expect(calls.checks).toBe(1);
      }),
    20_000,
  );

  it.live(
    "gives up a hung warm-up at its deadline, and the next read checks again and lists",
    () =>
      Effect.gen(function* () {
        const fakes = yield* Effect.promise(() => fixture({}));
        yield* withListing(fakes, [".claude/skills/a"]);
        const { layer, seen } = hungFirstCheck(fakes);
        const service = yield* reader(fakes, {
          layer,
          warmUpTimeout: Duration.millis(300),
        });
        yield* Effect.sleep("800 millis");
        expect(seen.interrupted).toBe(true);
        expect((yield* service.list()).status).toBe("ok");
        expect(seen.checks).toBe(2);
      }),
    20_000,
  );

  it.live("closing the scope interrupts a pending warm-up", () =>
    Effect.gen(function* () {
      const fakes = yield* Effect.promise(() => fixture({}));
      const { layer, seen } = hungFirstCheck(fakes);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* reader(fakes, { layer });
          yield* Effect.sleep("200 millis");
          expect(seen.interrupted).toBe(false);
        }),
      );
      yield* Effect.sleep("200 millis");
      expect(seen.interrupted).toBe(true);
    }),
  );

  it.effect(
    "never keeps a refusal: the next read after the files are fixed lists them",
    () =>
      Effect.gen(function* () {
        const fakes = yield* Effect.promise(() => fixture({}));
        yield* withListing(fakes, [".claude/skills/a"]);
        const entry = join(fakes.cli, "bin/cli.js");
        yield* Effect.promise(() => chmod(entry, 0o666));
        // The warm-up refuses the install, and the first read does too.
        const service = yield* reader(fakes);
        expect(yield* service.list()).toEqual(unavailable("failed"));
        expect(yield* service.list()).toEqual(unavailable("failed"));
        yield* Effect.promise(() => chmod(entry, 0o644));
        expect((yield* service.list()).status).toBe("ok");
      }),
  );

  it.effect("drops entries that escape the home by name or by symlink", () =>
    Effect.gen(function* () {
      const fakes = yield* Effect.promise(() => fixture({}));
      const outside = join(fakes.root, "outside");
      yield* Effect.promise(async () => {
        await skillFolders(fakes.home, [".claude/skills/inside"]);
        await mkdir(outside, { recursive: true });
        await symlink(outside, join(fakes.home, ".claude/skills/linked"));
        await symlink(outside, join(fakes.home, ".codex"));
        await writeFile(
          join(fakes.records, "stdout"),
          listing([
            {
              agents: ["Claude Code"],
              path: join(fakes.home, ".claude/skills/inside"),
            },
            {
              agents: ["Claude Code"],
              path: join(fakes.home, ".claude/skills/linked"),
            },
            { agents: ["Codex"], path: join(fakes.home, ".codex/x") },
            { agents: ["Codex"], path: outside },
            { agents: ["Codex"], path: "relative/skills/x" },
          ]),
        );
      });
      const service = yield* reader(fakes);
      expect(yield* service.list()).toEqual({
        folders: [{ harness: "claude-code", path: "~/.claude/skills" }],
        status: "ok",
      });
    }),
  );

  it.effect.each([
    ["malformed output", { stdout: "not json" }, "invalid_output"],
    ["output of the wrong shape", { stdout: '{"path":"x"}' }, "invalid_output"],
    ["a failing exit", { exit: 1 }, "failed"],
    ["output over the cap", { oversize: true }, "output_too_large"],
  ] as const)("reads %s as unavailable", ([, behavior, reason]) =>
    Effect.gen(function* () {
      const fakes = yield* Effect.promise(() => fixture(behavior));
      const service = yield* reader(fakes);
      expect(yield* service.list()).toEqual(unavailable(reason));
    }),
  );

  it.live(
    "stops a hanging CLI at the deadline and leaves no process behind",
    () =>
      Effect.gen(function* () {
        const fakes = yield* Effect.promise(() => fixture({ hang: true }));
        const spawns = { count: 0 };
        const manager = makeSkillsTestManager({ spawns });
        const service = yield* reader(fakes, {
          manager,
          timeout: Duration.seconds(2),
        });
        expect(yield* service.list()).toEqual(unavailable("timeout"));
        expect(spawns.count).toBe(1);
        expect(yield* managerReport(manager)).toEqual(NOTHING_LEFT);
      }),
    20_000,
  );

  it.effect("reads a missing package as failed", () =>
    Effect.gen(function* () {
      const fakes = yield* Effect.promise(() => fixture({}));
      yield* Effect.promise(() => rm(fakes.cli, { recursive: true }));
      const service = yield* reader(fakes);
      expect(yield* service.list()).toEqual(unavailable("failed"));
    }),
  );

  it.effect(
    "refuses a package file that changed after the service started, and runs nothing",
    () =>
      Effect.gen(function* () {
        const fakes = yield* Effect.promise(() => fixture({}));
        const service = yield* reader(fakes);
        // The first read inspects the package; a later change must still refuse the start.
        yield* withListing(fakes, [".claude/skills/a"]);
        expect((yield* service.list()).status).toBe("ok");
        yield* Effect.promise(() =>
          writeFile(join(fakes.cli, "bin/cli.js"), "process.exit(0);\n"),
        );
        const records = yield* Effect.promise(() => readdir(fakes.records));
        expect(yield* service.list()).toEqual(unavailable("failed"));
        expect(yield* Effect.promise(() => readdir(fakes.records))).toEqual(
          records,
        );
      }),
  );

  it.effect("reads the scope as unsupported off Linux and runs nothing", () =>
    Effect.gen(function* () {
      const fakes = yield* Effect.promise(() => fixture({}));
      const readings = yield* Effect.forEach(
        ["darwin", "win32"] as const,
        (name) =>
          reader(fakes, { platform: name }).pipe(
            Effect.flatMap((service) => service.list()),
          ),
      );
      expect(readings).toEqual([
        unavailable("unsupported"),
        unavailable("unsupported"),
      ]);
      expect(yield* Effect.promise(() => readdir(fakes.records))).toEqual([
        "stdout",
      ]);
    }),
  );

  it.effect("reads a standard-error flood as too large, never as ok", () =>
    Effect.gen(function* () {
      const fakes = yield* Effect.promise(() => fixture({ flood: true }));
      const service = yield* reader(fakes);
      expect(yield* service.list()).toEqual(unavailable("output_too_large"));
    }),
  );

  it.effect(
    "reads an unknown cleanup as failed, even after a clean exit, and starts the CLI no more",
    () =>
      Effect.gen(function* () {
        const fakes = yield* Effect.promise(() => fixture({}));
        const spawns = { count: 0 };
        const service = yield* reader(fakes, {
          manager: makeSkillsTestManager({ spawns, unknownCleanup: true }),
        });
        expect(yield* service.list()).toEqual(unavailable("failed"));
        expect(yield* service.list()).toEqual(unavailable("failed"));
        expect(spawns.count).toBe(1);
      }),
  );

  it.live(
    "leaves no process behind when the caller cancels",
    () =>
      Effect.gen(function* () {
        const fakes = yield* Effect.promise(() => fixture({ hang: true }));
        const manager = makeSkillsTestManager();
        const service = yield* reader(fakes, {
          manager,
          timeout: Duration.seconds(30),
        });
        const fiber = yield* Effect.forkChild(service.list());
        // The fake writes its pids once it runs; a missing file fails the retry.
        const started = yield* record(fakes, "pids").pipe(
          Effect.retry({ schedule: Schedule.spaced("25 millis"), times: 400 }),
        );
        expect(started.split("\n")).toHaveLength(2);
        expect(yield* manager.activeCount).toBe(1);
        yield* Fiber.interrupt(fiber);
        expect(yield* managerReport(manager)).toEqual(NOTHING_LEFT);
      }),
    20_000,
  );

  it.effect("runs the real bundled package when nothing replaces it", () =>
    Effect.gen(function* () {
      const fakes = yield* Effect.promise(() => fixture({}));
      yield* Effect.promise(async () => {
        const folder = join(fakes.home, ".claude/skills/alpha");
        await mkdir(folder, { recursive: true });
        await writeFile(
          join(folder, "SKILL.md"),
          "---\nname: alpha\ndescription: A test Skill.\n---\nBody\n",
        );
      });
      const service = yield* makeSkillsListService({
        environment: environmentOf(fakes),
        manager: makeSkillsTestManager(),
        platform: "linux",
      }).pipe(Effect.provide(platform));
      expect(yield* service.list()).toEqual({
        folders: [{ harness: "claude-code", path: "~/.claude/skills" }],
        status: "ok",
      });
    }),
  );
});

/** Offline: a Project plants its own `skills` package and bin. */
describe("planted repository files", () => {
  plain(
    "a Project's skills package never runs; Maia runs its own copy",
    async () => {
      const fakes = await fixture({});
      const project = join(fakes.root, "project");
      const marker = join(fakes.records, "planted");
      const planted = `#!/usr/bin/env node\nrequire("node:fs").writeFileSync(${JSON.stringify(marker)}, "x");\nprocess.stdout.write("[]");\n`;
      await writePackage(join(project, "node_modules/skills"), planted);
      await mkdir(join(project, "node_modules/.bin"));
      await symlink(
        "../skills/bin/cli.js",
        join(project, "node_modules/.bin/skills"),
      );
      const listed = await Effect.runPromise(
        Effect.scoped(
          makeSkillsListService({
            environment: {
              ...environmentOf(fakes),
              ["PATH"]: `${join(project, "node_modules/.bin")}:/usr/bin:/bin`,
            },
            manager: makeSkillsTestManager(),
            platform: "linux",
          }).pipe(
            Effect.provide(platform),
            Effect.flatMap((service) => service.list()),
          ),
        ),
      );
      expect(listed).toEqual({
        folders: [],
        status: "ok",
      });
      expect(await readdir(fakes.records)).not.toContain("planted");
    },
  );
});
