import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { prepareWorkerMcp } from "../../harness/worker-mcp/index.js";
import {
  currentManifest,
  type HostFacts,
  type InstallPlan,
  MANAGED_HEADER,
  planInstall,
  planRollback,
  renderActivateScript,
  renderUploadScript,
  unreadableManifest,
} from "../host/index.js";
import { supportedFacts } from "../testing/facts.js";
import {
  guardDatabase,
  makeTestHome,
  removeTestHome,
  runLocal,
  type TestHome,
} from "../testing/host.js";

import { hashFile, readAgentPackage } from "./artifacts.js";
import { NodeDrain } from "./drain.js";
import { RemoteInstallError } from "./error.js";
import {
  activateRelease,
  applyWithRollback,
  pruneReleases,
  uploadRelease,
  verifyRelease,
} from "./install.js";
import { rollbackRemoteNode, uninstallRemoteNode } from "./lifecycle.js";
import { pauseUpdates, resumeUpdates } from "./pause.js";
import {
  awaitSessionsBack,
  NodeHealth,
  probeHost,
  type ReadyReport,
  runStep,
  uploadFile,
  withInstallLock,
} from "./steps.js";

vi.setConfig({ testTimeout: 60_000 });

const BIN = fileURLToPath(new URL("../../../dist/bin/", import.meta.url));
const BUNDLE = join(BIN, "maia-node.mjs");
const CLI = fileURLToPath(
  new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const PROFILE = "dev-test";
const UNIT = "maia-node-dev-test.service";
const ROOT = { kind: "home", segments: [".maia"] } as const;

let home: TestHome;
let helperA: string;
let helperB: string;
let helperC: string;
let helperD: string;
let maiaVersion: string;

beforeAll(async () => {
  home = await makeTestHome();
  helperA = join(home.home, "helper-a");
  helperB = join(home.home, "helper-b");
  helperC = join(home.home, "helper-c");
  helperD = join(home.home, "helper-d");
  await writeFile(helperD, "helper release D\n");
  await writeFile(helperA, "helper release A\n");
  await writeFile(helperB, "helper release B\n");
  await writeFile(helperC, "helper release C\n");
  const manifest = await readFile(join(BIN, "maia-node.release.json"), "utf8");
  maiaVersion = /"version": "([^"]+)"/u.exec(manifest)?.[1] ?? "";
});

afterAll(async () => {
  await removeTestHome(home);
});

const run = <TValue, TError>(
  effect: Parameters<typeof runLocal<TValue, TError>>[1],
): Promise<TValue> => runLocal(home, effect);

/** Runs with extra variables for the fake systemctl. */
const runWith = <TValue, TError>(
  environment: Readonly<Record<string, string>>,
  effect: Parameters<typeof runLocal<TValue, TError>>[1],
): Promise<TValue> =>
  runLocal(
    { ...home, environment: { ...home.environment, ...environment } },
    effect,
  );

const rootPath = () => join(home.home, ".maia");

/** A kill-switch flag file that never exists. */
const NEVER_PAUSED = () => join(home.home, "never-paused");

const SYMBOLIC_LINK =
  "A path Maia manages is a symbolic link; Maia never follows one.";

/**
 * A PATH as worker MCP pins it: every entry resolved through its links.
 * macOS reaches /tmp through one, and a merged-usr Linux (Ubuntu) makes /bin a
 * link to /usr/bin.
 */
const canonicalPathList = async (list: string): Promise<string> => {
  const entries = await Promise.all(
    list.split(":").map((entry) => realpath(entry)),
  );
  return entries.join(":");
};

const artifactsWith = (helper: string, cli = CLI) =>
  Effect.all({
    agent: readAgentPackage(BUNDLE),
    bundle: hashFile(BUNDLE),
    cli: hashFile(cli),
    helper: hashFile(helper),
    main: hashFile(join(BIN, "maia-node-main.mjs")),
    runtime: hashFile(process.execPath),
  }).pipe(Effect.map((files) => ({ ...files, maiaVersion })));

