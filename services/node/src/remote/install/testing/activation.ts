import { readFile, readlink, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { expect } from "vitest";

import {
  type InstallPlan,
  MANAGED_HEADER,
  renderActivateScript,
} from "../../host/index.js";
import { makeTestHome, removeTestHome, runLocal } from "../../testing/host.js";
import { uploadRelease, verifyRelease } from "../staging.js";
import { runStep, withInstallLock } from "../step/index.js";

import {
  helperA,
  helperB,
  lockOf,
  nodeCalls,
  planFor,
  PROFILE,
  stageAndActivate,
} from "./local-install.js";

/** Everything a running service reads, as one value to compare before and after. */
const readOrAbsent = (path: string) =>
  readFile(path, "utf8").catch(() => "absent");

export const serviceFiles = async (freshHome: string, plan: InstallPlan) => {
  const root = join(freshHome, ".maia");
  const read = readOrAbsent;
  return {
    bridge: await read(plan.service.launcherPath),
    link: await readlink(join(root, "current")).catch(() => "absent"),
    manifest: await read(join(root, "install.json")),
    unit: await read(plan.service.unitPath),
  };
};

export const restartCalls = async (freshHome: string) => {
  const calls = await nodeCalls(freshHome);
  return calls.filter((call) => call.includes(" restart ")).length;
};

/**
 * The older layout: a unit and a bridge that each name the release, no
 * `current` link and no entry script.
 */
export const olderLayout = async (freshHome: string, plan: InstallPlan) => {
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
export const releaseOf = (text: string, link: string): string =>
  text.includes("/current/launch")
    ? link.replace(/^versions\//u, "")
    : (/\/versions\/([^/\s']+)\//u.exec(text)?.[1] ?? "none");

/** The activation script of `plan`. */
export const activationOf = (plan: InstallPlan, nonce: string) => {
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
    rename: lines.findLastIndex((line) => line.includes('mv "$rename_link"')),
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
export const interruptAt = (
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
export const retryAfterCut = async (marker: string) => {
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
