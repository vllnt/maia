import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { builtNodeHeadroomEnvironment } from "../../testing/built-node-environment.js";
import {
  type HostFacts,
  type InstallPlan,
  planInstall,
} from "../host/index.js";
import { supportedFacts } from "../testing/facts.js";
import {
  makeTestHome,
  removeTestHome,
  runLocal,
  type TestHome,
} from "../testing/host.js";

import { readReleaseArtifacts } from "./artifacts.js";
import { uploadRelease, verifyRelease } from "./install.js";
import { probeHost, withInstallLock } from "./steps.js";

vi.setConfig({ testTimeout: 60_000 });

const BIN = fileURLToPath(new URL("../../../dist/bin/", import.meta.url));
const CLI = fileURLToPath(
  new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const AGENT = fileURLToPath(
  new URL("../../../../../packages/agent/", import.meta.url),
);
const PROFILE = "panel-test";
const ROOT = { kind: "home", segments: [".maia"] } as const;

const homes: TestHome[] = [];
const roots: string[] = [];
const children = new Set<ChildProcess>();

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

/**
 * The Node's build as `readReleaseArtifacts` reads it: the launcher, bundle,
 * helper, panel and release manifest of `dist/bin`, the CLI and the worker
 * package. Without a panel, the build stands in for a release made before the
 * panel shipped: the manifest lists none and the folder holds none.
 */
const stageBuild = async (options: { readonly panel: boolean }) => {
  const stage = await mkdtemp(join(tmpdir(), "maia-panel-stage-"));
  roots.push(stage);
  await Promise.all(
    ["maia-node.mjs", "maia-node-main.mjs", "maia-process-host-linux-x64"].map(
      (name) => copyFile(join(BIN, name), join(stage, name)),
    ),
  );
  await copyFile(CLI, join(stage, "maia.mjs"));
  const agent = join(stage, "node_modules/@maiaos/agent");
  await mkdir(agent, { recursive: true });
  await Promise.all(
    ["package.json", "README.md", "dist"].map((entry) =>
      cp(join(AGENT, entry), join(agent, entry), { recursive: true }),
    ),
  );
  const manifest = JSON.parse(
    await readFile(join(BIN, "maia-node.release.json"), "utf8"),
  ) as { artifacts: { role: string }[] };
  if (options.panel) {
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
  return stage;
};

/** A host of its own, so no case reads another's release. */
const newHome = async () => {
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

const planFor = (stage: string) =>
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

/** Uploads the plan's release and moves it into place, as an install does before it activates. */
const place = (plan: InstallPlan) =>
  withInstallLock({ ...plan.lock, root: plan.root }, (nonce) =>
    uploadRelease(plan, nonce).pipe(Effect.andThen(verifyRelease(plan, nonce))),
  );

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** Every regular file below `directory`, as paths relative to it. */
const filesBelow = async (directory: string) => {
  const entries = await readdir(directory, { recursive: true });
  const files = await Promise.all(
    entries.map(async (entry) => ({
      entry,
      info: await lstat(join(directory, entry)),
    })),
  );
  return files.filter(({ info }) => info.isFile()).map(({ entry }) => entry);
};

const waitForOrigin = (child: ChildProcess): Promise<string> =>
  new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      reject(new Error("The installed Node did not become ready."));
    }, 20_000);
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      const ready = output
        .split("\n")
        .map((line): unknown => {
          try {
            return JSON.parse(line);
          } catch {
            return undefined;
          }
        })
        .find(
          (record) =>
            typeof record === "object" &&
            record !== null &&
            Reflect.get(record, "kind") === "maia.node-api.ready",
        );
      const origin: unknown = Reflect.get(
        Reflect.get(ready ?? {}, "endpoint") ?? {},
        "origin",
      );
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
const startInstalledNode = async (release: string): Promise<string> => {
  const state = await mkdtemp(join(tmpdir(), "maia-panel-node-"));
  roots.push(state);
  const child = spawn(
    process.execPath,
    [join(release, "maia-node.mjs"), "--desktop", "--json"],
    {
      env: {
        ...process.env,
        ...builtNodeHeadroomEnvironment,
        ["MAIA_NODE_COMPILE_CACHE"]: "0",
        ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
        ["MAIA_NODE_TEST_PANEL_DIRECTORY"]: "",
        ["MAIA_NODE_TEST_RUNTIME_ROOT"]: state,
        ["MAIA_TEST_MODE"]: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  children.add(child);
  child.stderr?.resume();
  return waitForOrigin(child);
};

describe("a remote install carries the local panel", () => {
  it("copies the panel the manifest lists into panel/ beside the bundle, owner-only, and lists it in SHA256SUMS", async () => {
    const home = await newHome();
    const stage = await stageBuild({ panel: true });
    const plan = await runLocal(home, planFor(stage));
    expect(plan.release.panel?.files.length).toBeGreaterThanOrEqual(2);
    await runLocal(home, place(plan));

    const installed = join(plan.release.directory, "panel");
    const files = await filesBelow(installed);
    expect(files.toSorted()).toEqual(
      (plan.release.panel?.files ?? []).map(({ path }) => path).toSorted(),
    );
    const sums = await readFile(
      join(plan.release.directory, "SHA256SUMS"),
      "utf8",
    );
    await Promise.all(
      files.map(async (file) => {
        const source = await readFile(join(stage, "panel", file));
        const placed = join(installed, file);
        expect(sha256(await readFile(placed))).toBe(sha256(source));
        expect(sums).toContain(`${sha256(source)}  panel/${file}\n`);
        const info = await lstat(placed);
        // The rules of the other release files: mode 0600, and a copy, never a
        // link to the staged build.
        expect(info.mode & 0o777).toBe(0o600);
        expect(info.nlink).toBe(1);
      }),
    );
    const folder = await lstat(installed);
    expect(folder.mode & 0o777).toBe(0o700);
  });

  it("serves /panel/ from the installed release folder", async () => {
    const home = await newHome();
    const stage = await stageBuild({ panel: true });
    const plan = await runLocal(home, planFor(stage));
    await runLocal(home, place(plan));

    const origin = await startInstalledNode(plan.release.directory);
    const response = await fetch(`${origin}/panel/`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    const page = await response.text();
    expect(page.toLowerCase()).toContain("<!doctype html");
  });

  it("refuses a panel file that changed after the plan, and places no release", async () => {
    const home = await newHome();
    const stage = await stageBuild({ panel: true });
    const plan = await runLocal(home, planFor(stage));
    const staged = await filesBelow(join(stage, "panel"));
    const asset = staged.find((file) => file.startsWith("assets/"));
    await writeFile(join(stage, "panel", asset ?? ""), "evil();\n");

    const error = await runLocal(
      home,
      withInstallLock({ ...plan.lock, root: plan.root }, (nonce) =>
        uploadRelease(plan, nonce),
      ).pipe(Effect.flip),
    );
    expect(error).toMatchObject({ code: "step_failed" });
    expect(error.detail).toBe("An uploaded file does not match its SHA-256.");
    const versions = await readdir(join(plan.root, "versions"));
    expect(versions).not.toContain(plan.release.id);
  });

  it("installs a release whose manifest lists no panel, which answers 404 on /panel/", async () => {
    const home = await newHome();
    const stage = await stageBuild({ panel: false });
    const plan = await runLocal(home, planFor(stage));
    expect(plan.release).not.toHaveProperty("panel");
    await runLocal(home, place(plan));
    expect(await readdir(plan.release.directory)).not.toContain("panel");

    const origin = await startInstalledNode(plan.release.directory);
    const response = await fetch(`${origin}/panel/`);
    expect(response.status).toBe(404);
  });
});
