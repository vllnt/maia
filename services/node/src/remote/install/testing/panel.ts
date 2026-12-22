import { type ChildProcess, spawn } from "node:child_process";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect } from "effect";
import { afterEach } from "vitest";

import { builtNodeHomeEnvironment } from "../../../testing/built-node-environment.js";
import { type HostFacts, planInstall } from "../../host/index.js";
import { supportedFacts } from "../../testing/facts.js";
import {
  makeTestHome,
  removeTestHome,
  type TestHome,
} from "../../testing/host.js";
import { readReleaseArtifacts } from "../artifacts/index.js";
import { probeHost } from "../step/index.js";

const BIN = fileURLToPath(new URL("../../../../dist/bin/", import.meta.url));
const CLI = fileURLToPath(
  new URL("../../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const AGENT = fileURLToPath(
  new URL("../../../../../../packages/agent/", import.meta.url),
);
const PROFILE = "panel-test";
const ROOT = { kind: "home", segments: [".maia"] } as const;

const homes: TestHome[] = [];
const roots: string[] = [];
const children = new Set<ChildProcess>();

/** The worker package, copied from the workspace into the stage. */
const copyAgent = async (stage: string) => {
  const agent = join(stage, "node_modules/@maiaos/agent");
  await mkdir(agent, { recursive: true });
  await Promise.all(
    ["package.json", "README.md", "dist"].map((entry) =>
      cp(join(AGENT, entry), join(agent, entry), { recursive: true }),
    ),
  );
};

/** The build's release manifest, without its panel entries when `panel` is off. */
const stageManifest = async (stage: string, panel: boolean) => {
  const manifest = JSON.parse(
    await readFile(join(BIN, "maia-node.release.json"), "utf8"),
  ) as { artifacts: { role: string }[] };
  if (panel) {
    await cp(join(BIN, "panel"), join(stage, "panel"), { recursive: true });
  } else {
    manifest.artifacts = manifest.artifacts.filter(
      ({ role }) => role !== "panel",
    );
  }
  await writeFile(
    join(stage, "maia-node.release.json"),
    JSON.stringify(manifest),
  );
};

/**
 * The Node's build as `readReleaseArtifacts` reads it: the launcher, bundle,
 * helper, panel and release manifest of `dist/bin`, the CLI and the worker
 * package. Without a panel, the build stands in for a release made before the
 * panel shipped: the manifest lists none and the folder holds none.
 */
export const stageBuild = async (options: { readonly panel: boolean }) => {
  const stage = await mkdtemp(join(tmpdir(), "maia-panel-stage-"));
  roots.push(stage);
  await Promise.all(
    ["maia-node.mjs", "maia-node-main.mjs", "maia-process-host-linux-x64"].map(
      (name) => copyFile(join(BIN, name), join(stage, name)),
    ),
  );
  await copyFile(CLI, join(stage, "maia.mjs"));
  await copyAgent(stage);
  await stageManifest(stage, options.panel);
  return stage;
};

/** A host of its own, so no case reads another's release. */
export const newHome = async () => {
  const home = await makeTestHome();
  homes.push(home);
  return home;
};

/** The probe's view of the test home, on the recorded Linux host. */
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
      }),
    ),
  );

export const planForPanel = (stage: string) =>
  Effect.gen(function* () {
    const artifacts = yield* readReleaseArtifacts({
      releaseManifest: join(stage, "maia-node.release.json"),
      runtime: process.execPath,
    });
    const outcome = planInstall({
      artifacts,
      facts: yield* factsNow(),
      request: { host: "local", keepReleases: 2, profile: PROFILE },
    });
    return outcome._tag === "Ready"
      ? outcome.plan
      : yield* Effect.die(new Error(JSON.stringify(outcome.blockers)));
  });

const parseLine = (line: string): unknown => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};

/** The origin the Node's ready record names, once `output` holds that record. */
const readyOrigin = (output: string): unknown => {
  const ready = output
    .split("\n")
    .map((line) => parseLine(line))
    .find(
      (record) =>
        typeof record === "object" &&
        record !== null &&
        Reflect.get(record, "kind") === "maia.node-api.ready",
    );
  return Reflect.get(Reflect.get(ready ?? {}, "endpoint") ?? {}, "origin");
};

const waitForOrigin = (child: ChildProcess): Promise<string> =>
  new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      reject(new Error("The installed Node did not become ready."));
    }, 20_000);
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      const origin = readyOrigin(output);
      if (typeof origin !== "string") return;
      clearTimeout(timer);
      resolve(origin);
    });
    child.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("The installed Node exited before it was ready."));
    });
  });

/**
 * Starts the Node from an installed release folder, in test mode, on a state
 * folder of its own. No test variable names a panel build, so what it serves
 * is what the release folder holds.
 */
export const startInstalledNode = async (release: string): Promise<string> => {
  const state = await mkdtemp(join(tmpdir(), "maia-panel-node-"));
  roots.push(state);
  const child = spawn(
    process.execPath,
    [join(release, "maia-node.mjs"), "--desktop", "--json"],
    {
      env: {
        ...process.env,
        ...builtNodeHomeEnvironment(join(state, "maia-home"), state),
        ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
        ["MAIA_NODE_TEST_PANEL_DIRECTORY"]: "",
        ["MAIA_TEST_MODE"]: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  children.add(child);
  child.stderr?.resume();
  return waitForOrigin(child);
};

export const usePanelCleanup = (): void => {
  afterEach(async () => {
    children.forEach((child) => child.kill("SIGKILL"));
    children.clear();
    await Promise.all([
      ...homes.splice(0).map(removeTestHome),
      ...roots
        .splice(0)
        .map((root) => rm(root, { force: true, recursive: true })),
    ]);
  });
};
