import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  type HostFacts,
  type InstallPlan,
  MANAGED_HEADER,
  planInstall,
  planRollback,
  renderActivateScript,
  renderUploadScript,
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
import { uninstallRemoteNode } from "./lifecycle.js";
import { probeHost, runStep, uploadFile, withInstallLock } from "./steps.js";

vi.setConfig({ testTimeout: 60_000 });

const BIN = fileURLToPath(new URL("../../../dist/bin/", import.meta.url));
const BUNDLE = join(BIN, "maia-node.mjs");
const PROFILE = "dev-test";
const UNIT = "maia-node-dev-test.service";
const ROOT = { kind: "home", segments: [".maia"] } as const;

let home: TestHome;
let helperA: string;
let helperB: string;
let maiaVersion: string;

beforeAll(async () => {
  home = await makeTestHome();
  helperA = join(home.home, "helper-a");
  helperB = join(home.home, "helper-b");
  await writeFile(helperA, "helper release A\n");
  await writeFile(helperB, "helper release B\n");
  const manifest = await readFile(join(BIN, "maia-node.release.json"), "utf8");
  maiaVersion = /"version": "([^"]+)"/u.exec(manifest)?.[1] ?? "";
});

afterAll(async () => {
  await removeTestHome(home);
});

const run = <TValue, TError>(
  effect: Parameters<typeof runLocal<TValue, TError>>[1],
): Promise<TValue> => runLocal(home, effect);

const rootPath = () => join(home.home, ".maia");

