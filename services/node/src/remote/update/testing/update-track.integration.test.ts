import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { it } from "@effect/vitest";
import { connectNodeApi } from "@maiaos/sdk/node";
import { Clock, Effect, FileSystem, Schema } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, describe, expect } from "vitest";

import {
  interactionCliError,
  interactionCliResult,
  interactionTestPlatform,
  interactionTestProfile,
  runInteractionTestCli,
  startInteractionTestNode,
  stopInteractionTestNode,
} from "../../../testing/built-interaction.js";
import { readState } from "../state/index.js";

import { outcomes, scratch, scratchPath } from "./fake-updater.js";
import {
  KEY_A,
  R1,
  R2,
  startTrack,
  stateFileOf,
  updaterFolder,
} from "./update-track.js";
import { assetOf, entriesOf, releasesPath, swapCalls } from "./web-fixture.js";

/**
 * The update track on a local fixture release, end to end: a started Node
 * (the built executable), the built CLI for every step a person takes, the
 * updater's real files in the Node's state folder and its real run for each
 * tick, the real unpacker and digest check, and an archive the release packer
 * made. Stood in: the install of a Node, the release source and the swap
 * program. The test clock dates the updater's runs; the Node and the CLI run
 * on the real clock.
 */

beforeEach(async () => {
  scratch.directory = await mkdtemp(join(tmpdir(), "maia-update-track-"));
});

afterEach(async () => {
  await rm(scratch.directory, { force: true, recursive: true });
});

const TIMEOUT_MILLISECONDS = 60_000;
const live = TestClock.withLive;

/** The JSON null a check result carries for what the updater does not hold. */
const nil: null = JSON.parse("null");

const decodeRevision = Schema.decodeUnknownSync(
  Schema.Struct({ revision: Schema.String }),
);
const decodeReceipt = Schema.decodeUnknownSync(
  Schema.Struct({ receiptId: Schema.String.check(Schema.isMinLength(1)) }),
);
const decodeReceipts = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Struct({ items: Schema.Array(Schema.Unknown) }),
    }),
  ),
);

/** Starts a Node in a home of its own, runs `use` against it and stops it. */
const withNode = <TValue, TError, TContext>(
  use: (home: string) => Effect.Effect<TValue, TError, TContext>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const home = yield* fs.makeTempDirectoryScoped({
      directory: "/tmp",
      prefix: "m-ut-",
    });
    const node = yield* live(startInteractionTestNode(home, "track"));
    const connection = yield* Effect.tryPromise((signal) =>
      connectNodeApi({
        profile: interactionTestProfile,
        runtimeRootOverride: home,
        signal,
      }),
    );
    const secret = yield* fs.readFileString(
      connection.descriptor.credentialPath,
    );
    const credential = secret.trim();
    const outcome = yield* use(home);
    yield* live(stopInteractionTestNode(node, connection.client, [credential]));
    return outcome;
  }).pipe(Effect.scoped, Effect.provide(interactionTestPlatform));

const cli = (home: string, argv: readonly string[]) =>
  live(runInteractionTestCli(home, argv));

/** What a CLI call prints under `--json`, as the protocol result. */
const say = (home: string, argv: readonly string[]) =>
  cli(home, argv).pipe(Effect.map(interactionCliResult));

const update = (home: string, ...argv: readonly string[]) =>
  say(home, ["node", "update", ...argv]);

/** The count of receipts of `method` the Node holds. */
const receiptCount = (home: string, method: string) =>
  cli(home, ["receipt", "list", "--method", method]).pipe(
    Effect.map(({ stdout }) => decodeReceipts(stdout).result.items.length),
  );

/**
 * The same files in a valid archive of other bytes (an extra empty tar block).
 * The archive unpacks, but the digest does not name it.
 */
const repacked = (archive: Buffer): Uint8Array =>
  gzipSync(Buffer.concat([gunzipSync(archive), Buffer.alloc(1024)]));

