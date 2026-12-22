import { execFile } from "node:child_process";
import { readFile, readlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { Effect } from "effect";
import { afterAll, beforeAll } from "vitest";

import {
  type HostFacts,
  type InstallPlan,
  planInstall,
} from "../../host/index.js";
import { supportedFacts } from "../../testing/facts.js";
import {
  makeTestHome,
  removeTestHome,
  runLocal,
  type TestHome,
} from "../../testing/host.js";
import { hashFile, readAgentPackage } from "../artifacts/index.js";
import { activateRelease } from "../release.js";
import { uploadRelease, verifyRelease } from "../staging.js";
import { probeHost, withInstallLock } from "../step/index.js";

const BIN = fileURLToPath(new URL("../../../../dist/bin/", import.meta.url));
const BUNDLE = join(BIN, "maia-node.mjs");
const CLI = fileURLToPath(
  new URL("../../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
export const PROFILE = "dev-test";
export const ROOT = { kind: "home", segments: [".maia"] } as const;
export const LOCK_DIRECTORY = ".install-lock";

export const UNIT = "maia-node-dev-test.service";
export const SYMBOLIC_LINK =
  "A path Maia manages is a symbolic link; Maia never follows one.";

export const execute = promisify(execFile);

export let home: TestHome;
export let helperA: string;
export let helperB: string;
export let helperC: string;
export let helperD: string;
export let maiaVersion: string;

/** Each test file owns a temporary host and its release artifacts. */
export const useLocalInstall = (): void => {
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
    const manifest = await readFile(
      join(BIN, "maia-node.release.json"),
      "utf8",
    );
    maiaVersion = /"version": "([^"]+)"/u.exec(manifest)?.[1] ?? "";
  });

  afterAll(async () => {
    await removeTestHome(home);
  });
};

/** A kill-switch flag file that never exists. */
export const NEVER_PAUSED = () => join(home.home, "never-paused");

export const run = <TValue, TError>(
  effect: Parameters<typeof runLocal<TValue, TError>>[1],
): Promise<TValue> => runLocal(home, effect);

/** Runs with extra variables for the fake systemctl. */
export const runWith = <TValue, TError>(
  environment: Readonly<Record<string, string>>,
  effect: Parameters<typeof runLocal<TValue, TError>>[1],
): Promise<TValue> =>
  runLocal(
    { ...home, environment: { ...home.environment, ...environment } },
    effect,
  );

export const rootPath = () => join(home.home, ".maia");

/** The release the `current` link names: the one the service runs. */
export const linkedRelease = async (): Promise<string> => {
  const target = await readlink(join(rootPath(), "current"));
  return target.replace(/^versions\//u, "");
};

export const readManifest = async (): Promise<unknown> =>
  JSON.parse(await readFile(join(rootPath(), "install.json"), "utf8"));

export const resetSystemctlLog = () =>
  writeFile(join(home.home, "systemctl.log"), "");

export const artifactsWith = (helper: string, cli = CLI) =>
  Effect.all({
    agent: readAgentPackage(BUNDLE),
    bundle: hashFile(BUNDLE),
    cli: hashFile(cli),
    helper: hashFile(helper),
    main: hashFile(join(BIN, "maia-node-main.mjs")),
    runtime: hashFile(process.execPath),
  }).pipe(Effect.map((files) => ({ ...files, maiaVersion })));

/** The probe's view of the temporary root, on the recorded Linux host. */
export const factsNow = () =>
  probeHost({
    // The recorded host has no executors. Keeping discovery inside the
    // fixture stops planning from hashing the runner's installed CLIs.
    executables: {
      claude: join(home.home, "bin", "claude"),
      codex: join(home.home, "bin", "codex"),
    },
    profile: PROFILE,
    root: ROOT,
  }).pipe(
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

export const planFor = (helper: string, cli?: string) =>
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

export const lockOf = (plan: InstallPlan) => ({
  ...plan.lock,
  root: plan.root,
});

export const activateOnly = (plan: InstallPlan) =>
  withInstallLock(lockOf(plan), (nonce) => activateRelease(plan, nonce));

export const stageAndActivate = (plan: InstallPlan) =>
  withInstallLock(lockOf(plan), (nonce) =>
    uploadRelease(plan, nonce).pipe(
      Effect.andThen(verifyRelease(plan, nonce)),
      Effect.andThen(activateRelease(plan, nonce)),
    ),
  );

/** The Node unit's calls. */
export const nodeCalls = async (host = home.home) => {
  const log = await readFile(join(host, "systemctl.log"), "utf8").catch(
    () => "",
  );
  return log.split("\n").filter((call) => call && !call.includes("helpers-"));
};
