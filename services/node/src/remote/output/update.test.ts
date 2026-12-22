import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ConfigProvider, Effect } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { describe, expect, it } from "vitest";

import { RemoteInstallError } from "../install/index.js";
import { platformLayer } from "../testing/host.js";
import {
  lockPathOf,
  stateFileOf,
  type UpdateOperations,
  withUpdateLock,
} from "../update/index.js";

import { updateExitCode, updateReply } from "./update.js";

const reportOf = (
  ...outcomes: ("busy" | "current" | "failed" | "updated")[]
) => ({
  nodes: outcomes.map((outcome, index) => ({
    name: `node-${String(index)}`,
    outcome,
  })),
  paused: false,
});

describe("remote update exit code", () => {
  it("exits 75 when a Node was busy and 70 when one failed", () => {
    expect(updateExitCode(reportOf("busy"))).toBe(75);
    expect(updateExitCode(reportOf("updated", "busy"))).toBe(75);
    expect(updateExitCode(reportOf("busy", "failed"))).toBe(70);
    expect(updateExitCode(reportOf("current", "updated"))).toBe(0);
    expect(updateExitCode(reportOf())).toBe(0);
  });

  it("leaves the exit code to the Nodes whatever the web step did", () => {
    const failedWeb = { detail: "No space.", outcome: "failed" } as const;
    expect(updateExitCode({ ...reportOf("current"), web: failedWeb })).toBe(0);
    expect(updateExitCode({ ...reportOf("busy"), web: failedWeb })).toBe(75);
    expect(
      updateExitCode({ ...reportOf("failed"), web: { outcome: "swapped" } }),
    ).toBe(70);
  });
});

describe("remote update at the command boundary", () => {
  it("refuses while another run holds the lock, before any registry request", async () => {
    const state = await mkdtemp(join(tmpdir(), "maia-update-command-"));
    const config = join(state, "updater.json");
    await writeFile(
      config,
      JSON.stringify({ nodes: [{ local: true, name: "a" }] }),
    );
    const requests: string[] = [];
    const transport: typeof globalThis.fetch = (input) => {
      requests.push(String(input));
      return Promise.reject(new Error("offline"));
    };
    const environment = ConfigProvider.layer(
      ConfigProvider.fromEnv({
        env: {
          ["HOME"]: state,
          ["PATH"]: "/usr/bin",
          ["XDG_STATE_HOME"]: state,
        },
      }),
    );
    const lock = await Effect.runPromise(
      stateFileOf("default").pipe(
        Effect.map(lockPathOf),
        Effect.provide(environment),
        Effect.provide(platformLayer),
      ),
    );
    const refused = await Effect.runPromise(
      withUpdateLock(lock, updateReply({ config }).pipe(Effect.flip)).pipe(
        Effect.provideService(FetchHttpClient.Fetch, transport),
        Effect.provide(environment),
        Effect.provide(platformLayer),
      ),
    );
    await rm(state, { force: true, recursive: true });
    expect(refused).toMatchObject({ code: "busy" });
    expect(requests).toEqual([]);
  });

  it("exits 75 and names the Node when an install defers because a Session is active", async () => {
    const state = await mkdtemp(join(tmpdir(), "maia-update-command-"));
    const config = join(state, "updater.json");
    await writeFile(
      config,
      JSON.stringify({ nodes: [{ local: true, name: "a" }] }),
    );
    const busy = new RemoteInstallError({
      code: "busy",
      message: "A Session is active.",
    });
    const operations: UpdateOperations = {
      assertNotPaused: Effect.void,
      crashes: () => Effect.succeed([]),
      install: () => Effect.fail(busy),
      installedVersion: () => Effect.succeed("1.0.0-canary.8"),
      ready: () => Effect.succeed({ instanceId: "instance-1" }),
      resolve: () => Effect.succeed("1.0.0-canary.9"),
      rollBackCrashed: () => Effect.fail(busy),
      stage: () => Effect.succeed("/staged/maia-node.release.json"),
    };
    const environment = ConfigProvider.layer(
      ConfigProvider.fromEnv({
        env: {
          ["HOME"]: state,
          ["PATH"]: "/usr/bin",
          ["XDG_STATE_HOME"]: state,
        },
      }),
    );
    const reply = await Effect.runPromise(
      updateReply({ config }, () => Effect.succeed(operations)).pipe(
        Effect.provide(environment),
        Effect.provide(platformLayer),
      ),
    );
    await rm(state, { force: true, recursive: true });
    expect(reply.code).toBe(75);
    expect(reply.human).toContain("a: busy");
    expect(reply.result).toMatchObject({
      nodes: [{ name: "a", outcome: "busy" }],
    });
  });

  it("prints the web outcome after the Nodes, carries it in the result and exits 0 when it failed", async () => {
    const state = await mkdtemp(join(tmpdir(), "maia-update-command-"));
    const config = join(state, "updater.json");
    await writeFile(
      config,
      JSON.stringify({
        nodes: [{ local: true, name: "a" }],
        web: { releases: join(state, "releases"), swap: join(state, "swap") },
      }),
    );
    const refused = new RemoteInstallError({ code: "blocked", message: "x" });
    const operations: UpdateOperations = {
      assertNotPaused: Effect.void,
      crashes: () => Effect.succeed([]),
      install: () => Effect.fail(refused),
      installedVersion: () => Effect.succeed("1.0.0-canary.9"),
      ready: () => Effect.succeed({ instanceId: "instance-1" }),
      resolve: () => Effect.succeed("1.0.0-canary.9"),
      rollBackCrashed: () => Effect.fail(refused),
      stage: () => Effect.succeed("/staged/maia-node.release.json"),
      web: ({ previous, version }) =>
        Effect.succeed({
          report: {
            detail: `Web release ${version} did not swap.`,
            outcome: "failed",
          },
          web: previous,
        }),
    };
    const environment = ConfigProvider.layer(
      ConfigProvider.fromEnv({
        env: {
          ["HOME"]: state,
          ["PATH"]: "/usr/bin",
          ["XDG_STATE_HOME"]: state,
        },
      }),
    );
    const reply = await Effect.runPromise(
      updateReply({ config }, () => Effect.succeed(operations)).pipe(
        Effect.provide(environment),
        Effect.provide(platformLayer),
      ),
    );
    await rm(state, { force: true, recursive: true });
    expect(reply.code).toBe(0);
    expect(reply.human).toContain("  a: current");
    expect(reply.human).toContain(
      "\n  web: failed (Web release 1.0.0-canary.9 did not swap.)\n",
    );
    expect(reply.result).toMatchObject({
      command: "remote.update",
      web: {
        detail: "Web release 1.0.0-canary.9 did not swap.",
        outcome: "failed",
      },
    });
  });
});

