import {
  chmod,
  mkdir,
  readdir,
  readFile,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect, type Layer } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { expect } from "vitest";

import { type ReleaseSource, runProcess } from "../../../release/index.js";
import { platformLayer } from "../../testing/host.js";
import type { LivePlatform } from "../live.js";
import type { UpdateOperations } from "../run.js";
import { runWebStep } from "../web.js";

import { type Fake, scratchPath } from "./fake-updater.js";

const PACK_SCRIPT = fileURLToPath(
  new URL("../../../../../../scripts/release/web-release.mjs", import.meta.url),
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

export const releasesPath = (): string => scratchPath("releases");
export const swapPath = (): string => scratchPath("swap");
export const stagedManifest = (version: string): string =>
  scratchPath(join("staged", version, "maia-node.release.json"));
export const assetOf = (version: string): string => `maia-web-${version}.tgz`;

/** The calls the swap program got, one argument list per line. */
export const swapCalls = async (): Promise<string[]> => {
  try {
    const log = await readFile(scratchPath("swap.log"), "utf8");
    return log.split("\n").filter((line) => line !== "");
  } catch {
    return [];
  }
};

/** The sorted names in a folder; none when it does not exist. */
export const entriesOf = async (path: string): Promise<string[]> => {
  try {
    const names = await readdir(path);
    return names.toSorted();
  } catch {
    return [];
  }
};

/** Puts the swap program and what it reports live in the test's folder. */
export const arrange = (live: string, previous: string) =>
  Effect.promise(async () => {
    await writeFile(swapPath(), SWAP);
    await chmod(swapPath(), 0o755);
    await writeFile(scratchPath("swap.live"), live);
    await writeFile(scratchPath("swap.previous"), previous);
  });

export const swapMode = (mode: string) =>
  Effect.promise(() => writeFile(scratchPath("swap.mode"), mode));

/** Puts a digest file beside the manifest of the release the Node package would stage. */
export const stageDigest = (version: string, text: string) =>
  Effect.promise(async () => {
    await mkdir(dirname(stagedManifest(version)), { recursive: true });
    await writeFile(
      join(dirname(stagedManifest(version)), "maia-web.release.digest.json"),
      text,
    );
  });

/** The stood-in Node operations with the real web step on top, fed by the release source. */
export const operationsOf = (
  host: Fake,
  source: Layer.Layer<ReleaseSource>,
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

const PNPM_PACKAGE = "node_modules/.pnpm/pkg@1/node_modules/pkg";

/** Where the one link in the packed tree points. */
const LINK_AIM = `../../../${PNPM_PACKAGE}`;

/** Writes a small web app tree with one link, as the web build leaves it. */
const writeStandalone = (standalone: string) =>
  Effect.promise(async () => {
    await mkdir(join(standalone, "apps/web/.next/static/chunks"), {
      recursive: true,
    });
    await mkdir(join(standalone, "apps/web/node_modules"), {
      recursive: true,
    });
    await mkdir(join(standalone, PNPM_PACKAGE), { recursive: true });
    await writeFile(join(standalone, "apps/web/server.js"), "server");
    await writeFile(
      join(standalone, "apps/web/.next/static/chunks/main.js"),
      "main",
    );
    await writeFile(join(standalone, PNPM_PACKAGE, "index.js"), "index");
    await symlink(LINK_AIM, join(standalone, "apps/web/node_modules/pkg"));
  });

/** Runs the release packer over a web app tree. */
const runPacker = (standalone: string, version: string, packed: string) =>
  runProcess(
    "web-release",
    ChildProcess.make(
      process.execPath,
      [
        PACK_SCRIPT,
        "pack",
        "--standalone",
        standalone,
        "--version",
        version,
        "--directory",
        packed,
      ],
      { stderr: "pipe", stdin: "ignore", stdout: "pipe" },
    ),
    "60 seconds",
  ).pipe(Effect.provide(platformLayer));

/**
 * Packs a small web app tree with one link through the release packer, as the
 * release does: the archive, the digest text the packer wrote and the target
 * of the link.
 */
export const packRelease = (version: string) =>
  Effect.gen(function* () {
    const standalone = scratchPath(`standalone-${version}`);
    const packed = scratchPath(`packed-${version}`);
    yield* writeStandalone(standalone);
    const ran = yield* runPacker(standalone, version, packed);
    expect(ran.exitCode).toBe(0);
    return yield* Effect.promise(async () => ({
      aim: LINK_AIM,
      archive: await readFile(join(packed, assetOf(version))),
      digest: await readFile(
        join(packed, "maia-web.release.digest.json"),
        "utf8",
      ),
    }));
  });
