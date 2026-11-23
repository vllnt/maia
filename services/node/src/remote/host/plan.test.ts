import { describe, expect, it } from "vitest";

import { supportedFacts } from "../testing/facts.js";

import {
  assessHost,
  assessSessionSocketRoom,
  currentManifest,
} from "./assessment.js";
import type { HostFacts } from "./facts.js";
import { type InstallManifest, writeInstallManifest } from "./manifest.js";
import {
  type InstallPlan,
  packageDigest,
  planInstall,
  planRollback,
  type ReleaseArtifacts,
  releaseIdFor,
} from "./plan.js";

const digest = (character: string) => character.repeat(64);

const artifacts = (
  version = "0.0.0",
  bundle = "a",
  cli = "f",
): ReleaseArtifacts => {
  const files = [
    { bytes: 10, path: "dist/managed-worker/main.js", sha256: digest("d") },
  ];
  return {
    agent: {
      bytes: 10,
      files,
      root: "/build/agent",
      sha256: packageDigest(files),
    },
    bundle: {
      bytes: 3_000_000,
      path: "/build/maia-node.mjs",
      sha256: digest(bundle),
    },
    cli: { bytes: 350_000, path: "/build/maia.mjs", sha256: digest(cli) },
    helper: {
      bytes: 60_000,
      path: "/build/maia-process-host-linux-x64",
      sha256: digest("b"),
    },
    maiaVersion: version,
    main: {
      bytes: 4_000_000,
      path: "/build/maia-node-main.mjs",
      sha256: digest("main"),
    },
    runtime: { bytes: 126_000_000, path: "/build/node", sha256: digest("c") },
  };
};

const PANEL_FILES = [
  { bytes: 20, path: "index.html", sha256: digest("1") },
  { bytes: 90, path: "assets/index-abc.js", sha256: digest("2") },
];

const withPanel = (
  release: ReleaseArtifacts,
  files = PANEL_FILES,
): ReleaseArtifacts => ({
  ...release,
  panel: {
    bytes: files.reduce((sum, file) => sum + file.bytes, 0),
    files,
    root: "/build/panel",
  },
});

const request = { host: "node-a", keepReleases: 2, profile: "dev-s10" };
const root = "/home/ubuntu/.maia-dev/s10";

const ready = (facts: HostFacts, release = artifacts()): InstallPlan => {
  const outcome = planInstall({ artifacts: release, facts, request });
  if (outcome._tag !== "Ready") throw new TypeError(JSON.stringify(outcome));
  return outcome.plan;
};

const ids = (manifest: InstallManifest) =>
  manifest.releases.map((release) => release.id);

const installed = (manifest: InstallManifest): HostFacts =>
  supportedFacts({
    manifest: writeInstallManifest(manifest),
    root,
    rootState: "maia",
    runtimes: [...new Set(manifest.releases.map((release) => release.runtime))],
    versions: manifest.releases.map((release) => release.id),
  });

