import { mkdtemp, readlink, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ConfigProvider, Duration, Effect } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NodeHealth, type ReadyReport } from "../install/index.js";
import {
  makeTestHome,
  platformLayer,
  removeTestHome,
} from "../testing/host.js";
import { writeReleaseStage } from "../testing/release.js";

import { liveOperations } from "./live.js";
import {
  CRASHED_PROFILE,
  schemaVersionOf,
  updateIntoCrashLoop,
} from "./testing/crashed-node.js";

let stage: string;

beforeEach(async () => {
  stage = await mkdtemp(join(tmpdir(), "maia-live-"));
});

afterEach(async () => {
  await rm(stage, { force: true, recursive: true });
});

/** The Linux operations, whatever machine runs the test, with a pause flag no test sets. */
const LINUX = {
  pauseFiles: [join(tmpdir(), "maia-live-unpaused", "update-paused")],
  platform: "linux",
} as const;

const node = { local: true, name: "a" } as const;

/** The config file the operations come from; the web step alone reads it, and these tests run no web step. */
const CONFIG_FILE = "/unused/updater.json";

describe("liveOperations", () => {
  it("sends registry requests on the client that hands redirects back", async () => {
    const modes: string[] = [];
    const transport: typeof globalThis.fetch = (_input, init) => {
      modes.push(init?.redirect ?? "follow");
      return Promise.resolve(
        init?.redirect === "manual"
          ? new Response(undefined, {
              headers: { location: "https://example.invalid/elsewhere" },
              status: 302,
            })
          : Response.json({ name: "@maiaos/node", version: "9.9.9" }),
      );
    };
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const operations = yield* liveOperations(
          {
            channel: "canary",
            nodes: [{ local: true, name: "a" }],
          },
          CONFIG_FILE,
          LINUX,
        );
        return yield* operations.resolve("canary");
      }).pipe(
        Effect.provideService(FetchHttpClient.Fetch, transport),
        Effect.provide(platformLayer),
        Effect.match({
          onFailure: (error) => error.message,
          onSuccess: (version) => `resolved ${version}`,
        }),
      ),
    );
    expect(modes).toEqual(["manual"]);
    expect(outcome).toContain("Could not read");
  });

  it("downloads the release on the client that hands redirects back", async () => {
    const modes: string[] = [];
    const transport: typeof globalThis.fetch = (_input, init) => {
      modes.push(init?.redirect ?? "follow");
      return Promise.resolve(
        new Response(undefined, {
          headers: { location: "https://example.invalid/elsewhere" },
          status: 302,
        }),
      );
    };
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const operations = yield* liveOperations(
          {
            channel: "canary",
            nodes: [node],
          },
          CONFIG_FILE,
          LINUX,
        );
        return yield* operations.stage("1.0.0-canary.1");
      }).pipe(
        Effect.scoped,
        Effect.provideService(FetchHttpClient.Fetch, transport),
        Effect.provide(platformLayer),
        Effect.match({
          onFailure: (error) => error.message,
          onSuccess: () => "staged",
        }),
      ),
    );
    expect(modes.length).toBeGreaterThan(0);
    expect(new Set(modes)).toEqual(new Set(["manual"]));
    expect(outcome).not.toBe("staged");
  });

  it("refuses a staged release that is not the verified version, before any install", async () => {
    const manifest = await writeReleaseStage(stage);
    const failure = await Effect.runPromise(
      Effect.gen(function* () {
        const operations = yield* liveOperations(
          {
            channel: "canary",
            nodes: [node],
          },
          CONFIG_FILE,
          LINUX,
        );
        return yield* operations.install(node, {
          idleWait: Duration.zero,
          manifest,
          restartBusy: false,
          version: "9.9.9",
        });
      }).pipe(Effect.flip, Effect.provide(platformLayer)),
    );
    expect(failure).toMatchObject({ code: "artifacts_invalid" });
    expect(failure.message).toContain("not the verified 9.9.9");
  });

  it("reads the crash ledger of its Node and rolls it back with the database restore, on the Node's own profile", async () => {
    const crashed = {
      local: true,
      name: "a",
      profile: CRASHED_PROFILE,
    } as const;
    const host = await makeTestHome();
    try {
      const updated = await updateIntoCrashLoop(host, stage);
      expect(await updated.activeRelease()).not.toBe(updated.previous);
      await writeFile(updated.ledger, "1000\nnot a time\n1200\n1300\n");

      const outcome = await Effect.runPromise(
        Effect.gen(function* () {
          const operations = yield* liveOperations(
            {
              channel: "canary",
              nodes: [crashed],
            },
            CONFIG_FILE,
            LINUX,
          );
          const crashes = yield* operations.crashes(crashed);
          const rolledBack = yield* operations.rollBackCrashed(crashed);
          return { crashes, rolledBack };
        }).pipe(
          Effect.provideService(NodeHealth, {
            awaitReady: () => Effect.succeed({} as ReadyReport),
            awaitSessions: () => Effect.void,
            listSessions: () => Effect.succeed(new Map<string, string>()),
          }),
          Effect.provide(platformLayer),
          Effect.provide(
            ConfigProvider.layer(
              ConfigProvider.fromEnv({ env: host.environment }),
            ),
          ),
        ),
      );

      expect(outcome.crashes).toEqual([1000, 1200, 1300]);
      expect(outcome.rolledBack.to).toBe(updated.previous);
      expect(await updated.activeRelease()).toBe(updated.previous);
      const link = await readlink(join(host.home, ".maia", "current"));
      expect(link.endsWith(updated.previous)).toBe(true);
      expect(schemaVersionOf(updated.database)).toBe(80);
      expect(outcome.rolledBack.restore).toContain(
        "2 journal events were written after that backup (run.started:1, task.created:1)",
      );
    } finally {
      await removeTestHome(host);
    }
  }, 120_000);
});