const artifactsWith = (helper: string) =>
  Effect.all({
    agent: readAgentPackage(BUNDLE),
    bundle: hashFile(BUNDLE),
    helper: hashFile(helper),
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

const planFor = (helper: string) =>
  Effect.gen(function* () {
    const outcome = planInstall({
      artifacts: yield* artifactsWith(helper),
      facts: yield* factsNow(),
      request: { host: "local", keepReleases: 2, profile: PROFILE },
    });
    return outcome._tag === "Ready"
      ? outcome.plan
      : yield* Effect.die(new Error(JSON.stringify(outcome.blockers)));
  });

const stageAndActivate = (plan: InstallPlan) =>
  withInstallLock(plan.root, () =>
    uploadRelease(plan).pipe(
      Effect.andThen(verifyRelease(plan)),
      Effect.andThen(activateRelease(plan)),
    ),
  );

const resetSystemctlLog = () => writeFile(join(home.home, "systemctl.log"), "");

const systemctlCalls = async () => {
  const log = await readFile(join(home.home, "systemctl.log"), "utf8");
  return log.split("\n").filter((line) => line.length > 0);
};

const sha256 = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

describe("remote install steps on a local host", () => {
  let first: InstallPlan;

  it("installs, verifies and starts a release, and records it", async () => {
    first = await run(planFor(helperA));
    expect(first.mode).toBe("install");
    await resetSystemctlLog();
    expect(await run(stageAndActivate(first))).toEqual({
      changed: true,
      restarted: true,
    });
    expect(
      JSON.parse(await readFile(join(rootPath(), "install.json"), "utf8")),
    ).toEqual(first.manifest);
    const unit = await readFile(first.service.unitPath, "utf8");
    expect(unit.split("\n")[0]).toBe(MANAGED_HEADER);
    expect(unit).toContain(`ExecStart=${first.service.execStart.join(" ")}`);
    const helper = await readFile(
      join(first.release.directory, "maia-process-host-linux-x64"),
    );
    expect(sha256(helper)).toBe(first.release.files[1]?.sha256);
    const runtime = await lstat(join(first.runtime.directory, "bin", "node"));
    expect(runtime.mode & 0o777).toBe(0o700);
    expect(
      await readdir(
        join(first.release.directory, "node_modules/@maiaos/agent"),
      ),
    ).toEqual(expect.arrayContaining(["README.md", "dist", "package.json"]));
    expect(await systemctlCalls()).toEqual([
      "--user daemon-reload",
      `--user is-enabled --quiet ${UNIT}`,
      `--user enable ${UNIT}`,
      `--user restart ${UNIT}`,
    ]);
    expect(await readdir(rootPath())).not.toContain(".install-lock");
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
    const file = plan.release.files[1];
    if (file === undefined) throw new TypeError("missing helper");
    const script = renderUploadScript({
      file,
      id: plan.release.id,
      kind: "versions",
      root: plan.root,
    });
    const error = await run(
      withInstallLock(plan.root, () =>
        uploadFile("Upload tampered", script, helperA),
      ).pipe(Effect.flip),
    );
    expect(error).toMatchObject({ code: "step_failed" });
    expect(error.detail).toContain("does not match its SHA-256");
    const staging = join(rootPath(), "versions", `.staging-${plan.release.id}`);
    expect(await readdir(staging)).toEqual([]);
  });

  it("never writes through a link planted where staging belongs", async () => {
    const plan = await run(planFor(helperB));
    const file = plan.release.files[1];
    if (file === undefined) throw new TypeError("missing helper");
    const staging = join(rootPath(), "versions", `.staging-${plan.release.id}`);
    const elsewhere = join(home.home, "elsewhere");
    await mkdir(elsewhere, { recursive: true });
    await rm(staging, { force: true, recursive: true });
    await symlink(elsewhere, staging);
    const script = renderUploadScript({
      file,
      id: plan.release.id,
      kind: "versions",
      root: plan.root,
    });
    const error = await run(
      withInstallLock(plan.root, () =>
        uploadFile("Upload into a link", script, helperB),
      ).pipe(Effect.flip),
    );
    expect(error.detail).toContain("is a symbolic link");
    expect(await readdir(elsewhere)).toEqual([]);
    await rm(staging);
  });

  it("upgrades with the previous release kept, then rolls back to it", async () => {
    const second = await run(planFor(helperB));
    expect(second.mode).toBe("upgrade");
    expect(second.runtime.upload).toBe(false);
    await run(stageAndActivate(second));
    expect(await run(pruneReleases(second))).toEqual([]);
    const rollback = planRollback(await run(factsNow()));
    if (rollback._tag !== "Ready") throw new TypeError(rollback.message);
    expect(rollback.manifest.active).toBe(first.release.id);
    const script = renderActivateScript({
      description: "rollback",
      manifest: rollback.manifest,
      root: second.root,
      service: rollback.service,
    });
    await run(withInstallLock(second.root, () => runStep("Rollback", script)));
    expect(await readFile(second.service.unitPath, "utf8")).toContain(
      `/versions/${first.release.id}/maia-node.mjs`,
    );
  });

  it("never overwrites a unit file Maia does not manage", async () => {
    const plan = await run(planFor(helperA));
    const original = await readFile(plan.service.unitPath, "utf8");
    const foreign = "[Service]\nExecStart=/bin/true\n";
    await writeFile(plan.service.unitPath, foreign);
    const error = await run(
      withInstallLock(plan.root, () => activateRelease(plan)).pipe(Effect.flip),
    );
    expect(error.detail).toContain("has no Maia header");
    expect(await readFile(plan.service.unitPath, "utf8")).toBe(foreign);
    await writeFile(plan.service.unitPath, original);
  });

  it("refuses a second install while the lock is held", async () => {
    const error = await run(
      withInstallLock(first.root, () =>
        withInstallLock(first.root, () => Effect.void),
      ).pipe(Effect.flip),
    );
    expect(error.detail).toContain("Another install holds");
    expect(await readdir(rootPath())).not.toContain(".install-lock");
  });

  it("uninstalls what it installed and keeps the state and foreign files", async () => {
    const state = join(rootPath(), "profiles", PROFILE, "state", "maia");
    await mkdir(state, { recursive: true });
    await writeFile(join(state, "maia.sqlite"), "db");
    await writeFile(join(rootPath(), "auth.json"), "{}");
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
      "auth.json",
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
    expect(report.remaining).toEqual(["auth.json"]);
  });

  it("refuses to follow a symbolic link the manifest names", async () => {
    await rm(join(rootPath(), "auth.json"));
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
    expect(error.detail).toContain("is a symbolic link");
    expect(await readFile(join(outside, "keep"), "utf8")).toBe("keep");
  });
});
