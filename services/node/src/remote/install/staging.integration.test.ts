import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import { prepareWorkerMcp } from "../../harness/worker-mcp/index.js";
import {
  type InstallPlan,
  MANAGED_HEADER,
  renderUploadScript,
} from "../host/index.js";
import { runLocal } from "../testing/host.js";

import { uploadRelease, verifyRelease } from "./staging.js";
import { uploadFile, withInstallLock } from "./step/index.js";
import {
  execute,
  factsNow,
  helperA,
  helperB,
  home,
  linkedRelease,
  lockOf,
  maiaVersion,
  nodeCalls,
  planFor as planLocalRelease,
  PROFILE,
  readManifest,
  resetSystemctlLog,
  rootPath,
  run,
  stageAndActivate,
  SYMBOLIC_LINK,
  UNIT,
  useLocalInstall,
} from "./testing/local-install.js";
import {
  newHome,
  planForPanel,
  stageBuild,
  startInstalledNode,
  usePanelCleanup,
} from "./testing/panel.js";

vi.setConfig({ testTimeout: 60_000 });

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

describe("a remote install carries the local panel", () => {
  usePanelCleanup();
  const planFor = planForPanel;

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

describe("remote install steps on a local host", () => {
  useLocalInstall();
  const planFor = planLocalRelease;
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
    const config = join(first.service.workingDirectory, "config.toml");
    expect(await readFile(config, "utf8")).toBe("");
    const written = await lstat(config);
    expect(written.mode & 0o777).toBe(0o600);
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
    expect(await nodeCalls()).toEqual([
      "--user daemon-reload",
      `--user is-enabled --quiet ${UNIT}`,
      `--user enable ${UNIT}`,
      `--user reset-failed ${UNIT}`,
      `--user restart ${UNIT}`,
    ]);
    expect(await readdir(rootPath())).not.toContain(".install-lock");
  });

  it("lets worker MCP launch the release's own CLI on its runtime, whatever node or maia leads PATH", async () => {
    // An executor's interpreter and a stale maia ahead of everything, as
    // nvm's or ~/.local/bin's are on a host: the launch must use neither.
    const executors = join(home.home, "executor-bin");
    await mkdir(executors, { mode: 0o700 });
    await Promise.all(
      ["node", "maia"].map((name) =>
        writeFile(join(executors, name), "#!/bin/sh\nexit 70\n", {
          mode: 0o700,
        }),
      ),
    );
    const worktree = join(home.home, "worktree");
    await mkdir(join(worktree, "tmp"), { recursive: true });
    const runtime = join(first.runtime.directory, "bin", "node");
    const workerLaunch = await Effect.runPromise(
      prepareWorkerMcp({
        cli: {
          entries: [join(first.release.directory, "maia.mjs")],
          node: runtime,
        },
        credential: { credentialFile: "/c", origin: "http://127.0.0.1:1" },
        temporaryDirectory: join(worktree, "tmp"),
        worktree,
      }),
    );
    expect(workerLaunch.args.slice(3)).toEqual([
      await realpath(runtime),
      await realpath(join(first.release.directory, "maia.mjs")),
      "mcp",
      "--worker",
      "--credential-file",
      "/c",
      "--origin",
      "http://127.0.0.1:1",
    ]);
    // The exact launch, asking the CLI its version instead of serving MCP.
    const version = await execute(
      workerLaunch.command,
      [...workerLaunch.args.slice(0, 5), "--json", "version"],
      { env: { ["PATH"]: `${executors}:/usr/bin:/bin` } },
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
    expect(await nodeCalls()).toEqual([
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
});
