import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  access,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { runProcess } from "../../release/index.js";
import { fakeSource } from "../../testing/release-fixture.js";
import { platformLayer } from "../testing/host.js";

import type { UpdaterConfig } from "./config.js";
import type { LivePlatform } from "./live.js";
import { runUpdate, type UpdateOperations } from "./run.js";
import {
  type Fake,
  fake,
  KEY_A,
  MINUTE,
  NEXT,
  node,
  OLD,
  outcomes,
  savedState,
  scratch,
  scratchPath,
  seedRepair,
  setPolicy,
  TARGET,
} from "./testing/fake-updater.js";
import { type TarEntry, tarOf } from "./testing/tar.js";
import { runWebStep } from "./web.js";

beforeEach(async () => {
  scratch.directory = await mkdtemp(join(tmpdir(), "maia-web-step-"));
});

afterEach(async () => {
  await rm(scratch.directory, { force: true, recursive: true });
});

const PACK_SCRIPT = fileURLToPath(
  new URL("../../../../../scripts/release/web-release.mjs", import.meta.url),
);

/**
 * A stand-in for the swap program, a small shell script. It keeps the live
 * and the previous release in two files beside it, logs every call in
 * `swap.log`, and acts as `swap.mode` says: `ok` (default), `busy` (exit 75
 * on every call), `busy-swap` (exit 75 on a swap), `fail` (a swap ends with
 * status 1 and a line on stderr), `wrong` (a swap reports another release
 * live), `hang` (every call waits, after it wrote `swap.started`).
 */
const SWAP = String.raw`#!/bin/sh
here="$(dirname "$0")"
printf '%s\n' "$*" >> "$here/swap.log"
mode="$(cat "$here/swap.mode" 2>/dev/null || echo ok)"
live="$(cat "$here/swap.live" 2>/dev/null)"
previous="$(cat "$here/swap.previous" 2>/dev/null)"
case "$mode" in
  busy) exit 75 ;;
  hang) touch "$here/swap.started"; exec sleep 300 ;;
esac
if [ "$1" = --status ]; then
  printf 'version=%s\nprevious=%s\n' "$live" "$previous"
  exit 0
fi
case "$mode" in
  busy-swap) exit 75 ;;
  fail) echo "no space left on device" >&2; exit 1 ;;
  wrong) printf 'version=other\nprevious=%s\n' "$live"; exit 0 ;;
esac
printf '%s' "$live" > "$here/swap.previous"
printf '%s' "$(basename "$1")" > "$here/swap.live"
printf 'version=%s\nprevious=%s\n' "$(basename "$1")" "$live"
`;

const releasesPath = (): string => scratchPath("releases");
const swapPath = (): string => scratchPath("swap");
const stagedManifest = (version: string): string =>
  scratchPath(join("staged", version, "maia-node.release.json"));
const assetOf = (version: string): string => `maia-web-${version}.tgz`;

/** The calls the swap program got, one argument list per line. */
const swapCalls = async (): Promise<string[]> => {
  try {
    const log = await readFile(scratchPath("swap.log"), "utf8");
    return log.split("\n").filter((line) => line !== "");
  } catch {
    return [];
  }
};

/** The sorted names in a folder; none when it does not exist. */
const entriesOf = async (path: string): Promise<string[]> => {
  try {
    const names = await readdir(path);
    return names.toSorted();
  } catch {
    return [];
  }
};

const readText = (path: string): Promise<string> => readFile(path, "utf8");

const sha256Of = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

/** The archive of a web release: the files below `package/`, as the packer writes them. */
const archiveOf = (version: string, extra: readonly TarEntry[] = []): Buffer =>
  tarOf([
    {
      data: `{"version":"${version}"}\n`,
      name: "package/maia-web.release.json",
    },
    { data: "server", name: "package/apps/web/server.js" },
    { data: "main", name: "package/apps/web/.next/static/chunks/main.js" },
    ...extra,
  ]);

