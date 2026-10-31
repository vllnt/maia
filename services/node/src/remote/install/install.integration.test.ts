import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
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
  makeTestHome,
  removeTestHome,
  runLocal,
  type TestHome,
} from "../testing/host.js";

import { hashFile, readAgentPackage } from "./artifacts.js";
import {
  activateRelease,
  pruneReleases,
  uploadRelease,
  verifyRelease,
} from "./install.js";
import { rollbackRemoteNode, uninstallRemoteNode } from "./lifecycle.js";
import { probeHost, runStep, uploadFile, withInstallLock } from "./steps.js";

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

/** The probe's view of the temporary root, on the recorded Linux host. */
const factsNow = () =>
  probeHost({ profile: PROFILE, root: ROOT }).pipe(
    Effect.map((local): HostFacts =>
      supportedFacts({
        home: local.home,
        root: local.root,
        rootState: local.rootState,
        runtimes: local.runtimes,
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

const resetSystemctlLog = () => writeFile(join(home.home, "systemctl.log"), "");

const systemctlCalls = async () => {
  const log = await readFile(join(home.home, "systemctl.log"), "utf8");
  return log.split("\n").filter((line) => line.length > 0);
};

/** Runs a program with no inherited environment. */
const execute = promisify(execFile);

const sha256 = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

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
    expect(unit).toContain(`ExecStart=${first.service.execStart.join(" ")}`);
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
      `--user restart ${UNIT}`,
    ]);
    expect(await readdir(rootPath())).not.toContain(".install-lock");
  });

  it("lets worker MCP launch the release's CLI from the unit's PATH alone", async () => {
    const unit = await readFile(first.service.unitPath, "utf8");
    const unitPath = /^Environment=PATH=(.+)$/mu.exec(unit)?.[1] ?? "";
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
    const launch = await Effect.runPromise(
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
    expect(launch.args.slice(3)).toEqual([
      await canonicalPathList(path),
      await realpath(first.release.cli.path),
      "mcp",
      "--worker",
    ]);
    // The exact launch, asking the CLI its version instead of serving MCP.
    const version = await execute(
      launch.command,
      [...launch.args.slice(0, 5), "--json", "version"],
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
    expect(await readFile(second.service.unitPath, "utf8")).toContain(
      `/versions/${first.release.id}/maia-node.mjs`,
    );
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
    ).toEqual({ changed: false, restarted: true });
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