/** The calls the swap program got besides its status questions. */
const swaps = Effect.promise(async () => {
  const calls = await swapCalls();
  return calls.filter((call) => call !== "--status");
});

describe("the update track on a fixture release", () => {
  it.effect(
    "walks one release from the channel to a live web app: policy, request, install, web swap and pause",
    () =>
      withNode((home) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          yield* TestClock.setTime(yield* live(Clock.currentTimeMillis));
          const { aim, channel, fetched, host, tick } = yield* startTrack(home);
          const folder = updaterFolder(home);
          const installs = () =>
            host.calls.filter((call) => call.startsWith("install "));

          const first = yield* tick;
          expect(outcomes(first)).toEqual(["a:current", "b:current"]);
          expect(first.web?.outcome).toBe("current");
          expect(yield* update(home, "status")).toEqual({
            blocking: [],
            blockingTotal: 0,
            idle: true,
            last: nil,
            method: "node.update.status",
            settings: nil,
            waiting: nil,
          });
          const { revision } = decodeRevision(
            yield* update(home, "policy", "show"),
          );
          expect(
            yield* update(
              home,
              "policy",
              "set",
              "manual",
              "--expected-revision",
              revision,
            ),
          ).toMatchObject({
            method: "node.update.policy.set",
            value: "manual",
          });
          const written = yield* fs.readFileString(
            join(folder, "update-policy"),
          );
          expect(written.trim()).toBe("manual");

          channel.version = R2;
          expect(outcomes(yield* tick)).toEqual(["a:available", "b:available"]);
          expect(installs()).toEqual([]);
          expect(yield* update(home, "check")).toMatchObject({
            available: R2,
            channel: "canary",
            node: "a",
            paused: nil,
            policy: { value: "manual" },
            requested: nil,
            web: { failure: nil, live: { version: R1 } },
          });

          expect(yield* update(home, "apply", "a", "--dry-run")).toMatchObject({
            from: R1,
            method: "node.update.apply.preview",
            node: "a",
            to: R2,
          });
          const quiet = yield* readState(stateFileOf(home));
          expect(quiet.nodes[KEY_A]?.requested).toBeUndefined();
          expect(yield* fs.exists(join(folder, "update-requested"))).toBe(
            false,
          );
          const confirmed = yield* update(home, "apply", "a", "--yes");
          expect(confirmed).toMatchObject({
            from: R1,
            method: "node.update.apply.confirm",
            node: "a",
            replayed: false,
            to: R2,
          });
          expect(decodeReceipt(confirmed).receiptId).not.toBe("");
          const asked = yield* readState(stateFileOf(home));
          expect(
            Object.values(asked.nodes).filter(({ requested }) => requested),
          ).toHaveLength(1);
          expect(asked.nodes[KEY_A]?.requested).toMatchObject({ version: R2 });
          expect(yield* fs.exists(join(folder, "update-requested"))).toBe(true);
          expect(yield* update(home, "check")).toMatchObject({
            requested: { version: R2 },
          });

          const second = yield* tick;
          expect(outcomes(second)).toEqual(["a:updated", "b:available"]);
          expect(second.web?.outcome).toBe("swapped");
          expect(installs()).toEqual([`install a ${R2}`]);
          expect(fetched).toEqual([`asset ${R2} ${assetOf(R2)}`]);
          expect(yield* swaps).toEqual([join(releasesPath(), R2)]);
          const release = join(releasesPath(), R2);
          expect(
            yield* Effect.promise(() => entriesOf(releasesPath())),
          ).toEqual([R2]);
          expect(
            yield* fs.readFileString(join(release, "apps/web/server.js")),
          ).toBe("server");
          expect(
            yield* fs.readLink(join(release, "apps/web/node_modules/pkg")),
          ).toBe(aim);
          expect(
            yield* fs.readFileString(
              join(release, "apps/web/node_modules/pkg/index.js"),
            ),
          ).toBe("index");
          expect(
            yield* fs.readFileString(join(release, "maia-web.release.json")),
          ).toContain(R2);
          const done = yield* readState(stateFileOf(home));
          expect(done.nodes[KEY_A]?.requested).toBeUndefined();
          expect(yield* update(home, "check")).toMatchObject({
            node: "a",
            requested: nil,
            web: { failure: nil, live: { version: R2 } },
          });
          expect(yield* update(home, "show")).toMatchObject({
            nodes: [
              { name: "a", version: R2 },
              { name: "b", version: R1 },
            ],
          });

          const third = yield* tick;
          expect(outcomes(third)).toEqual(["a:current", "b:available"]);
          expect(third.web?.outcome).toBe("current");
          expect(installs()).toHaveLength(1);
          expect(fetched).toHaveLength(1);
          expect(yield* swaps).toHaveLength(1);

          expect(
            yield* update(home, "pause", "--reason", "fixture"),
          ).toMatchObject({ method: "node.update.pause", paused: true });
          expect(yield* fs.exists(join(folder, "update-paused"))).toBe(true);
          const refused = yield* cli(home, [
            "node",
            "update",
            "apply",
            "b",
            "--dry-run",
          ]);
          expect(interactionCliError(refused)).toBe("storage_conflict");
          expect(refused.stderr).toContain(
            "Updates are paused; resume updates first.",
          );
          expect(yield* update(home, "resume")).toMatchObject({
            method: "node.update.resume",
            paused: false,
          });
          expect(yield* fs.exists(join(folder, "update-paused"))).toBe(false);
          expect(yield* update(home, "apply", "b", "--yes")).toMatchObject({
            from: R1,
            node: "b",
            to: R2,
          });

          yield* TestClock.adjust("61 minutes");
          expect(outcomes(yield* tick)).toEqual(["a:current", "b:updated"]);
          expect(installs()).toEqual([`install a ${R2}`, `install b ${R2}`]);
          expect(yield* update(home, "show")).toMatchObject({
            nodes: [
              { name: "a", version: R2 },
              { name: "b", version: R2 },
            ],
          });
          expect(yield* swaps).toHaveLength(1);

          expect([
            yield* receiptCount(home, "node.update.policy.set"),
            yield* receiptCount(home, "node.update.apply.confirm"),
            yield* receiptCount(home, "node.update.pause"),
            yield* receiptCount(home, "node.update.resume"),
          ]).toEqual([1, 2, 1, 1]);
        }),
      ),
    TIMEOUT_MILLISECONDS,
  );

  it.effect(
    "installs the Node and keeps the old web app live when the web archive does not match its digest",
    () =>
      withNode((home) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          yield* TestClock.setTime(yield* live(Clock.currentTimeMillis));
          const { channel, fetched, host, tick } = yield* startTrack(
            home,
            repacked,
          );
          expect(outcomes(yield* tick)).toEqual(["a:current", "b:current"]);

          channel.version = R2;
          const report = yield* tick;
          expect(outcomes(report)[0]).toBe("a:updated");
          expect(host.calls).toContain(`install a ${R2}`);
          expect(report.web?.outcome).toBe("failed");
          expect(fetched).toEqual([`asset ${R2} ${assetOf(R2)}`]);
          expect(
            yield* Effect.promise(() => entriesOf(releasesPath())),
          ).toEqual([]);
          expect(yield* swaps).toEqual([]);
          expect(yield* fs.readFileString(scratchPath("swap.live"))).toBe(R1);
          expect(yield* update(home, "check")).toMatchObject({
            web: {
              failure: {
                attempts: 1,
                text: `${assetOf(R2)} does not match the digest in the Node package; nothing was written.`,
                version: R2,
              },
              live: { version: R1 },
            },
          });
          expect(yield* update(home, "show")).toMatchObject({
            nodes: [{ name: "a", version: R2 }, { name: "b" }],
          });
        }),
      ),
    TIMEOUT_MILLISECONDS,
  );
});