describe("install plan", () => {
  it("is deterministic and content-addressed", () => {
    const facts = supportedFacts({ root });
    expect(ready(facts)).toEqual(ready(facts));
    expect(releaseIdFor(artifacts())).toMatch(/^0\.0\.0-[0-9a-f]{12}$/u);
    expect(releaseIdFor(artifacts("0.0.0", "e"))).not.toBe(
      releaseIdFor(artifacts()),
    );
    expect(releaseIdFor(artifacts("0.0.0", "a", "e"))).not.toBe(
      releaseIdFor(artifacts()),
    );
  });

  it("keeps the id of a release that ships no panel", () => {
    // Pinned from before releases carried a panel: an unchanged release must
    // keep the directory it already has on a host.
    expect(releaseIdFor(artifacts())).toBe("0.0.0-1dc2e7f364c2");
  });

  it("names a release with a panel by the panel's files, whatever their order", () => {
    const id = releaseIdFor(withPanel(artifacts()));
    expect(id).not.toBe(releaseIdFor(artifacts()));
    expect(releaseIdFor(withPanel(artifacts(), PANEL_FILES.toReversed()))).toBe(
      id,
    );
    const changed = [
      { bytes: 20, path: "index.html", sha256: digest("3") },
      { bytes: 90, path: "assets/index-abc.js", sha256: digest("2") },
    ];
    expect(releaseIdFor(withPanel(artifacts(), changed))).not.toBe(id);
  });

  it("plans the panel's files with the release and counts them in the upload", () => {
    const facts = supportedFacts({ root });
    const without = ready(facts);
    const plan = ready(facts, withPanel(artifacts()));
    expect(plan.release.panel).toEqual(withPanel(artifacts()).panel);
    expect(plan.uploadBytes - without.uploadBytes).toBe(110);
    expect(without.release).not.toHaveProperty("panel");
  });

  it("reads back the manifest for the nightly and canary the pipeline publishes", () => {
    // The npm dist-tags nightly and canary on 2026-10-23.
    const nightly = ready(
      supportedFacts({ root }),
      artifacts("0.1.0-nightly.20261023.14"),
    );
    const canary = ready(
      installed(nightly.manifest),
      artifacts("0.1.0-canary.2", "e"),
    );
    expect(canary.manifest.active).toMatch(/^0\.1\.0-canary\.2-[0-9a-f]{12}$/u);
    expect(canary.manifest.previous).toMatch(
      /^0\.1\.0-nightly\.20261023\.14-[0-9a-f]{12}$/u,
    );
    expect(currentManifest(installed(canary.manifest))).toEqual(
      canary.manifest,
    );
  });

  it("upgrades a manifest saved in another key order and compares against its probed bytes", () => {
    const saved =
      ' { "unit": "maia-node-dev-s10.service", "schema": "maia.remote-install/v1", "releases": [ { "runtime": "node-cccccccccccc", "id": "0.0.0-aaaaaaaaaaaa" } ], "profile": "dev-s10", "createdRoot": true, "active": "0.0.0-aaaaaaaaaaaa", "note": "kept by hand" } ';
    const plan = ready(
      supportedFacts({
        manifest: saved,
        root,
        rootState: "maia",
        runtimes: ["node-cccccccccccc"],
        versions: ["0.0.0-aaaaaaaaaaaa"],
      }),
      artifacts("0.1.0"),
    );
    expect(plan.mode).toBe("upgrade");
    expect(plan.manifest.previous).toBe("0.0.0-aaaaaaaaaaaa");
    expect(plan.lock.probedManifest).toBe(saved);
    expect(writeInstallManifest(plan.manifest)).not.toContain("kept by hand");
  });

  it("stages the CLI with a bin/maia launcher first on the unit's PATH", () => {
    const plan = ready(supportedFacts({ root }));
    const id = releaseIdFor(artifacts());
    expect(plan.release.files.map(({ mode, name }) => [name, mode])).toEqual([
      ["maia-node.mjs", "0600"],
      ["maia-node-main.mjs", "0600"],
      ["maia-process-host-linux-x64", "0700"],
      ["maia.mjs", "0600"],
    ]);
    expect(plan.release.cli).toEqual({
      path: `${root}/versions/${id}/bin/maia`,
      sha256: digest("f"),
    });
    expect(plan.service.environment).toContainEqual([
      "PATH",
      `${root}/versions/${id}/bin:${root}/runtime/node-cccccccccccc/bin:/usr/local/bin:/usr/bin:/bin`,
    ]);
  });

  it("lays out a first install under the root and pins the unit to it", () => {
    const plan = ready(supportedFacts({ root }));
    const id = releaseIdFor(artifacts());
    expect(plan.mode).toBe("install");
    expect(plan.release).toMatchObject({
      directory: `${root}/versions/${id}`,
      upload: true,
    });
    expect(plan.runtime).toMatchObject({
      directory: `${root}/runtime/node-cccccccccccc`,
      upload: true,
    });
    expect(plan.service.execStart).toEqual([
      `${root}/runtime/node-cccccccccccc/bin/node`,
      `${root}/versions/${id}/maia-node.mjs`,
      "--desktop",
      "--profile",
      "dev-s10",
    ]);
    expect(plan.service.unitPath).toBe(
      "/home/ubuntu/.config/systemd/user/maia-node-dev-s10.service",
    );
    expect(plan.service.helperUnitPath).toBe(
      "/home/ubuntu/.config/systemd/user/maia-helpers-dev-s10.service",
    );
    expect(plan.manifest).toEqual({
      active: id,
      createdRoot: true,
      profile: "dev-s10",
      releases: [{ id, runtime: "node-cccccccccccc" }],
      schema: "maia.remote-install/v1",
      unit: "maia-node-dev-s10.service",
    });
    expect(plan.uploadBytes).toBe(
      3_000_000 + 4_000_000 + 60_000 + 350_000 + 10 + 126_000_000,
    );
  });

  it("uploads nothing again for the release that already runs", () => {
    const first = ready(supportedFacts({ root }));
    const again = ready(installed(first.manifest));
    expect(again.mode).toBe("reinstall");
    expect(again.release.upload).toBe(false);
    expect(again.runtime.upload).toBe(false);
    expect(again.uploadBytes).toBe(0);
    expect(again.manifest).toEqual(first.manifest);
    expect(again.prune).toEqual({ releases: [], runtimes: [] });
  });

  it("keeps the previous release and prunes beyond --keep", () => {
    const first = ready(supportedFacts({ root }));
    const second = ready(installed(first.manifest), artifacts("0.1.0"));
    expect(second.mode).toBe("upgrade");
    expect(second.runtime.upload).toBe(false);
    expect(second.manifest.previous).toBe(first.manifest.active);
    const third = ready(installed(second.manifest), artifacts("0.2.0"));
    expect(third.manifest.releases.map((release) => release.id)).toEqual([
      second.manifest.active,
      third.manifest.active,
    ]);
    expect(third.prune).toEqual({
      releases: [first.manifest.active],
      runtimes: [],
    });
  });

  it("records a release before it runs and drops one only after pruning", () => {
    const first = ready(supportedFacts({ root }));
    expect(first.lock).toEqual({
      seed: {
        createdRoot: true,
        profile: "dev-s10",
        releases: [],
        schema: "maia.remote-install/v1",
        unit: "maia-node-dev-s10.service",
      },
    });
    const second = ready(installed(first.manifest), artifacts("0.1.0"));
    const facts = installed(second.manifest);
    const third = ready(facts, artifacts("0.2.0"));
    expect(third.lock).toEqual({ probedManifest: facts.manifest });
    expect(third.stagedManifest.active).toBe(second.manifest.active);
    expect(ids(third.stagedManifest)).toEqual([
      first.manifest.active,
      second.manifest.active,
      third.manifest.active,
    ]);
    expect(third.activeManifest).toEqual({
      ...third.manifest,
      releases: third.stagedManifest.releases,
    });
    expect(ids(third.manifest)).toEqual([
      second.manifest.active,
      third.manifest.active,
    ]);
  });

  it("drops releases a failed install left listed without a directory", () => {
    const first = ready(supportedFacts({ root }));
    const active = first.manifest.releases[0];
    if (active === undefined) throw new TypeError("no release");
    const gone = { id: "0.0.9-aaaaaaaaaaaa", runtime: active.runtime };
    const lone = { id: "0.0.8-bbbbbbbbbbbb", runtime: "node-dddddddddddd" };
    const manifest = {
      ...first.manifest,
      releases: [gone, lone, active],
    };
    const facts = supportedFacts({
      manifest: writeInstallManifest(manifest),
      root,
      rootState: "maia",
      runtimes: [active.runtime, lone.runtime],
      versions: [active.id],
    });
    const next = ready(facts, artifacts("0.1.0"));
    expect(ids(next.stagedManifest)).toEqual([
      lone.id,
      active.id,
      next.release.id,
    ]);
    expect(ids(next.manifest)).toEqual([active.id, next.release.id]);
    expect(next.prune).toEqual({
      releases: [gone.id, lone.id],
      runtimes: [lone.runtime],
    });
  });

  it("stops before any write when the manifest would list too many releases", () => {
    const releases = Array.from({ length: 16 }, (_, index) => ({
      id: `0.0.${String(index)}-aaaaaaaaaaaa`,
      runtime: "node-cccccccccccc",
    }));
    const facts = installed({
      active: releases[15]?.id ?? "",
      createdRoot: true,
      profile: "dev-s10",
      releases,
      schema: "maia.remote-install/v1",
      unit: "maia-node-dev-s10.service",
    });
    const outcome = planInstall({
      artifacts: artifacts("0.1.0"),
      facts,
      request,
    });
    expect(outcome).toMatchObject({
      _tag: "Blocked",
      blockers: [{ code: "too_many_releases" }],
    });
  });

  it("adopts the kept state of an uninstalled profile", () => {
    const retained = installed({
      createdRoot: true,
      profile: "dev-s10",
      releases: [],
      schema: "maia.remote-install/v1",
      unit: "maia-node-dev-s10.service",
    });
    const plan = ready(retained);
    expect(plan.mode).toBe("install");
    expect(plan.manifest.createdRoot).toBe(true);
    expect(plan.manifest).not.toHaveProperty("previous");
  });

  it("blocks without changing anything when the disk is too small", () => {
    const outcome = planInstall({
      artifacts: artifacts(),
      facts: supportedFacts({ diskAvailableBytes: 100_000_000, root }),
      request,
    });
    expect(outcome).toMatchObject({
      _tag: "Blocked",
      blockers: [{ code: "disk_space_low" }],
    });
  });

  it("refuses a new install whose root would push a Claude Session's sandbox sockets over the Unix limit", () => {
    const fits = `/home/ubuntu/${"r".repeat(17)}`;
    const over = `/home/ubuntu/${"r".repeat(18)}`;
    expect(
      planInstall({
        artifacts: artifacts(),
        facts: supportedFacts({ root: fits }),
        request,
      })._tag,
    ).toBe("Ready");
    const outcome = planInstall({
      artifacts: artifacts(),
      facts: supportedFacts({ root: over }),
      request,
    });
    expect(outcome).toMatchObject({
      _tag: "Blocked",
      blockers: [
        {
          code: "root_too_long",
          message: expect.stringContaining("108 bytes"),
          remedy: expect.stringContaining("shorter --root"),
        },
      ],
    });
  });

  it("keeps managing a root that already runs, however long it is", () => {
    const longRoot = `/home/ubuntu/${"r".repeat(27)}`;
    const first = ready(supportedFacts({ root }));
    const facts = { ...installed(first.manifest), root: longRoot };
    expect(assessSessionSocketRoom(facts)).toHaveLength(1);
    expect(
      planInstall({
        artifacts: artifacts("0.0.0", "e"),
        facts,
        request,
      }),
    ).toMatchObject({ _tag: "Ready", plan: { mode: "upgrade" } });
    expect(
      assessHost(facts, request.profile).map(({ code }) => code),
    ).not.toContain("root_too_long");
  });

  it("refuses an invalid keep count", () => {
    expect(
      planInstall({
        artifacts: artifacts(),
        facts: supportedFacts({ root }),
        request: { ...request, keepReleases: 1 },
      }),
    ).toMatchObject({
      _tag: "Blocked",
      blockers: [{ code: "request_invalid" }],
    });
  });
});

