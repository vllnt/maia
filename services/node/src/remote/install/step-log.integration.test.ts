import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect, Logger } from "effect";
import { describe, expect, it, vi } from "vitest";

import { type HostFacts, planInstall } from "../host/index.js";
import { supportedFacts } from "../testing/facts.js";
import { makeTestHome, removeTestHome, runLocal } from "../testing/host.js";

import { hashFile, readAgentPackage } from "./artifacts.js";
import { NodeDrain } from "./drain.js";
import { RemoteInstallError } from "./error.js";
import {
  activateRelease,
  applyWithRollback,
  uploadRelease,
  verifyRelease,
} from "./install.js";
import {
  NodeHealth,
  probeHost,
  type ReadyReport,
  withInstallLock,
} from "./steps.js";

vi.setConfig({ testTimeout: 60_000 });

const BIN = fileURLToPath(new URL("../../../dist/bin/", import.meta.url));
const BUNDLE = join(BIN, "maia-node.mjs");
const CLI = fileURLToPath(
  new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const PROFILE = "dev-test";
const ROOT = { kind: "home", segments: [".maia"] } as const;

const planFor = (helper: string) =>
  Effect.gen(function* () {
    const manifest = yield* Effect.promise(() =>
      readFile(join(BIN, "maia-node.release.json"), "utf8"),
    );
    const artifacts = yield* Effect.all({
      agent: readAgentPackage(BUNDLE),
      bundle: hashFile(BUNDLE),
      cli: hashFile(CLI),
      helper: hashFile(helper),
      main: hashFile(join(BIN, "maia-node-main.mjs")),
      runtime: hashFile(process.execPath),
    });
    const local = yield* probeHost({ profile: PROFILE, root: ROOT });
    const facts: HostFacts = supportedFacts({
      home: local.home,
      root: local.root,
      rootState: local.rootState,
      runtimes: local.runtimes,
      ...(local.current === undefined ? {} : { current: local.current }),
      unit: local.unit,
      versions: local.versions,
      ...(local.manifest === undefined ? {} : { manifest: local.manifest }),
    });
    const outcome = planInstall({
      artifacts: {
        ...artifacts,
        maiaVersion: /"version": "([^"]+)"/u.exec(manifest)?.[1] ?? "",
      },
      facts,
      request: { host: "local", keepReleases: 2, profile: PROFILE },
    });
    return outcome._tag === "Ready"
      ? outcome.plan
      : yield* Effect.die(new Error(JSON.stringify(outcome.blockers)));
  });

/** Installs release A, so a later plan for B is an upgrade. */
const installBaseline = (helper: string) =>
  Effect.gen(function* () {
    const first = yield* planFor(helper);
    yield* withInstallLock({ ...first.lock, root: first.root }, (nonce) =>
      uploadRelease(first, nonce).pipe(
        Effect.andThen(verifyRelease(first, nonce)),
        Effect.andThen(activateRelease(first, nonce)),
      ),
    );
  });

/** The logged steps of an upgrade on a host of its own; `lost` names a Session that does not come back. */
const upgradeSteps = async (lost?: string) => {
  const host = await makeTestHome();
  const helperA = join(host.home, "helper-a");
  const helperB = join(host.home, "helper-b");
  await writeFile(helperA, "helper release A\n");
  await writeFile(helperB, "helper release B\n");
  const active = {
    ...host,
    environment: { ...host.environment, ["MAIA_FAKE_ACTIVE_STATE"]: "active" },
  };
  try {
    await runLocal(active, installBaseline(helperA));
    const plan = await runLocal(active, planFor(helperB));
    expect(plan.mode).toBe("upgrade");
    const steps: string[] = [];
    const collect = Logger.make(({ message }) => {
      // The durations vary; the step names and states do not.
      steps.push(
        [message]
          .flat()
          .map(String)
          .join(" ")
          .replace(/ ms=\d+$/u, ""),
      );
    });
    let checks = 0;
    const result = await runLocal(
      active,
      applyWithRollback(ROOT, plan, join(host.home, "never-paused")).pipe(
        Effect.provideService(NodeHealth, {
          awaitReady: () => Effect.succeed({} as ReadyReport),
          awaitSessions: () =>
            lost !== undefined && (checks += 1) === 1
              ? Effect.fail(
                  new RemoteInstallError({
                    code: "not_ready",
                    message: `${lost} is no longer alive`,
                  }),
                )
              : Effect.void,
          listSessions: () =>
            Effect.succeed(new Map(lost === undefined ? [] : [[lost, "idle"]])),
        }),
        Effect.provideService(NodeDrain, () => Effect.void),
        Effect.provide(Logger.layer([collect])),
        Effect.result,
      ),
    );
    return { result, steps };
  } finally {
    await removeTestHome(host);
  }
};

describe("the steps an install logs", () => {
  it("logs each step of an upgrade in order, with the restore point before the drain", async () => {
    const { steps } = await upgradeSteps();
    expect(steps.filter((step) => step.endsWith("state=start"))).toEqual([
      "step=upload state=start",
      "step=verify state=start",
      "step=restore-point state=start",
      "step=drain state=start",
      "step=swap state=start",
      "step=ready state=start",
      "step=prune state=start",
    ]);
    expect(steps.at(-1)).toBe("step=prune state=ok");
    expect(steps.join("\n")).not.toContain("failed");
  });

  it("logs a rollback as ok when it succeeded, after the step that failed", async () => {
    const { result, steps } = await upgradeSteps("session_gone");
    expect(result._tag === "Failure" && result.failure.code).toBe(
      "rolled_back",
    );
    // The lost Session fails the readiness step, then the rollback works.
    expect(steps).toContain("step=ready state=failed");
    expect(steps).not.toContain("step=ready state=ok");
    expect(steps).toContain("step=rollback state=start");
    expect(steps.at(-1)).toBe("step=rollback state=ok");
    expect(steps).not.toContain("step=prune state=start");
  });
});