const digestFields = (version: string) => {
  const archive = archiveOf(version);
  return {
    asset: assetOf(version),
    bytes: archive.byteLength,
    sha256: sha256Of(archive),
    version,
  };
};

const digestText = (version: string): string =>
  `${JSON.stringify(digestFields(version))}\n`;

/** Puts the swap program and what it reports live in the test's folder. */
const arrange = (live: string, previous: string) =>
  Effect.promise(async () => {
    await writeFile(swapPath(), SWAP);
    await chmod(swapPath(), 0o755);
    await writeFile(scratchPath("swap.live"), live);
    await writeFile(scratchPath("swap.previous"), previous);
  });

const swapMode = (mode: string) =>
  Effect.promise(() => writeFile(scratchPath("swap.mode"), mode));

/** Puts a digest file beside the manifest of the release the Node package would stage. */
const stageDigest = (version: string, text: string) =>
  Effect.promise(async () => {
    await mkdir(dirname(stagedManifest(version)), { recursive: true });
    await writeFile(
      join(dirname(stagedManifest(version)), "maia-web.release.digest.json"),
      text,
    );
  });

type World = {
  /** The assets the step asked the source for, in order. */
  readonly fetched: string[];
  readonly source: ReturnType<typeof fakeSource>;
};

/**
 * The swap program with `live` and `previous` reported live, the staged digest
 * of each release in `versions` and a source that serves their archives.
 */
const world = (versions: readonly string[], live = "", previous = "") =>
  Effect.gen(function* () {
    yield* arrange(live, previous);
    yield* Effect.forEach(
      versions,
      (version) => stageDigest(version, digestText(version)),
      { discard: true },
    );
    const fetched: string[] = [];
    const source = fakeSource(
      new Map(
        versions.map((version) => [
          version,
          new Map([[assetOf(version), archiveOf(version)]]),
        ]),
      ),
      {},
      fetched,
    );
    return { fetched, source } satisfies World;
  });

const webConfig = (): UpdaterConfig => ({
  nodes: [node("a")],
  soakMinutes: 60,
  web: { releases: releasesPath(), swap: swapPath() },
});

const operationsOf = (
  host: Fake,
  source: World["source"],
): UpdateOperations<LivePlatform> => {
  const stage = (version: string) =>
    Effect.suspend(() => {
      host.calls.push(`stage ${version}`);
      return Effect.succeed(stagedManifest(version));
    });
  return {
    ...host.operations,
    stage,
    web: (request) =>
      runWebStep({ ...request, stage: stage(request.version) }).pipe(
        Effect.provide(source),
      ),
  };
};

const tickWeb = (
  host: Fake,
  source: World["source"],
  options: { readonly config?: UpdaterConfig; readonly state?: string } = {},
) =>
  runUpdate({
    config: options.config ?? webConfig(),
    operations: operationsOf(host, source),
    stateFile: scratchPath(options.state ?? "state.json"),
  }).pipe(Effect.provide(platformLayer));

/**
 * Waits for the marker a started program writes. The test clock does not move
 * a program that runs outside it, and each look at the file system is a real
 * round trip, so a bounded run of looks needs no timer.
 */
const untilExists = (path: string) =>
  Effect.tryPromise(() => access(path)).pipe(
    Effect.retry({ times: 200_000 }),
    Effect.orDie,
  );

const stagings = (host: Fake): string[] =>
  host.calls.filter((call) => call.startsWith("stage "));

const savedJson = (): unknown => JSON.parse(savedState());

/** A release folder as an earlier step left it: the files the swap program reads. */
const releaseFolder = (name: string, marker = true) =>
  Effect.promise(async () => {
    await mkdir(join(releasesPath(), name), { recursive: true });
    await writeFile(join(releasesPath(), name, "server.js"), name);
    if (marker) {
      await writeFile(
        join(releasesPath(), name, "maia-web.release.json"),
        `{"version":"${name}"}\n`,
      );
    }
  });

/** What is wrong with a digest file, and its text. */
type DigestCase = readonly [problem: string, text: string];