describe("remote update after a failed rollback", () => {
  it("fails every tick with the remedy until --repaired closes it", async () => {
    const state = await mkdtemp(join(tmpdir(), "maia-update-command-"));
    const config = join(state, "updater.json");
    await writeFile(
      config,
      JSON.stringify({ nodes: [{ local: true, name: "a" }] }),
    );
    const stuck = new RemoteInstallError({
      code: "not_ready",
      message: "The new release is not ready.",
      remedy: "Do not start the unit.",
    });
    const operations: UpdateOperations = {
      assertNotPaused: Effect.void,
      crashes: () => Effect.succeed([]),
      install: () => Effect.fail(stuck),
      installedVersion: () => Effect.succeed("1.0.0-canary.9"),
      ready: () => Effect.succeed({ instanceId: "instance-1" }),
      resolve: () => Effect.succeed("1.0.0-canary.9"),
      rollBackCrashed: () => Effect.fail(stuck),
      stage: () => Effect.succeed("/staged/maia-node.release.json"),
    };
    const environment = ConfigProvider.layer(
      ConfigProvider.fromEnv({
        env: {
          ["HOME"]: state,
          ["PATH"]: "/usr/bin",
          ["XDG_STATE_HOME"]: state,
        },
      }),
    );
    const run = (command: { readonly repaired?: string }) =>
      Effect.runPromise(
        updateReply({ config, ...command }, () =>
          Effect.succeed({
            ...operations,
            installedVersion: () => Effect.succeed("1.0.0-canary.8"),
          }),
        ).pipe(Effect.provide(environment), Effect.provide(platformLayer)),
      );
    const first = await run({});
    const again = await Effect.runPromise(
      updateReply({ config }, () => Effect.succeed(operations)).pipe(
        Effect.provide(environment),
        Effect.provide(platformLayer),
      ),
    );
    const closed = await run({ repaired: "a" });
    const after = await Effect.runPromise(
      updateReply({ config }, () => Effect.succeed(operations)).pipe(
        Effect.provide(environment),
        Effect.provide(platformLayer),
      ),
    );
    await rm(state, { force: true, recursive: true });
    expect([first.code, again.code]).toEqual([70, 70]);
    expect(again.human).toContain("Do not start the unit.");
    expect(closed.code).toBe(0);
    expect(closed.human).toContain("Closed the repair of a");
    expect(after.human).toContain("a: current");
  });
});