describe("rollback plan", () => {
  it("swaps to the installed previous release", () => {
    const first = ready(supportedFacts({ root }));
    const second = ready(installed(first.manifest), artifacts("0.1.0"));
    const rollback = planRollback(installed(second.manifest));
    expect(rollback).toMatchObject({
      _tag: "Ready",
      manifest: {
        active: first.manifest.active,
        previous: second.manifest.active,
      },
    });
    if (rollback._tag !== "Ready") return;
    expect(rollback.service.execStart[1]).toBe(
      `${root}/versions/${first.manifest.active ?? ""}/maia-node.mjs`,
    );
  });

  it("puts the previous release's CLI on the PATH, never the one it leaves", () => {
    const first = ready(supportedFacts({ root }));
    const second = ready(installed(first.manifest), artifacts("0.1.0"));
    const path = second.service.environment.find(([name]) => name === "PATH");
    const facts = installed(second.manifest);
    const rollback = planRollback({
      ...facts,
      unit: { ...facts.unit, path: path?.[1] ?? "" },
    });
    if (rollback._tag !== "Ready") throw new TypeError(rollback.message);
    expect(rollback.service.environment).toContainEqual([
      "PATH",
      `${root}/versions/${first.manifest.active ?? ""}/bin:${root}/runtime/node-cccccccccccc/bin:/usr/local/bin:/usr/bin:/bin`,
    ]);
  });

  it("refuses when the previous release is gone", () => {
    const first = ready(supportedFacts({ root }));
    const second = ready(installed(first.manifest), artifacts("0.1.0"));
    const facts = installed(second.manifest);
    expect(
      planRollback({
        ...facts,
        versions: facts.versions.filter((id) => id !== first.manifest.active),
      }),
    ).toMatchObject({ _tag: "Blocked" });
    expect(planRollback(installed(first.manifest))).toMatchObject({
      _tag: "Blocked",
    });
  });
});