const BAD_DIGESTS: readonly DigestCase[] = [
  ["a fifth key", JSON.stringify({ ...digestFields(TARGET), extra: true })],
  [
    "a missing key",
    JSON.stringify({ ...digestFields(TARGET), bytes: undefined }),
  ],
  [
    "another release",
    JSON.stringify({ ...digestFields(TARGET), version: NEXT }),
  ],
  [
    "another asset",
    JSON.stringify({ ...digestFields(TARGET), asset: assetOf(NEXT) }),
  ],
  ["a short hash", JSON.stringify({ ...digestFields(TARGET), sha256: "abc" })],
  [
    "an upper-case hash",
    JSON.stringify({
      ...digestFields(TARGET),
      sha256: digestFields(TARGET).sha256.toUpperCase(),
    }),
  ],
  ["no bytes", JSON.stringify({ ...digestFields(TARGET), bytes: 0 })],
  [
    "a fractional size",
    JSON.stringify({ ...digestFields(TARGET), bytes: 1.5 }),
  ],
  ["text that is not JSON", "not json"],
  ["an array", "[]"],
];

/** What the source serves for the release, and the digest file the Node package carries. */
type ServedCase = readonly [
  problem: string,
  served: Uint8Array,
  digest: string,
];

const MISMATCHES: readonly ServedCase[] = [
  [
    "bytes of another length",
    archiveOf(TARGET, [{ data: "evil", name: "package/evil.js" }]),
    digestText(TARGET),
  ],
  [
    "a digest of other bytes",
    archiveOf(TARGET),
    `${JSON.stringify({ ...digestFields(TARGET), sha256: "0".repeat(64) })}\n`,
  ],
];

/** How the swap program misbehaves, the mode that makes it so, and what the report says. */
type SwapFault = readonly [problem: string, mode: string, detail: string];

const SWAP_FAULTS: readonly SwapFault[] = [
  [
    "reports another release live",
    "wrong",
    `The swap program reported other live, not ${TARGET}.`,
  ],
  [
    "ends with a status",
    "fail",
    "The swap program ended with status 1: no space left on device",
  ],
];