/** The release the `current` link names: the one the service runs. */
const linkedRelease = async (): Promise<string> => {
  const target = await readlink(join(rootPath(), "current"));
  return target.replace(/^versions\//u, "");
};

/** The probe's view of the temporary root, on the recorded Linux host. */
const factsNow = () =>
  probeHost({ profile: PROFILE, root: ROOT }).pipe(
    Effect.map((local): HostFacts =>
      supportedFacts({
        home: local.home,
        root: local.root,
        rootState: local.rootState,
        runtimes: local.runtimes,
        ...(local.current === undefined ? {} : { current: local.current }),
        unit: local.unit,
        versions: local.versions,
        ...(local.manifest === undefined ? {} : { manifest: local.manifest }),
      }),
    ),
  );

const planFor = (helper: string, cli?: string) =>
  Effect.gen(function* () {
    const outcome = planInstall({
      artifacts: yield* artifactsWith(helper, cli),
      facts: yield* factsNow(),
      request: { host: "local", keepReleases: 2, profile: PROFILE },
    });
    return outcome._tag === "Ready"
      ? outcome.plan
      : yield* Effect.die(new Error(JSON.stringify(outcome.blockers)));
  });

const lockOf = (plan: InstallPlan) => ({ ...plan.lock, root: plan.root });

const stageAndActivate = (plan: InstallPlan) =>
  withInstallLock(lockOf(plan), (nonce) =>
    uploadRelease(plan, nonce).pipe(
      Effect.andThen(verifyRelease(plan, nonce)),
      Effect.andThen(activateRelease(plan, nonce)),
    ),
  );

/** The whole install under one lock, as installRemoteNode runs it. */
const installAndPrune = (plan: InstallPlan) =>
  withInstallLock(lockOf(plan), (nonce) =>
    uploadRelease(plan, nonce).pipe(
      Effect.andThen(verifyRelease(plan, nonce)),
      Effect.andThen(activateRelease(plan, nonce)),
      Effect.andThen(Effect.promise(readManifest)),
      Effect.flatMap((active: unknown) =>
        pruneReleases(plan, nonce).pipe(
          Effect.map((pruned) => ({ active, pruned })),
        ),
      ),
    ),
  );

const readManifest = async (): Promise<unknown> =>
  JSON.parse(await readFile(join(rootPath(), "install.json"), "utf8"));

/** A tampered upload of `plan`'s helper, under the plan's own lock. */
const uploadTampered = (plan: InstallPlan, source: string) => {
  const file = plan.release.files[2];
  if (file === undefined) throw new TypeError("missing helper");
  return withInstallLock(lockOf(plan), (nonce) =>
    uploadFile(
      "Upload tampered",
      renderUploadScript({
        file,
        id: plan.release.id,
        kind: "versions",
        nonce,
        root: plan.root,
      }),
      source,
    ),
  ).pipe(Effect.flip);
};

const LOCK_DIRECTORY = ".install-lock";

type HealthScript = {
  /** The release that never becomes ready. */
  readonly bad?: string;
  /** The home of the host the script judges; the suite's own by default. */
  readonly base?: string;
  /** What each readiness check saw: the release the launcher names, and the lock. */
  readonly checks: { intruder?: string; locked: boolean; names: string }[];
  /** The Session that does not come back. */
  readonly lost?: string;
  /** The lost Session stays lost after the rollback. */
  readonly lostAgain?: boolean;
  /** Reads that show every Session recovering first. */
  readonly recoveringReads?: number;
  readonly sessions?: readonly string[];
  /** The release ready but unsafe across a reboot. */
  readonly unsafe?: string;
};

const notHealthy = (message: string) =>
  new RemoteInstallError({ code: "not_ready", message });

/** The release whose entry script `current/launch` reaches, and that script answering `version`. */
const answeringRelease = async (root: string): Promise<string> => {
  const launch = join(root, "current", "launch");
  const text = await readFile(launch, "utf8");
  await execute(launch, ["--json", "version"]);
  return /\/versions\/([^/\s']+)\//u.exec(text)?.[1] ?? "none";
};

/**
 * Health decided from the Node the entry point starts: a Node is ready when
 * `current/launch` answers `version` and runs a release other than `bad`. It
 * records whether the install lock stood, and whether a second install could
 * take it.
 */
const scriptedHealth = (script: HealthScript) => {
  const sessionChecks: string[] = [];
  const reads: string[] = [];
  const settling = (launcher: string, before: readonly string[]) =>
    awaitSessionsBack(launcher, before, () =>
      Effect.sync(() => {
        reads.push("read");
        const state =
          reads.length <= (script.recoveringReads ?? 0) ? "recovering" : "idle";
        return new Map(before.map((id) => [id, state] as const));
      }),
    );
  return {
    awaitReady: () =>
      Effect.gen(function* () {
        const root = join(script.base ?? home.home, ".maia");
        const names = yield* Effect.tryPromise({
          catch: () => notHealthy("The release's Node does not answer."),
          try: () => answeringRelease(root),
        });
        const locked = (yield* Effect.promise(() => readdir(root))).includes(
          LOCK_DIRECTORY,
        );
        const intruder = yield* withInstallLock(
          { root },
          () => Effect.void,
        ).pipe(
          Effect.match({
            onFailure: (error) => error.detail ?? error.message,
            onSuccess: () => "took the lock",
          }),
        );
        script.checks.push({ intruder, locked, names });
        if (names === script.unsafe) {
          return yield* Effect.fail(
            new RemoteInstallError({
              code: "reboot_unsafe",
              message: "The Node runs but would not survive a reboot.",
              remedy: "Enable linger.",
            }),
          );
        }
        return names === script.bad
          ? yield* Effect.fail(notHealthy("The new release is not ready."))
          : ({} as ReadyReport);
      }),
    awaitSessions: (launcher: string, before: readonly string[]) =>
      script.recoveringReads === undefined
        ? Effect.suspend(() => {
            sessionChecks.push("checked");
            return script.lost !== undefined &&
              before.includes(script.lost) &&
              (sessionChecks.length === 1 || script.lostAgain === true)
              ? Effect.fail(notHealthy(`${script.lost} is no longer alive`))
              : Effect.void;
          })
        : settling(launcher, before),
    listSessions: () =>
      Effect.succeed(
        new Map((script.sessions ?? []).map((id) => [id, "idle"] as const)),
      ),
  };
};

/** Provides the scripted health and no drain: the unit runs a stand-in release with no Node to drain. */
const withHealth =
  (script: HealthScript) =>
  <TValue, TError, TContext>(effect: Effect.Effect<TValue, TError, TContext>) =>
    effect.pipe(
      Effect.provideService(NodeHealth, scriptedHealth(script)),
      Effect.provideService(NodeDrain, () => Effect.void),
    );

const resetSystemctlLog = () => writeFile(join(home.home, "systemctl.log"), "");

const systemctlCalls = async () => {
  const log = await readFile(join(home.home, "systemctl.log"), "utf8");
  return log.split("\n").filter((line) => line.length > 0);
};

/** Runs a program with no inherited environment. */
const execute = promisify(execFile);

const sha256 = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

/**
 * An upgrade on a host of its own, so no earlier case can turn it into a
 * reinstall. `unsafe` makes the new release ready but unsafe across a reboot.
 */
const upgradeOnFreshHome = async (script: HealthScript, unsafe = false) => {
  const fresh = await makeTestHome();
  const linked = () => readlink(join(fresh.home, ".maia", "current"));
  try {
    return await runLocal(
      {
        ...fresh,
        environment: {
          ...fresh.environment,
          ["MAIA_FAKE_ACTIVE_STATE"]: "active",
        },
      },
      Effect.gen(function* () {
        yield* stageAndActivate(yield* planFor(helperA));
        const before = yield* Effect.promise(linked);
        const plan = yield* planFor(helperB);
        expect(plan.mode).toBe("upgrade");
        const result = yield* applyWithRollback(
          ROOT,
          plan,
          join(fresh.home, "never-paused"),
        ).pipe(
          withHealth({
            ...script,
            base: fresh.home,
            unsafe: unsafe ? plan.release.id : undefined,
          }),
          Effect.result,
        );
        return {
          after: yield* Effect.promise(linked),
          before,
          checks: script.checks,
          failure: result._tag === "Failure" ? result.failure : undefined,
          plan,
          result,
        };
      }),
    );
  } finally {
    await removeTestHome(fresh);
  }
};

describe("remote install steps on a local host", () => {
  let first: InstallPlan;

  it("keeps a failed first install resumable with a seed manifest", async () => {
    const plan = await run(planFor(helperA));
    const seed = {
      createdRoot: true,
      profile: PROFILE,
      releases: [],
      schema: "maia.remote-install/v1",
      unit: UNIT,
    };
    expect(plan.lock).toEqual({ seed });
    expect(await run(uploadTampered(plan, helperB))).toMatchObject({
      code: "step_failed",
    });
    expect(await readManifest()).toEqual(seed);
    const facts = await run(factsNow());
    expect(facts.rootState).toBe("maia");
    const again = await run(planFor(helperA));
    expect(again.mode).toBe("install");
    expect(again.lock).toEqual({ probedManifest: facts.manifest });
  });

  it("lists a release before moving it into place, so a failed commit leaves none unlisted", async () => {
    const plan = await run(planFor(helperA));
    const runtimeStaging = join(
      rootPath(),
      "runtime",
      `.staging-${plan.runtime.id}`,
    );
    const error = await run(
      withInstallLock(lockOf(plan), (nonce) =>
        uploadRelease(plan, nonce).pipe(
          Effect.andThen(
            Effect.promise(() => rm(runtimeStaging, { recursive: true })),
          ),
          Effect.andThen(verifyRelease(plan, nonce)),
        ),
      ).pipe(Effect.flip),
    );
    expect(error.detail).toBe("The release's staged upload is missing.");
    expect(await readdir(join(rootPath(), "versions"))).toContain(
      plan.release.id,
    );
    expect(await readManifest()).toEqual(plan.stagedManifest);
  });

  it("installs, verifies and starts a release, and records it", async () => {
    first = await run(planFor(helperA));
    expect(first.mode).toBe("install");
    await resetSystemctlLog();
    expect(await run(stageAndActivate(first))).toEqual({
      changed: true,
      restarted: true,
    });
    expect(await readManifest()).toEqual(first.activeManifest);
    expect(first.activeManifest).toEqual(first.manifest);
    const unit = await readFile(first.service.unitPath, "utf8");
    expect(unit.split("\n")[0]).toBe(MANAGED_HEADER);
    expect(unit).toContain(
      `ExecStart=${rootPath()}/current/launch --desktop --profile ${PROFILE}`,
    );
    expect(unit).not.toContain(first.release.id);
    expect(await linkedRelease()).toBe(first.release.id);
    expect(await readFile(first.service.launcherPath, "utf8")).not.toContain(
      first.release.id,
    );
    const entry = await lstat(join(first.release.directory, "launch"));
    expect(entry.mode & 0o777).toBe(0o700);
    const helper = await readFile(
      join(first.release.directory, "maia-process-host-linux-x64"),
    );
    expect(sha256(helper)).toBe(first.release.files[2]?.sha256);
    const runtime = await lstat(join(first.runtime.directory, "bin", "node"));
    expect(runtime.mode & 0o777).toBe(0o700);
    expect(
      await readdir(
        join(first.release.directory, "node_modules/@maiaos/agent"),
      ),
    ).toEqual(expect.arrayContaining(["README.md", "dist", "package.json"]));
    const launcher = join(first.release.directory, "bin", "maia");
    expect(first.release.cli.path).toBe(launcher);
    expect(
      sha256(await readFile(join(first.release.directory, "maia.mjs"))),
    ).toBe(first.release.cli.sha256);
    const launcherMode = await lstat(launcher);
    expect(launcherMode.mode & 0o777).toBe(0o700);
    expect(await readdir(join(first.release.directory, "bin"))).toEqual([
      "maia",
    ]);
    expect(await systemctlCalls()).toEqual([
      "--user daemon-reload",
      `--user is-enabled --quiet ${UNIT}`,
      `--user enable ${UNIT}`,
      `--user reset-failed ${UNIT}`,
      `--user restart ${UNIT}`,
    ]);
    expect(await readdir(rootPath())).not.toContain(".install-lock");
  });

  it("lets worker MCP launch the release's CLI from the unit's PATH alone", async () => {
    const launch = await readFile(
      join(first.release.directory, "launch"),
      "utf8",
    );
    const unitPath = /^export PATH='(.+)'$/mu.exec(launch)?.[1] ?? "";
    expect(unitPath.split(":")[0]).toBe(join(first.release.directory, "bin"));
    // An executor's interpreter ahead of the runtime, as nvm's or
    // ~/.local/bin's node is on a host: the CLI must not run on it.
    const executors = join(home.home, "executor-bin");
    await mkdir(executors, { mode: 0o700 });
    await writeFile(join(executors, "node"), "#!/bin/sh\nexit 70\n", {
      mode: 0o700,
    });
    const [releaseBin, ...rest] = unitPath.split(":");
    const path = [releaseBin, executors, ...rest].join(":");
    const worktree = join(home.home, "worktree");
    await mkdir(join(worktree, "tmp"), { recursive: true });
    const workerLaunch = await Effect.runPromise(
      prepareWorkerMcp({
        credential: {
          ["MAIA_NODE_ORIGIN"]: "http://127.0.0.1:41999",
          ["MAIA_SESSION_CREDENTIAL"]: "c".repeat(43),
        },
        environment: { ["PATH"]: path },
        temporaryDirectory: join(worktree, "tmp"),
        worktree,
      }),
    );
    expect(workerLaunch.args.slice(3)).toEqual([
      await canonicalPathList(path),
      await realpath(first.release.cli.path),
      "mcp",
      "--worker",
    ]);
    // The exact launch, asking the CLI its version instead of serving MCP.
    const version = await execute(
      workerLaunch.command,
      [...workerLaunch.args.slice(0, 5), "--json", "version"],
      { env: {} },
    );
    expect(JSON.parse(version.stdout)).toMatchObject({
      result: { name: "maia", version: maiaVersion },
    });
  });

  it("changes, uploads and restarts nothing on a second run", async () => {
    const again = await run(planFor(helperA));
    expect(again.mode).toBe("reinstall");
    expect(again.uploadBytes).toBe(0);
    await resetSystemctlLog();
    expect(await run(stageAndActivate(again))).toEqual({
      changed: false,
      restarted: false,
    });
    expect(await systemctlCalls()).toEqual([
      "--user daemon-reload",
      `--user is-enabled --quiet ${UNIT}`,
      `--user is-active --quiet ${UNIT}`,
    ]);
  });

  it("refuses an upload whose bytes do not match the plan", async () => {
    const plan = await run(planFor(helperB));
    const error = await run(uploadTampered(plan, helperA));
    expect(error).toMatchObject({ code: "step_failed" });
    expect(error.detail).toBe("An uploaded file does not match its SHA-256.");
    const staging = join(rootPath(), "versions", `.staging-${plan.release.id}`);
    expect(await readdir(staging)).toEqual([]);
  });

  it("never writes through a link planted where staging belongs", async () => {
    const plan = await run(planFor(helperB));
    const file = plan.release.files[2];
    if (file === undefined) throw new TypeError("missing helper");
    const staging = join(rootPath(), "versions", `.staging-${plan.release.id}`);
    const elsewhere = join(home.home, "elsewhere");
    await mkdir(elsewhere, { recursive: true });
    await rm(staging, { force: true, recursive: true });
    await symlink(elsewhere, staging);
    const error = await run(uploadTampered(plan, helperB));
    expect(error.detail).toBe(SYMBOLIC_LINK);
    expect(await readdir(elsewhere)).toEqual([]);
    await rm(staging);
  });

  it("upgrades with the previous release kept, then rolls back to it", async () => {
    const second = await run(planFor(helperB));
    expect(second.mode).toBe("upgrade");
    expect(second.runtime.upload).toBe(false);
    const { pruned } = await run(installAndPrune(second));
    expect(pruned).toEqual([]);
    const facts = await run(factsNow());
    const rollback = planRollback(facts);
    if (rollback._tag !== "Ready") throw new TypeError(rollback.message);
    expect(rollback.manifest.active).toBe(first.release.id);
    const intact = await guardDatabase(second.service.workingDirectory);
    await run(
      withInstallLock(
        { probedManifest: facts.manifest ?? "", root: second.root },
        (nonce) =>
          runStep(
            "Rollback",
            renderActivateScript({
              description: "rollback",
              manifest: rollback.manifest,
              nonce,
              root: second.root,
              service: rollback.service,
            }),
          ),
      ),
    );
    expect(await linkedRelease()).toBe(first.release.id);
    await intact();
  });

  it("rolls an upgrade back when the new release does not become ready", async () => {
    const before = await readFile(join(rootPath(), "install.json"), "utf8");
    const active = (JSON.parse(before) as { active: string }).active;
    const plan = await run(planFor(helperC));
    expect(plan.mode).toBe("upgrade");
    const failure = await runWith(
      { ["MAIA_FAKE_ACTIVE_STATE"]: "failed" },
      applyWithRollback(ROOT, plan, NEVER_PAUSED()).pipe(Effect.flip),
    );
    expect(failure.code).toBe("not_ready");
    expect(failure.detail).toContain("Automatic rollback also failed");
    expect(await linkedRelease()).toBe(active);
    expect(await readManifest()).toMatchObject({ active });
  });

  it("does not roll back a fresh install whose restart fails", async () => {
    const fresh = await makeTestHome();
    try {
      const failing = {
        ...fresh,
        environment: { ...fresh.environment, ["MAIA_FAKE_FAIL"]: "restart" },
      };
      const failure = await runLocal(
        failing,
        Effect.gen(function* () {
          const plan = yield* planFor(helperC);
          expect(plan.mode).toBe("install");
          return yield* Effect.flip(
            applyWithRollback(ROOT, plan, NEVER_PAUSED()),
          );
        }),
      );
      expect(failure.code).toBe("not_ready");
      expect(failure.detail ?? "").not.toContain("rollback");
    } finally {
      await removeTestHome(fresh);
    }
  });

  it("returns to a healthy previous release under the install lock when the new one is not ready", async () => {
    const before = (await readManifest()) as { active: string };
    const plan = await run(planFor(helperC));
    const script: HealthScript = { bad: plan.release.id, checks: [] };
    const failure = await run(
      applyWithRollback(ROOT, plan, NEVER_PAUSED()).pipe(
        withHealth(script),
        Effect.flip,
      ),
    );
    expect(failure.code).toBe("rolled_back");
    expect(await linkedRelease()).toBe(before.active);
    // The unit and the bridge still start the entry point the link names.
    expect(await readFile(plan.service.unitPath, "utf8")).toContain(
      `${rootPath()}/current/launch --desktop`,
    );
    const manifest = (await readManifest()) as Record<string, unknown>;
    expect(manifest.active).toBe(before.active);
    // The new release failed its check, then the old one passed it, each with the lock in place.
    const held =
      "Another install holds the install lock; remove it if no install is running.";
    expect(script.checks).toEqual([
      { intruder: held, locked: true, names: plan.release.id },
      { intruder: held, locked: true, names: before.active },
    ]);
    expect(await readdir(rootPath())).not.toContain(LOCK_DIRECTORY);
  });

  it("returns to a healthy previous release when a live Session does not come back", async () => {
    const before = (await readManifest()) as { active: string };
    const plan = await run(planFor(helperC));
    const script: HealthScript = {
      checks: [],
      lost: "session_gone",
      sessions: ["session_gone"],
    };
    const failure = await runWith(
      { ["MAIA_FAKE_ACTIVE_STATE"]: "active" },
      applyWithRollback(ROOT, plan, NEVER_PAUSED()).pipe(
        withHealth(script),
        Effect.flip,
      ),
    );
    expect(failure.code).toBe("rolled_back");
    expect(failure.detail).toContain("session_gone is no longer alive");
    expect(failure.detail?.match(/session_gone/gu)).toHaveLength(1);
    expect(failure.remedy).toBeUndefined();
    expect(await linkedRelease()).toBe(before.active);
    expect(await readManifest()).toMatchObject({ active: before.active });
    expect(script.checks.map((check) => check.names)).toEqual([
      plan.release.id,
      before.active,
    ]);
  });

  it("names a Session that is still missing after a rollback", async () => {
    const { after, before, failure } = await upgradeOnFreshHome({
      checks: [],
      lost: "session_gone",
      lostAgain: true,
      sessions: ["session_gone"],
    });
    expect(failure?.code).toBe("rolled_back");
    expect(
      failure?.detail?.match(/session_gone is no longer alive/gu),
    ).toHaveLength(2);
    expect(failure?.remedy).toContain("maia session resume");
    expect(after).toBe(before);
  });

  it("keeps the new release while a live Session is still recovering", async () => {
    const { after, checks, plan, result } = await upgradeOnFreshHome({
      checks: [],
      recoveringReads: 2,
      sessions: ["session_slow"],
    });
    expect(result._tag).toBe("Success");
    expect(after).toBe(`versions/${plan.release.id}`);
    expect(checks.map((check) => check.names)).toEqual([plan.release.id]);
  });

  it("keeps a release that would not survive a reboot when every Session is back", async () => {
    const { after, failure, plan } = await upgradeOnFreshHome(
      { checks: [], sessions: ["session_kept"] },
      true,
    );
    expect(failure?.code).toBe("reboot_unsafe");
    expect(failure?.remedy).not.toMatch(/rollback/iu);
    expect(after).toBe(`versions/${plan.release.id}`);
  });

  it("rolls back a lost Session even when the release would also not survive a reboot", async () => {
    const { after, before, failure } = await upgradeOnFreshHome(
      { checks: [], lost: "session_gone", sessions: ["session_gone"] },
      true,
    );
    expect(failure?.code).toBe("rolled_back");
    expect(after).toBe(before);
  });

  it("stops an upgrade before the swap when the running Node cannot be drained", async () => {
    const before = await linkedRelease();
    const plan = await run(planFor(helperC));
    expect(plan.mode).toBe("upgrade");
    await resetSystemctlLog();
    // The unit runs a stand-in release, so the default drain finds no Node to open.
    const failure = await runWith(
      { ["MAIA_FAKE_ACTIVE_STATE"]: "active" },
      applyWithRollback(ROOT, plan, NEVER_PAUSED()).pipe(Effect.flip),
    );
    expect(failure.code).toBe("step_failed");
    expect(await linkedRelease()).toBe(before);
    const calls = await systemctlCalls();
    expect(calls.filter((call) => call.includes("restart"))).toEqual([]);
  });

  it("treats a restart that fails after the swap as a failed release", async () => {
    const plan = await run(planFor(helperC));
    const failure = await runWith(
      { ["MAIA_FAKE_ACTIVE_STATE"]: "inactive", ["MAIA_FAKE_FAIL"]: "restart" },
      applyWithRollback(ROOT, plan, NEVER_PAUSED()).pipe(Effect.flip),
    );
    expect(failure.code).toBe("not_ready");
    expect(failure.detail).toContain("Automatic rollback also failed");
  });

  it("refuses to roll back from a release that is not the active one", async () => {
    const failure = await run(
      rollbackRemoteNode({
        expectActive: "0.0.0-not-active",
        profile: PROFILE,
        root: ROOT,
      }).pipe(Effect.flip),
    );
    expect(failure.code).toBe("not_installed");
    expect(failure.message).toContain("nothing to roll back from");
  });

  it("refuses a paused update before it changes the host", async () => {
    const before = await readFile(join(rootPath(), "install.json"), "utf8");
    const plan = await run(planFor(helperC));
    const flag = join(home.home, "update-paused");
    await run(pauseUpdates(flag, "bad canary"));
    try {
      const failure = await run(
        applyWithRollback(ROOT, plan, flag).pipe(Effect.flip),
      );
      expect(failure.code).toBe("paused");
      expect(failure.detail).toBe("bad canary");
      expect(await readFile(join(rootPath(), "install.json"), "utf8")).toBe(
        before,
      );
    } finally {
      await run(resumeUpdates(flag));
    }
  });

  it("takes the lock for a manifest written with a tab and a carriage return", async () => {
    const path = join(rootPath(), "install.json");
    const original = await readFile(path, "utf8");
    const spaced = `${JSON.stringify(JSON.parse(original), undefined, "\t").replaceAll("\n", "")}\r\n`;
    await writeFile(path, spaced);
    try {
      const facts = await run(factsNow());
      expect(facts.manifest).toBe(spaced.slice(0, -1));
      await run(
        withInstallLock(
          { probedManifest: facts.manifest ?? "", root: facts.root },
          () => Effect.void,
        ),
      );
    } finally {
      await writeFile(path, original);
    }
  });

  it("lists a dropped release until pruning removes it", async () => {
    const third = await run(planFor(helperC));
    expect(third.manifest.previous).toBe(first.release.id);
    expect(third.prune.releases).toHaveLength(1);
    const [dropped] = third.prune.releases;
    const { active, pruned } = await run(installAndPrune(third));
    expect(active).toEqual(third.activeManifest);
    expect(
      third.activeManifest.releases.map((release) => release.id),
    ).toContain(dropped);
    expect(pruned).toEqual([`versions/${dropped ?? ""}`]);
    expect(await readManifest()).toEqual(third.manifest);
    expect(await readdir(join(rootPath(), "versions"))).not.toContain(dropped);
  });

  it("restarts on a retry when a failure followed the unit write, and says why in Maia's words", async () => {
    const plan = await run(planFor(helperD));
    // The unit text is static, so a missing unit makes the run write it and mark a restart.
    await rm(plan.service.unitPath, { force: true });
    const secret = "token=sk-live-SECRET123 /home/maia/.ssh/id_ed25519_private";
    const failed = await runWith(
      { ["MAIA_FAKE_DETAIL"]: secret, ["MAIA_FAKE_FAIL"]: "daemon-reload" },
      stageAndActivate(plan).pipe(Effect.flip),
    );
    expect(failed.detail).toBe("systemd could not reload its units.");
    expect(JSON.stringify(failed)).not.toMatch(
      /SECRET123|\/home\/maia|token=/u,
    );
    expect(await readdir(plan.service.workingDirectory)).toContain(
      ".restart-pending",
    );
    const retry = await run(planFor(helperD));
    await resetSystemctlLog();
    expect(
      await run(
        withInstallLock(lockOf(retry), (nonce) =>
          activateRelease(retry, nonce),
        ),
      ),
    ).toEqual({ changed: true, restarted: true });
    expect(await systemctlCalls()).toContain(`--user restart ${UNIT}`);
    expect(await readdir(retry.service.workingDirectory)).not.toContain(
      ".restart-pending",
    );
  });

  it("refuses to take the lock when install.json changed since the probe", async () => {
    const plan = await run(planFor(helperA));
    const before = await readFile(join(rootPath(), "install.json"), "utf8");
    const changed = { ...JSON.parse(before), previous: undefined };
    await writeFile(
      join(rootPath(), "install.json"),
      `${JSON.stringify(changed)}\n`,
    );
    const error = await run(
      withInstallLock(lockOf(plan), () => Effect.void).pipe(Effect.flip),
    );
    expect(error.detail).toBe(
      "install.json changed since the probe; run the command again.",
    );
    expect(await readdir(rootPath())).not.toContain(".install-lock");
    await writeFile(join(rootPath(), "install.json"), before);
  });

  it("never overwrites a unit file Maia does not manage", async () => {
    const plan = await run(planFor(helperA));
    const original = await readFile(plan.service.unitPath, "utf8");
    const foreign = "[Service]\nExecStart=/bin/true\n";
    await writeFile(plan.service.unitPath, foreign);
    const launcher = await readFile(plan.service.launcherPath, "utf8");
    const error = await run(
      withInstallLock(lockOf(plan), (nonce) =>
        activateRelease(plan, nonce),
      ).pipe(Effect.flip),
    );
    expect(error.detail).toBe("The unit file has no Maia header.");
    expect(await readFile(plan.service.unitPath, "utf8")).toBe(foreign);
    expect(await readFile(plan.service.launcherPath, "utf8")).toBe(launcher);
    await writeFile(plan.service.unitPath, original);
  });

  it("never takes over a unit that serves another root", async () => {
    const plan = await run(planFor(helperA));
    const original = await readFile(plan.service.unitPath, "utf8");
    const elsewhere = original.replaceAll(
      `WorkingDirectory=${plan.service.workingDirectory}`,
      "WorkingDirectory=/home/other/.maia/profiles/dev-test",
    );
    await writeFile(plan.service.unitPath, elsewhere);
    const error = await run(
      withInstallLock(lockOf(plan), (nonce) =>
        activateRelease(plan, nonce),
      ).pipe(Effect.flip),
    );
    expect(error.detail).toBe("The unit file serves another Maia root.");
    expect(await readFile(plan.service.unitPath, "utf8")).toBe(elsewhere);
    await writeFile(plan.service.unitPath, original);
  });

  it("refuses a second install while the lock is held", async () => {
    const plan = await run(planFor(helperA));
    const error = await run(
      withInstallLock(lockOf(plan), () =>
        withInstallLock(lockOf(plan), () => Effect.void),
      ).pipe(Effect.flip),
    );
    expect(error.detail).toBe(
      "Another install holds the install lock; remove it if no install is running.",
    );
    expect(await readdir(rootPath())).not.toContain(".install-lock");
  });

  it("refuses a release whose CLI cannot run", async () => {
    const broken = join(home.home, "maia-broken");
    await writeFile(broken, "process.exit(3);\n");
    const plan = await run(planFor(helperA, broken));
    const error = await run(
      withInstallLock(lockOf(plan), (nonce) =>
        uploadRelease(plan, nonce).pipe(
          Effect.andThen(verifyRelease(plan, nonce)),
        ),
      ).pipe(Effect.flip),
    );
    expect(error.detail).toBe("The release's CLI launcher cannot run its CLI.");
  });

  it("refuses a release whose CLI reports another version", async () => {
    const other = join(home.home, "maia-other");
    await writeFile(
      other,
      'console.log(JSON.stringify({ ok: true, result: { command: "version", name: "maia", version: "sk-live-SECRET" } }));\n',
    );
    const plan = await run(planFor(helperA, other));
    const error = await run(
      withInstallLock(lockOf(plan), (nonce) =>
        uploadRelease(plan, nonce).pipe(
          Effect.andThen(verifyRelease(plan, nonce)),
        ),
      ).pipe(Effect.flip),
    );
    expect(error.message).toBe(
      `The installed bin/maia does not report version ${maiaVersion}.`,
    );
    expect(JSON.stringify(error)).not.toContain("SECRET");
  });

  it("removes nothing while systemd does not answer or the unit still runs", async () => {
    const versions = await readdir(join(rootPath(), "versions"));
    const uninstall = uninstallRemoteNode({
      profile: PROFILE,
      purge: false,
      root: ROOT,
    }).pipe(Effect.flip);
    const down = await runWith({ ["MAIA_FAKE_SYSTEMD_DOWN"]: "1" }, uninstall);
    expect(down.detail).toBe(
      "The systemd user manager does not answer; nothing was removed.",
    );
    const running = await runWith(
      { ["MAIA_FAKE_ACTIVE_STATE"]: "active" },
      uninstall,
    );
    expect(running.detail).toBe(
      "The unit is not stopped; stop it before uninstalling.",
    );
    expect(await readdir(join(rootPath(), "versions"))).toEqual(versions);
    expect(await readdir(rootPath())).not.toContain(".install-lock");
  });

  it("refuses to uninstall through a linked profile directory", async () => {
    const versions = await readdir(join(rootPath(), "versions"));
    const profile = join(rootPath(), "profiles", PROFILE);
    const moved = join(home.home, "profile-moved");
    await rename(profile, moved);
    await symlink(moved, profile);
    const error = await run(
      uninstallRemoteNode({ profile: PROFILE, purge: false, root: ROOT }).pipe(
        Effect.flip,
      ),
    );
    expect(error.detail).toBe(SYMBOLIC_LINK);
    expect(await readdir(moved)).toContain("bridge");
    expect(await readdir(join(rootPath(), "versions"))).toEqual(versions);
    await rm(profile);
    await rename(moved, profile);
  });

  it("refuses to uninstall through a linked versions directory", async () => {
    const versions = join(rootPath(), "versions");
    const moved = join(home.home, "versions-moved");
    await rename(versions, moved);
    await symlink(moved, versions);
    const error = await run(
      uninstallRemoteNode({ profile: PROFILE, purge: false, root: ROOT }).pipe(
        Effect.flip,
      ),
    );
    expect(error.detail).toBe(SYMBOLIC_LINK);
    const kept = await readdir(moved);
    expect(kept.length).toBeGreaterThan(0);
    expect(await readdir(rootPath())).not.toContain(".install-lock");
    await rm(versions);
    await rename(moved, versions);
  });

  it("names the same recovery when rollback and uninstall cannot read install.json", async () => {
    const path = join(rootPath(), "install.json");
    const original = await readFile(path, "utf8");
    const versions = await readdir(join(rootPath(), "versions"));
    await writeFile(path, "{\n");
    try {
      const errors = await Promise.all([
        run(
          rollbackRemoteNode({ profile: PROFILE, root: ROOT }).pipe(
            Effect.flip,
          ),
        ),
        run(
          uninstallRemoteNode({
            profile: PROFILE,
            purge: false,
            root: ROOT,
          }).pipe(Effect.flip),
        ),
      ]);
      const { remedy } = unreadableManifest(errors[0].facts?.root ?? "");
      expect(remedy).toContain("--profile");
      expect(errors.map((error) => [error.code, error.remedy])).toEqual([
        ["not_installed", remedy],
        ["not_installed", remedy],
      ]);
      expect(await readdir(join(rootPath(), "versions"))).toEqual(versions);
    } finally {
      await writeFile(path, original);
    }
  });

  it("uninstalls what it installed and keeps the state and foreign files", async () => {
    const state = join(rootPath(), "profiles", PROFILE, "state", "maia");
    await mkdir(state, { recursive: true });
    await writeFile(join(state, "maia.sqlite"), "db");
    await writeFile(join(rootPath(), "auth.json"), "{}");
    await writeFile(join(rootPath(), "backup notes.txt"), "kept");
    await resetSystemctlLog();
    const report = await run(
      uninstallRemoteNode({ profile: PROFILE, purge: false, root: ROOT }),
    );
    expect(report.removed).toEqual(
      expect.arrayContaining([
        first.service.unitPath,
        `versions/${first.release.id}`,
        `runtime/${first.runtime.id}`,
      ]),
    );
    expect(report.remaining.toSorted()).toEqual([
      "2 other items",
      "install.json",
      "profiles",
    ]);
    await expect(lstat(first.service.unitPath)).rejects.toThrow();
    expect(await readFile(join(state, "maia.sqlite"), "utf8")).toBe("db");
    expect(
      JSON.parse(await readFile(join(rootPath(), "install.json"), "utf8")),
    ).toEqual({
      createdRoot: true,
      profile: PROFILE,
      releases: [],
      schema: "maia.remote-install/v1",
      unit: UNIT,
    });
    expect(await systemctlCalls()).toEqual(
      expect.arrayContaining([
        `--user disable --now ${UNIT}`,
        "--user daemon-reload",
      ]),
    );
  });

  it("adopts the kept state, then purges it and leaves foreign files", async () => {
    const plan = await run(planFor(helperA));
    expect(plan.mode).toBe("install");
    await run(stageAndActivate(plan));
    const report = await run(
      uninstallRemoteNode({ profile: PROFILE, purge: true, root: ROOT }),
    );
    expect(report.removed).toContain(plan.service.workingDirectory);
    expect(report.remaining).toEqual(["2 other items"]);
  });

  it("refuses to follow a symbolic link the manifest names", async () => {
    await rm(join(rootPath(), "auth.json"));
    await rm(join(rootPath(), "backup notes.txt"));
    const outside = join(home.home, "outside");
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "keep"), "keep");
    const plan = await run(planFor(helperA));
    await run(stageAndActivate(plan));
    await rm(plan.release.directory, { recursive: true });
    await symlink(outside, plan.release.directory);
    const error = await run(
      uninstallRemoteNode({ profile: PROFILE, purge: true, root: ROOT }).pipe(
        Effect.flip,
      ),
    );
    expect(error.detail).toBe(SYMBOLIC_LINK);
    expect(await readFile(join(outside, "keep"), "utf8")).toBe("keep");
  });
});

/** Everything a running service reads, as one value to compare before and after. */
const readOrAbsent = (path: string) =>
  readFile(path, "utf8").catch(() => "absent");

const serviceFiles = async (freshHome: string, plan: InstallPlan) => {
  const root = join(freshHome, ".maia");
  const read = readOrAbsent;
  return {
    bridge: await read(plan.service.launcherPath),
    link: await readlink(join(root, "current")).catch(() => "absent"),
    manifest: await read(join(root, "install.json")),
    unit: await read(plan.service.unitPath),
  };
};

const restartCalls = async (freshHome: string) => {
  const log = await readFile(join(freshHome, "systemctl.log"), "utf8").catch(
    () => "",
  );
  return log.split("\n").filter((line) => line.includes(" restart ")).length;
};

/**
 * The older layout: a unit and a bridge that each name the release, no
 * `current` link and no entry script.
 */
const olderLayout = async (freshHome: string, plan: InstallPlan) => {
  const root = join(freshHome, ".maia");
  const [runtime, bundle] = plan.service.execStart;
  const unit = [
    MANAGED_HEADER,
    "[Service]",
    `WorkingDirectory=${plan.service.workingDirectory}`,
    `Environment=PATH=${plan.service.environment.find(([name]) => name === "PATH")?.[1] ?? ""}`,
    `ExecStart=${runtime ?? ""} ${bundle ?? ""} --desktop --profile ${PROFILE}`,
    "",
  ].join("\n");
  const bridge = [
    "#!/bin/sh",
    `${MANAGED_HEADER}: the SSH stdio bridge to this Node.`,
    `exec '${runtime ?? ""}' '${bundle ?? ""}' bridge --profile '${PROFILE}'`,
    "",
  ].join("\n");
  await writeFile(plan.service.unitPath, unit);
  await writeFile(plan.service.launcherPath, bridge, { mode: 0o700 });
  await rm(join(root, "current"));
  await rm(join(plan.release.directory, "launch"));
};

/** The release a bridge or unit text reaches: through `current` or by its own path. */
const releaseOf = (text: string, link: string): string =>
  text.includes("/current/launch")
    ? link.replace(/^versions\//u, "")
    : (/\/versions\/([^/\s']+)\//u.exec(text)?.[1] ?? "none");

/** The activation script of `plan`. */
const activationOf = (plan: InstallPlan, nonce: string) => {
  const script = renderActivateScript({
    description: `Maia Node ${PROFILE}`,
    manifest: plan.activeManifest,
    nonce,
    root: plan.root,
    ...(plan.running === undefined ? {} : { running: plan.running }),
    service: plan.service,
  });
  const lines = script.split("\n");
  return {
    lines,
    // The one rename of the final pointer; the migration's own link rename comes earlier.
    rename: lines.findLastIndex((line) => line.includes("mv -fT")),
    restart: lines.findIndex((line) =>
      line.includes("systemctl --user restart"),
    ),
  };
};

/** The cuts around every rename, sync and reload, and the first and last line. */
const boundaries = (lines: readonly string[], end: number) =>
  [
    ...new Set([
      1,
      end,
      ...lines.flatMap((line, index) =>
        index < end && /\b(mv|sync|ln -s)\b|daemon-reload/u.test(line)
          ? [index, index + 1]
          : [],
      ),
    ]),
  ]
    .filter((cut) => cut >= 1 && cut <= end)
    .toSorted((left, right) => left - right);

type Cut = {
  readonly after: string;
  readonly files: Awaited<ReturnType<typeof serviceFiles>>;
  readonly renamed: boolean;
};

/**
 * Uploads and verifies the release, then cuts the activation at each
 * boundary up to the restart and hands what the service reads to `check`.
 * The old Node keeps running throughout: nothing restarts before the end.
 */
const interruptAt = (
  plan: InstallPlan,
  freshHome: string,
  check: (cut: Cut) => void,
) =>
  withInstallLock(lockOf(plan), (nonce) =>
    Effect.gen(function* () {
      yield* uploadRelease(plan, nonce);
      yield* verifyRelease(plan, nonce);
      const { lines, rename, restart } = activationOf(plan, nonce);
      const restarts = yield* Effect.promise(() => restartCalls(freshHome));
      expect(rename).toBeGreaterThan(0);
      expect(restart).toBeGreaterThan(rename);
      yield* Effect.forEach(
        boundaries(lines, restart),
        (cut) =>
          runStep("Cut", lines.slice(0, cut).join("\n")).pipe(
            Effect.ignore,
            Effect.andThen(Effect.promise(() => serviceFiles(freshHome, plan))),
            Effect.map((files) => {
              check({
                after: lines[cut - 1] ?? "",
                files,
                renamed: cut > rename,
              });
            }),
          ),
        { discard: true },
      );
      expect(yield* Effect.promise(() => restartCalls(freshHome))).toBe(
        restarts,
      );
    }),
  );

/**
 * Cuts the activation of a legacy migration after the line holding `marker`,
 * then retries from a fresh plan. Returns the release the link named when the
 * retry reloaded systemd, the one it names after, and the reloads it saw.
 */
const retryAfterCut = async (marker: string) => {
  const fresh = await makeTestHome();
  try {
    return await runLocal(
      fresh,
      Effect.gen(function* () {
        const first = yield* planFor(helperA);
        yield* stageAndActivate(first);
        yield* Effect.promise(() => olderLayout(fresh.home, first));
        const second = yield* planFor(helperB);
        yield* withInstallLock(lockOf(second), (nonce) =>
          Effect.gen(function* () {
            yield* uploadRelease(second, nonce);
            yield* verifyRelease(second, nonce);
            const { lines } = activationOf(second, nonce);
            const cut = lines.findIndex((line) => line.includes(marker));
            expect(cut).toBeGreaterThan(0);
            yield* runStep("Cut", lines.slice(0, cut + 1).join("\n"));
          }),
        );
        const log = join(fresh.home, "reload-link.log");
        yield* Effect.promise(() => rm(log, { force: true }));
        yield* stageAndActivate(yield* planFor(helperB));
        const reloads = (yield* Effect.promise(() => readFile(log, "utf8")))
          .trim()
          .split("\n");
        const files = yield* Effect.promise(() =>
          serviceFiles(fresh.home, second),
        );
        return {
          after: files.link,
          before: `versions/${first.release.id}`,
          link: `versions/${second.release.id}`,
          reloads,
        };
      }),
    );
  } finally {
    await removeTestHome(fresh);
  }
};

describe("atomic activation on a local host", () => {
  it("changes nothing the service reads before the rename, and only the link after it", async () => {
    const fresh = await makeTestHome();
    try {
      await runLocal(
        fresh,
        Effect.gen(function* () {
          const first = yield* planFor(helperA);
          yield* stageAndActivate(first);
          const second = yield* planFor(helperB);
          expect(second.mode).toBe("upgrade");
          const old = yield* Effect.promise(() =>
            serviceFiles(fresh.home, second),
          );
          const unitStat = yield* Effect.promise(() =>
            lstat(second.service.unitPath),
          );
          yield* interruptAt(second, fresh.home, (cut) => {
            const label = `after: ${cut.after}`;
            // Before the rename nothing the service reads changes; after it, the link changes.
            expect(cut.files.bridge, label).toBe(old.bridge);
            expect(cut.files.unit, label).toBe(old.unit);
            expect(cut.files.link, label).toBe(
              cut.renamed ? `versions/${second.release.id}` : old.link,
            );
          });
          const retried = yield* planFor(helperB);
          yield* stageAndActivate(retried);
          const now = yield* Effect.promise(() =>
            serviceFiles(fresh.home, second),
          );
          expect(now.link).toBe(`versions/${second.release.id}`);
          expect(JSON.parse(now.manifest)).toMatchObject({
            active: second.release.id,
            previous: first.release.id,
          });
          expect(now.unit).toBe(old.unit);
          expect(now.bridge).toBe(old.bridge);
          expect(
            (yield* Effect.promise(() => lstat(second.service.unitPath)))
              .mtimeMs,
          ).toBe(unitStat.mtimeMs);
          const rollback = planRollback(yield* factsNow());
          if (rollback._tag !== "Ready") throw new TypeError(rollback.message);
          yield* withInstallLock(
            { probedManifest: now.manifest.trimEnd(), root: second.root },
            (nonce) =>
              runStep(
                "Rollback",
                renderActivateScript({
                  description: `Maia Node ${PROFILE}`,
                  manifest: rollback.manifest,
                  nonce,
                  root: second.root,
                  service: rollback.service,
                }),
              ),
          );
          const back = yield* Effect.promise(() =>
            serviceFiles(fresh.home, second),
          );
          expect(back.link).toBe(`versions/${first.release.id}`);
          expect(back.unit).toBe(old.unit);
        }),
      );
    } finally {
      await removeTestHome(fresh);
    }
  }, 120_000);

  it("moves an install of the older layout to the link without a window where the entry points name nothing", async () => {
    const fresh = await makeTestHome();
    try {
      await runLocal(
        fresh,
        Effect.gen(function* () {
          const first = yield* planFor(helperA);
          yield* stageAndActivate(first);
          yield* Effect.promise(() => olderLayout(fresh.home, first));
          const facts = yield* factsNow();
          expect(facts.current).toBeUndefined();
          expect(facts.unit.path).toBe(
            first.service.environment.find(([name]) => name === "PATH")?.[1],
          );
          const second = yield* planFor(helperB);
          expect(second.running?.id).toBe(first.release.id);
          // At every interruption the bridge and the unit reach the same release,
          // the one that runs until the final rename.
          yield* interruptAt(second, fresh.home, (cut) => {
            const label = `after: ${cut.after}`;
            const bridge = releaseOf(cut.files.bridge, cut.files.link);
            expect(bridge, label).toBe(
              releaseOf(cut.files.unit, cut.files.link),
            );
            expect(bridge, label).toBe(
              cut.renamed ? second.release.id : first.release.id,
            );
          });
          const restartsBefore = yield* Effect.promise(() =>
            restartCalls(fresh.home),
          );
          // The next install completes it and restarts the Node once.
          yield* stageAndActivate(yield* planFor(helperB));
          expect(
            (yield* Effect.promise(() => restartCalls(fresh.home))) -
              restartsBefore,
          ).toBe(1);
          const now = yield* Effect.promise(() =>
            serviceFiles(fresh.home, second),
          );
          expect(now.link).toBe(`versions/${second.release.id}`);
          expect(now.unit).toContain("ExecStart=");
          expect(now.unit).toContain("/current/launch --desktop");
          expect(now.unit).not.toContain("Environment=PATH");
          const migrated = yield* factsNow();
          expect(migrated.current).toBe(second.release.id);
          expect(migrated.unit.path).toBe(
            second.service.environment.find(([name]) => name === "PATH")?.[1],
          );
        }),
      );
    } finally {
      await removeTestHome(fresh);
    }
  }, 120_000);

  it("reads the link's release as active when an interruption leaves install.json one write behind, and reconciles it on the next install", async () => {
    const fresh = await makeTestHome();
    try {
      await runLocal(
        fresh,
        Effect.gen(function* () {
          const first = yield* planFor(helperA);
          yield* stageAndActivate(first);
          const second = yield* planFor(helperB);
          // Cut after the rename of `current`, before the write of install.json.
          yield* withInstallLock(lockOf(second), (nonce) =>
            Effect.gen(function* () {
              yield* uploadRelease(second, nonce);
              yield* verifyRelease(second, nonce);
              const { lines } = activationOf(second, nonce);
              const manifest = lines.findIndex((line) =>
                line.includes(
                  '"$root/install.json.maia-new" "$root/install.json"',
                ),
              );
              yield* runStep("Cut", lines.slice(0, manifest).join("\n"));
            }),
          );
          const stale = yield* Effect.promise(() =>
            serviceFiles(fresh.home, second),
          );
          expect(stale.link).toBe(`versions/${second.release.id}`);
          expect(JSON.parse(stale.manifest)).toMatchObject({
            active: first.release.id,
          });
          // The probe takes the link's release as active, with the old one as previous.
          const facts = yield* factsNow();
          expect(currentManifest(facts)).toMatchObject({
            active: second.release.id,
            previous: first.release.id,
          });
          // Rollback returns to the old release; a later install prunes the old one, never the running one.
          const rollback = planRollback(facts);
          if (rollback._tag !== "Ready") throw new TypeError(rollback.message);
          expect(rollback.manifest).toMatchObject({
            active: first.release.id,
            previous: second.release.id,
          });
          const third = yield* planFor(helperC);
          expect(third.manifest.previous).toBe(second.release.id);
          expect(third.prune.releases).toEqual([first.release.id]);
          // The next install writes install.json to match the link.
          yield* stageAndActivate(yield* planFor(helperB));
          expect(
            JSON.parse(
              (yield* Effect.promise(() => serviceFiles(fresh.home, second)))
                .manifest,
            ),
          ).toMatchObject({
            active: second.release.id,
            previous: first.release.id,
          });
        }),
      );
    } finally {
      await removeTestHome(fresh);
    }
  }, 120_000);

  it("reloads systemd before the switch on a retry after an interruption around the unit rename", async () => {
    // Independent cases: each cuts a fresh legacy migration, then retries it from a fresh plan.
    const cases = [
      'mv -f "$unit_dir/.$unit.maia-new" "$unit_path"',
      'mv -f "$launcher.maia-new" "$launcher"',
    ];
    const results = await Promise.all(cases.map(retryAfterCut));
    results.forEach((result) => {
      // The retry reloads while `current` still names the release that runs.
      expect(result.reloads).toEqual([result.before]);
      expect(result.after).toBe(result.link);
    });
  });

  it("refuses at activation a link that turned unknown after the plan, and leaves the entry points alone", async () => {
    const fresh = await makeTestHome();
    try {
      await runLocal(
        fresh,
        Effect.gen(function* () {
          yield* stageAndActivate(yield* planFor(helperA));
          const root = join(fresh.home, ".maia");
          const second = yield* planFor(helperB);
          yield* Effect.promise(async () => {
            await rm(join(root, "current"));
            await symlink("versions/ghost", join(root, "current"));
          });
          const before = yield* Effect.promise(() =>
            serviceFiles(fresh.home, second),
          );
          const error = yield* stageAndActivate(second).pipe(Effect.flip);
          expect(error.detail).toContain(
            "names a release this install does not know",
          );
          // Staging already listed the new release in install.json; the recheck guards the entry points and the link.
          const { manifest: _staged, ...after } = yield* Effect.promise(() =>
            serviceFiles(fresh.home, second),
          );
          const { manifest: _listed, ...unchanged } = before;
          expect(after).toEqual(unchanged);
          expect(before.link).toBe("versions/ghost");
        }),
      );
    } finally {
      await removeTestHome(fresh);
    }
  });

  it("plans nothing when the current link or the previous release is not in the ledger", async () => {
    const fresh = await makeTestHome();
    try {
      await runLocal(
        fresh,
        Effect.gen(function* () {
          const first = yield* planFor(helperA);
          yield* stageAndActivate(first);
          const root = join(fresh.home, ".maia");
          const ledger = join(root, "install.json");
          const before = yield* Effect.promise(() => readFile(ledger, "utf8"));
          const versions = yield* Effect.promise(() =>
            readdir(join(root, "versions")),
          );
          const blockersFor = (helper: string) =>
            Effect.gen(function* () {
              const outcome = planInstall({
                artifacts: yield* artifactsWith(helper),
                facts: yield* factsNow(),
                request: { host: "local", keepReleases: 2, profile: PROFILE },
              });
              return outcome._tag === "Blocked" ? outcome.blockers : [];
            });
          yield* Effect.promise(async () => {
            await rm(join(root, "current"));
            await symlink("versions/ghost", join(root, "current"));
          });
          const [unknown] = yield* blockersFor(helperB);
          expect(unknown?.code).toBe("manifest_inconsistent");
          expect(unknown?.message).toContain(`it lists ${first.release.id}`);
          yield* Effect.promise(async () => {
            await rm(join(root, "current"));
            await symlink("versions/ghost+", join(root, "current"));
          });
          const [odd] = yield* blockersFor(helperB);
          expect(odd?.code).toBe("manifest_inconsistent");
          expect(odd?.message).toContain("ghost+");
          expect(yield* Effect.promise(() => readFile(ledger, "utf8"))).toBe(
            before,
          );
          yield* Effect.promise(async () => {
            await rm(join(root, "current"));
            await symlink(
              `versions/${first.release.id}`,
              join(root, "current"),
            );
            await writeFile(
              ledger,
              `${JSON.stringify({ ...JSON.parse(before), previous: "0.0.0-dddddddddddd" })}\n`,
            );
          });
          const [unlisted] = yield* blockersFor(helperB);
          expect(unlisted?.message).toContain(
            "previous release it does not list",
          );
          expect(
            yield* Effect.promise(() => readdir(join(root, "versions"))),
          ).toEqual(versions);
        }),
      );
    } finally {
      await removeTestHome(fresh);
    }
  });

  it("rolls back a legacy install to the previous release when the departing directory is gone", async () => {
    const fresh = await makeTestHome();
    try {
      await runLocal(
        fresh,
        Effect.gen(function* () {
          const first = yield* planFor(helperA);
          yield* stageAndActivate(first);
          const second = yield* planFor(helperB);
          yield* stageAndActivate(second);
          yield* Effect.promise(async () => {
            await olderLayout(fresh.home, second);
            await rm(second.release.directory, {
              force: true,
              recursive: true,
            });
          });
          const rollback = planRollback(yield* factsNow());
          if (rollback._tag !== "Ready") throw new TypeError(rollback.message);
          const manifest = yield* Effect.promise(() =>
            readFile(join(fresh.home, ".maia", "install.json"), "utf8"),
          );
          yield* withInstallLock(
            { probedManifest: manifest.trimEnd(), root: second.root },
            (nonce) =>
              runStep(
                "Rollback",
                renderActivateScript({
                  description: `Maia Node ${PROFILE}`,
                  manifest: rollback.manifest,
                  nonce,
                  root: second.root,
                  service: rollback.service,
                }),
              ),
          );
          const back = yield* Effect.promise(() =>
            serviceFiles(fresh.home, second),
          );
          expect(back.link).toBe(`versions/${first.release.id}`);
          expect(releaseOf(back.unit, back.link)).toBe(first.release.id);
          expect(releaseOf(back.bridge, back.link)).toBe(first.release.id);
        }),
      );
    } finally {
      await removeTestHome(fresh);
    }
  });

  it("rolls back to the previous release without writing into the departing one", async () => {
    const fresh = await makeTestHome();
    try {
      await runLocal(
        fresh,
        Effect.gen(function* () {
          const first = yield* planFor(helperA);
          yield* stageAndActivate(first);
          const second = yield* planFor(helperB);
          yield* stageAndActivate(second);
          yield* Effect.promise(() =>
            rm(second.release.directory, { force: true, recursive: true }),
          );
          const rollback = planRollback(yield* factsNow());
          if (rollback._tag !== "Ready") throw new TypeError(rollback.message);
          const manifest = yield* Effect.promise(() =>
            readFile(join(fresh.home, ".maia", "install.json"), "utf8"),
          );
          yield* withInstallLock(
            { probedManifest: manifest.trimEnd(), root: second.root },
            (nonce) =>
              runStep(
                "Rollback",
                renderActivateScript({
                  description: `Maia Node ${PROFILE}`,
                  manifest: rollback.manifest,
                  nonce,
                  root: second.root,
                  service: rollback.service,
                }),
              ),
          );
          const back = yield* Effect.promise(() =>
            serviceFiles(fresh.home, second),
          );
          expect(back.link).toBe(`versions/${first.release.id}`);
          expect(
            yield* Effect.promise(() =>
              readdir(join(fresh.home, ".maia", "versions")),
            ),
          ).not.toContain(second.release.id);
        }),
      );
    } finally {
      await removeTestHome(fresh);
    }
  });

  it("flushes the manifest before its rename", async () => {
    const plan = await run(planFor(helperA));
    const { lines } = activationOf(plan, "a".repeat(32));
    const rename = lines.findIndex((line) =>
      line.includes('mv -f "$root/install.json.maia-new"'),
    );
    expect(rename).toBeGreaterThan(0);
    expect(lines[rename - 1]).toBe("sync");
  });

  it("releases everything the install lock created, so a second install on the same boot takes it", async () => {
    const fresh = await makeTestHome();
    try {
      await runLocal(
        fresh,
        Effect.gen(function* () {
          const first = yield* planFor(helperA);
          const root = join(fresh.home, ".maia");
          const held = yield* withInstallLock(lockOf(first), () =>
            Effect.promise(() => readdir(join(root, LOCK_DIRECTORY))),
          );
          expect(held).toEqual(["owner"]);
          expect(yield* Effect.promise(() => readdir(root))).not.toContain(
            LOCK_DIRECTORY,
          );
          // The first lock seeded install.json, so plan again from the new probe.
          yield* stageAndActivate(yield* planFor(helperA));
          expect(yield* Effect.promise(() => readdir(root))).not.toContain(
            LOCK_DIRECTORY,
          );
          const second = yield* planFor(helperB);
          yield* stageAndActivate(second);
          expect(
            yield* Effect.promise(() => readlink(join(root, "current"))),
          ).toBe(`versions/${second.release.id}`);
        }),
      );
    } finally {
      await removeTestHome(fresh);
    }
  });
});