describe("web step", () => {
  it.effect(
    "swaps to the release the Node runs, unpacked into the releases folder",
    () =>
      Effect.gen(function* () {
        const host = fake({ a: TARGET });
        const { fetched, source } = yield* world([TARGET], OLD);
        yield* TestClock.adjust(5 * MINUTE);
        const report = yield* tickWeb(host, source);
        expect(outcomes(report)).toEqual(["a:current"]);
        expect(report.web).toEqual({
          detail: `Web release ${TARGET} is live.`,
          outcome: "swapped",
        });
        const folder = join(releasesPath(), TARGET);
        expect(yield* Effect.promise(() => swapCalls())).toEqual([
          "--status",
          folder,
        ]);
        expect(fetched).toEqual([`asset ${TARGET} ${assetOf(TARGET)}`]);
        expect(yield* Effect.promise(() => entriesOf(releasesPath()))).toEqual([
          TARGET,
        ]);
        expect(
          yield* Effect.promise(() =>
            readText(join(folder, "apps/web/server.js")),
          ),
        ).toBe("server");
        expect(
          yield* Effect.promise(() =>
            readText(join(folder, "apps/web/.next/static/chunks/main.js")),
          ),
        ).toBe("main");
        expect((yield* Effect.promise(() => stat(folder))).mode & 0o077).toBe(
          0,
        );
        expect(savedJson()).toMatchObject({
          web: { live: { at: 5 * MINUTE, version: TARGET } },
        });
        expect(savedJson()).not.toHaveProperty("web.failure");
      }),
  );

  it.effect("does nothing when the swap program reports the release live", () =>
    Effect.gen(function* () {
      const host = fake({ a: TARGET });
      const { fetched, source } = yield* world([TARGET], TARGET);
      const report = yield* tickWeb(host, source);
      expect(report.web).toEqual({
        detail: `Web release ${TARGET} is live.`,
        outcome: "current",
      });
      expect(yield* Effect.promise(() => swapCalls())).toEqual(["--status"]);
      expect(fetched).toEqual([]);
      expect(stagings(host)).toEqual([]);
      expect(yield* Effect.promise(() => entriesOf(releasesPath()))).toEqual(
        [],
      );
      expect(savedJson()).toMatchObject({
        web: { live: { version: TARGET } },
      });
    }),
  );

  it.effect("keeps the time of the run that first saw the release live", () =>
    Effect.gen(function* () {
      const host = fake({ a: TARGET });
      const { source } = yield* world([TARGET], TARGET);
      yield* TestClock.adjust(5 * MINUTE);
      yield* tickWeb(host, source);
      yield* TestClock.adjust(15 * MINUTE);
      const report = yield* tickWeb(host, source);
      expect(report.web?.outcome).toBe("current");
      expect(savedJson()).toMatchObject({
        available: { checkedAt: 20 * MINUTE },
        web: { live: { at: 5 * MINUTE, version: TARGET } },
      });
    }),
  );

  it.effect("forgets a failure once the release is live", () =>
    Effect.gen(function* () {
      const host = fake({ a: TARGET });
      const { source } = yield* world([TARGET], OLD);
      yield* swapMode("fail");
      yield* tickWeb(host, source);
      expect(savedJson()).toMatchObject({
        web: { failure: { attempts: 1, version: TARGET } },
      });
      yield* Effect.promise(() => writeFile(scratchPath("swap.live"), TARGET));
      const report = yield* tickWeb(host, source);
      expect(report.web?.outcome).toBe("current");
      expect(savedJson()).not.toHaveProperty("web.failure");
    }),
  );

  it.effect(
    "says none for a release that ships no web app, writes no release and stages it once",
    () =>
      Effect.gen(function* () {
        const host = fake({ a: TARGET });
        const { fetched, source } = yield* world([], OLD);
        const report = yield* tickWeb(host, source);
        expect(report.web).toEqual({
          detail: "This release ships no web app.",
          outcome: "none",
        });
        expect(yield* Effect.promise(() => swapCalls())).toEqual(["--status"]);
        expect(fetched).toEqual([]);
        expect(yield* Effect.promise(() => entriesOf(releasesPath()))).toEqual(
          [],
        );
        expect(savedJson()).toMatchObject({ web: { none: TARGET } });
        expect(savedJson()).not.toHaveProperty("web.failure");
        const again = yield* tickWeb(host, source);
        expect(again.web?.outcome).toBe("none");
        expect(stagings(host)).toEqual([`stage ${TARGET}`]);
        expect(yield* Effect.promise(() => swapCalls())).toEqual([
          "--status",
          "--status",
        ]);
      }),
  );

  it.effect.each(BAD_DIGESTS)(
    "refuses a web digest file with %s and fetches nothing",
    ([, text]) =>
      Effect.gen(function* () {
        const host = fake({ a: TARGET });
        const { fetched, source } = yield* world([TARGET], OLD);
        yield* stageDigest(TARGET, text);
        const report = yield* tickWeb(host, source);
        expect(report.web?.outcome).toBe("failed");
        expect(report.web?.detail).toContain("web digest file of the release");
        expect(fetched).toEqual([]);
        expect(yield* Effect.promise(() => swapCalls())).toEqual(["--status"]);
        expect(yield* Effect.promise(() => entriesOf(releasesPath()))).toEqual(
          [],
        );
        expect(savedJson()).toMatchObject({
          web: { failure: { attempts: 1, version: TARGET } },
        });
      }),
  );

  it.effect("refuses a digest file that is too large to be one", () =>
    Effect.gen(function* () {
      const host = fake({ a: TARGET });
      const { fetched, source } = yield* world([TARGET], OLD);
      yield* stageDigest(TARGET, ` ${" ".repeat(5000)}${digestText(TARGET)}`);
      const report = yield* tickWeb(host, source);
      expect(report.web?.detail).toBe(
        "The web digest file of the release is not a small file.",
      );
      expect(fetched).toEqual([]);
    }),
  );

  it.effect.each(MISMATCHES)(
    "writes nothing and fails when the file served holds %s",
    ([, served, digest]) =>
      Effect.gen(function* () {
        const host = fake({ a: TARGET });
        yield* arrange(OLD, "");
        yield* stageDigest(TARGET, digest);
        const fetched: string[] = [];
        const source = fakeSource(
          new Map([[TARGET, new Map([[assetOf(TARGET), served]])]]),
          {},
          fetched,
        );
        const report = yield* tickWeb(host, source);
        expect(report.web).toEqual({
          detail: `${assetOf(TARGET)} does not match the digest in the Node package; nothing was written.`,
          outcome: "failed",
        });
        expect(fetched).toEqual([`asset ${TARGET} ${assetOf(TARGET)}`]);
        expect(yield* Effect.promise(() => entriesOf(releasesPath()))).toEqual(
          [],
        );
        expect(yield* Effect.promise(() => swapCalls())).toEqual(["--status"]);
        expect(savedJson()).toMatchObject({
          web: { failure: { attempts: 1, version: TARGET } },
        });
      }),
  );

  it.effect(
    "reports busy and counts no failure while another swap runs, then swaps without fetching again",
    () =>
      Effect.gen(function* () {
        const host = fake({ a: TARGET });
        const { fetched, source } = yield* world([TARGET], OLD);
        yield* swapMode("busy-swap");
        const busy = yield* tickWeb(host, source);
        expect(busy.web?.outcome).toBe("busy");
        expect(savedJson()).not.toHaveProperty("web");
        expect(fetched).toHaveLength(1);
        expect(yield* Effect.promise(() => entriesOf(releasesPath()))).toEqual([
          TARGET,
        ]);
        yield* swapMode("ok");
        const swapped = yield* tickWeb(host, source);
        expect(swapped.web?.outcome).toBe("swapped");
        expect(fetched).toHaveLength(1);
      }),
  );

  it.effect("reports busy when the status call finds the swap locked", () =>
    Effect.gen(function* () {
      const host = fake({ a: TARGET });
      const { fetched, source } = yield* world([TARGET], OLD);
      yield* swapMode("busy");
      const report = yield* tickWeb(host, source);
      expect(report.web?.outcome).toBe("busy");
      expect(fetched).toEqual([]);
      expect(savedJson()).not.toHaveProperty("web");
    }),
  );

  it.effect(
    "counts each failed swap, stops at three, and starts again for another release",
    () =>
      Effect.gen(function* () {
        const { fetched, source } = yield* world([TARGET, NEXT], OLD);
        yield* swapMode("fail");
        const host = fake({ a: TARGET });
        yield* Effect.forEach(
          [1, 2, 3],
          (attempts) =>
            Effect.gen(function* () {
              const report = yield* tickWeb(host, source);
              expect(report.web).toEqual({
                detail:
                  "The swap program ended with status 1: no space left on device",
                outcome: "failed",
              });
              expect(savedJson()).toMatchObject({
                web: {
                  failure: {
                    attempts,
                    text: "The swap program ended with status 1: no space left on device",
                    version: TARGET,
                  },
                },
              });
              yield* TestClock.adjust(15 * MINUTE);
            }),
          { discard: true },
        );
        expect(fetched).toHaveLength(1);
        expect(stagings(host)).toHaveLength(3);
        yield* swapMode("ok");
        const stopped = yield* tickWeb(host, source);
        expect(stopped.web?.outcome).toBe("failed");
        expect(stopped.web?.detail).toContain(
          `Web release ${TARGET} failed 3 times and is not tried again until the Node runs another release`,
        );
        expect(stagings(host)).toHaveLength(3);
        expect(
          (yield* Effect.promise(() => swapCalls())).filter(
            (call) => call !== "--status",
          ),
        ).toEqual(
          Array.from({ length: 3 }, () => join(releasesPath(), TARGET)),
        );
        expect(savedJson()).toMatchObject({
          web: { failure: { attempts: 3, version: TARGET } },
        });
        const newer = fake({ a: TARGET }, {}, NEXT);
        const moved = yield* tickWeb(newer, source);
        expect(outcomes(moved)).toEqual(["a:updated"]);
        expect(moved.web?.outcome).toBe("swapped");
        expect(fetched).toEqual([
          `asset ${TARGET} ${assetOf(TARGET)}`,
          `asset ${NEXT} ${assetOf(NEXT)}`,
        ]);
        expect(savedJson()).toMatchObject({
          web: { live: { version: NEXT } },
        });
        expect(savedJson()).not.toHaveProperty("web.failure");
      }),
  );

  it.effect.each(SWAP_FAULTS)(
    "fails when the swap program %s",
    ([, mode, detail]) =>
      Effect.gen(function* () {
        const host = fake({ a: TARGET });
        const { source } = yield* world([TARGET], OLD);
        yield* swapMode(mode);
        const report = yield* tickWeb(host, source);
        expect(report.web).toEqual({ detail, outcome: "failed" });
      }),
  );

  it.effect("fails, and says so, when the swap program is not there", () =>
    Effect.gen(function* () {
      const host = fake({ a: TARGET });
      const { fetched, source } = yield* world([TARGET], OLD);
      yield* Effect.promise(() => rm(swapPath()));
      const report = yield* tickWeb(host, source);
      expect(report.web?.outcome).toBe("failed");
      expect(report.web?.detail).toContain("Could not run maia-web-swap");
      expect(fetched).toEqual([]);
    }),
  );

  it.effect("kills a swap program that outlasts its deadline", () =>
    Effect.gen(function* () {
      const host = fake({ a: TARGET });
      const { source } = yield* world([TARGET], OLD);
      yield* swapMode("hang");
      const fiber = yield* Effect.forkChild(tickWeb(host, source));
      yield* untilExists(scratchPath("swap.started"));
      yield* TestClock.adjust(151 * 1000);
      const report = yield* Fiber.join(fiber);
      expect(report.web).toEqual({
        detail:
          "Could not run maia-web-swap: it did not finish within its deadline.",
        outcome: "failed",
      });
    }),
  );

  it.effect("does not fetch again a release folder that is already there", () =>
    Effect.gen(function* () {
      const host = fake({ a: TARGET });
      const { fetched, source } = yield* world([TARGET], OLD);
      yield* releaseFolder(TARGET);
      const report = yield* tickWeb(host, source);
      expect(report.web?.outcome).toBe("swapped");
      expect(fetched).toEqual([]);
      expect(
        yield* Effect.promise(() =>
          readText(join(releasesPath(), TARGET, "server.js")),
        ),
      ).toBe(TARGET);
    }),
  );

  it.effect(
    "serves the release the Node's record names, whatever the update policy holds back",
    () =>
      Effect.gen(function* () {
        const host = fake({ a: OLD });
        const { fetched, source } = yield* world([OLD, TARGET], "");
        yield* Effect.promise(() =>
          writeFile(
            scratchPath("state.json"),
            JSON.stringify({
              nodes: { [KEY_A]: { reachedAt: 0, version: OLD } },
            }),
          ),
        );
        yield* setPolicy("manual");
        const report = yield* tickWeb(host, source);
        expect(outcomes(report)).toEqual(["a:available"]);
        expect(report.web?.outcome).toBe("swapped");
        expect(fetched).toEqual([`asset ${OLD} ${assetOf(OLD)}`]);
        expect(stagings(host)).toEqual([`stage ${OLD}`]);
        expect(
          yield* Effect.promise(() => readText(scratchPath("swap.live"))),
        ).toBe(OLD);
      }),
  );

  it.effect(
    "is skipped for a Node whose release the updater has not recorded",
    () =>
      Effect.gen(function* () {
        const host = fake({ a: OLD });
        const { source } = yield* world([OLD, TARGET], "");
        yield* setPolicy("manual");
        const report = yield* tickWeb(host, source);
        expect(outcomes(report)).toEqual(["a:available"]);
        expect(report).not.toHaveProperty("web");
        expect(yield* Effect.promise(() => swapCalls())).toEqual([]);
      }),
  );

  it.effect("is skipped while updates are paused", () =>
    Effect.gen(function* () {
      const host = fake({ a: TARGET }, { paused: true });
      const { fetched, source } = yield* world([TARGET], OLD);
      const report = yield* tickWeb(host, source);
      expect(report).toEqual({ nodes: [], paused: true });
      expect(yield* Effect.promise(() => swapCalls())).toEqual([]);
      expect(fetched).toEqual([]);
    }),
  );

  it.effect("is skipped when the config does not ask for the web app", () =>
    Effect.gen(function* () {
      const host = fake({ a: TARGET });
      const { fetched, source } = yield* world([TARGET], OLD);
      const report = yield* tickWeb(host, source, {
        config: { nodes: [node("a")], soakMinutes: 60 },
      });
      expect(report).not.toHaveProperty("web");
      expect(yield* Effect.promise(() => swapCalls())).toEqual([]);
      expect(fetched).toEqual([]);
    }),
  );

  it.effect("is skipped when no local Node is on the list", () =>
    Effect.gen(function* () {
      const host = fake({ a: TARGET });
      const { source } = yield* world([TARGET], OLD);
      const report = yield* tickWeb(host, source, {
        config: {
          ...webConfig(),
          nodes: [{ host: "worker.example", name: "a" }],
        },
      });
      expect(report).not.toHaveProperty("web");
      expect(yield* Effect.promise(() => swapCalls())).toEqual([]);
    }),
  );

  it.effect(
    "is skipped when the Node does not answer ready on its release",
    () =>
      Effect.gen(function* () {
        const host = fake({ a: TARGET }, { notReady: "a" });
        const { source } = yield* world([TARGET], OLD);
        const report = yield* tickWeb(host, source);
        expect(report).not.toHaveProperty("web");
        expect(yield* Effect.promise(() => swapCalls())).toEqual([]);
      }),
  );

  it.effect("is skipped while the Node has an open repair", () =>
    Effect.gen(function* () {
      const host = fake({ a: TARGET });
      const { source } = yield* world([TARGET], OLD);
      yield* seedRepair(node("a"));
      const report = yield* tickWeb(host, source);
      expect(report).not.toHaveProperty("web");
      expect(yield* Effect.promise(() => swapCalls())).toEqual([]);
    }),
  );

  it.effect(
    "removes the other release folders and staging leftovers, and keeps the live one, the previous one and anything it did not make",
    () =>
      Effect.gen(function* () {
        const host = fake({ a: TARGET });
        const { source } = yield* world([TARGET], OLD, "0.9.0");
        yield* Effect.forEach(
          [OLD, "0.9.0", "0.8.0"],
          (name) => releaseFolder(name),
          { discard: true },
        );
        yield* releaseFolder("1.2.3", false);
        yield* releaseFolder("notes", false);
        yield* Effect.promise(async () => {
          await mkdir(join(releasesPath(), ".staging-left"), {
            recursive: true,
          });
          await writeFile(
            join(releasesPath(), ".staging-left", "partial"),
            "half",
          );
          await writeFile(join(releasesPath(), "0.6.0"), "a file");
          await mkdir(scratchPath("outside"), { recursive: true });
          await writeFile(scratchPath("outside/maia-web.release.json"), "{}");
          await symlink(scratchPath("outside"), join(releasesPath(), "0.7.0"));
        });
        const report = yield* tickWeb(host, source);
        expect(report.web?.outcome).toBe("swapped");
        expect(yield* Effect.promise(() => entriesOf(releasesPath()))).toEqual(
          [OLD, "0.6.0", "0.7.0", "1.2.3", "notes", TARGET].toSorted(),
        );
        expect(
          (yield* Effect.promise(() =>
            lstat(join(releasesPath(), "0.7.0")),
          )).isSymbolicLink(),
        ).toBe(true);
        expect(
          yield* Effect.promise(() => entriesOf(scratchPath("outside"))),
        ).toEqual(["maia-web.release.json"]);
      }),
  );

  it.effect(
    "leaves every Node record and outcome as a run without the web app made them",
    () =>
      Effect.gen(function* () {
        const { source } = yield* world([TARGET], OLD);
        yield* swapMode("fail");
        const plain = yield* tickWeb(fake({ a: OLD }), source, {
          config: { nodes: [node("a")], soakMinutes: 60 },
          state: "plain.json",
        });
        const withWeb = yield* tickWeb(fake({ a: OLD }), source, {
          state: "with-web.json",
        });
        expect(outcomes(plain)).toEqual(["a:updated"]);
        expect(plain).not.toHaveProperty("web");
        expect(withWeb.web?.outcome).toBe("failed");
        expect(JSON.stringify(withWeb.nodes)).toBe(JSON.stringify(plain.nodes));
        const withoutWeb = (name: string): string =>
          JSON.stringify(
            JSON.parse(readFileSync(scratchPath(name), "utf8")),
            (key, value: unknown) => (key === "web" ? undefined : value),
          );
        expect(withoutWeb("with-web.json")).toBe(withoutWeb("plain.json"));
        expect(readFileSync(scratchPath("with-web.json"), "utf8")).toContain(
          '"failure"',
        );
      }),
  );

  it.effect(
    "installs an archive the release packer made, links included, from the digest it wrote",
    () =>
      Effect.gen(function* () {
        const host = fake({ a: TARGET });
        yield* arrange(OLD, "");
        const standalone = scratchPath("standalone");
        const packed = scratchPath("packed");
        const pnpm = "node_modules/.pnpm/pkg@1/node_modules/pkg";
        const aim = `../../../${pnpm}`;
        yield* Effect.promise(async () => {
          await mkdir(join(standalone, "apps/web/.next/static/chunks"), {
            recursive: true,
          });
          await mkdir(join(standalone, "apps/web/node_modules"), {
            recursive: true,
          });
          await mkdir(join(standalone, pnpm), { recursive: true });
          await writeFile(join(standalone, "apps/web/server.js"), "server");
          await writeFile(
            join(standalone, "apps/web/.next/static/chunks/main.js"),
            "main",
          );
          await writeFile(join(standalone, pnpm, "index.js"), "index");
          await symlink(aim, join(standalone, "apps/web/node_modules/pkg"));
        });
        const ran = yield* runProcess(
          "web-release",
          ChildProcess.make(
            process.execPath,
            [
              PACK_SCRIPT,
              "pack",
              "--standalone",
              standalone,
              "--version",
              TARGET,
              "--directory",
              packed,
            ],
            { stderr: "pipe", stdin: "ignore", stdout: "pipe" },
          ),
          "60 seconds",
        ).pipe(Effect.provide(platformLayer));
        expect(ran.exitCode).toBe(0);
        const archive = yield* Effect.promise(() =>
          readFile(join(packed, assetOf(TARGET))),
        );
        yield* stageDigest(
          TARGET,
          yield* Effect.promise(() =>
            readText(join(packed, "maia-web.release.digest.json")),
          ),
        );
        const source = fakeSource(
          new Map([[TARGET, new Map([[assetOf(TARGET), archive]])]]),
          {},
        );
        const report = yield* tickWeb(host, source);
        expect(report.web?.outcome).toBe("swapped");
        const folder = join(releasesPath(), TARGET);
        expect(
          yield* Effect.promise(() =>
            readlink(join(folder, "apps/web/node_modules/pkg")),
          ),
        ).toBe(aim);
        expect(
          yield* Effect.promise(() =>
            readText(join(folder, "apps/web/node_modules/pkg/index.js")),
          ),
        ).toBe("index");
        expect(
          yield* Effect.promise(() =>
            readText(join(folder, "maia-web.release.json")),
          ),
        ).toContain(TARGET);
      }),
  );
});
