import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { platformLayer } from "../../testing/host.js";

import {
  DEFAULT_BUSY_RESTART_MINUTES,
  DEFAULT_IDLE_WAIT_MINUTES,
  readUpdaterConfig,
  type UpdaterConfig,
  updaterProfileOf,
} from "./config.js";

let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "maia-config-"));
});

afterAll(async () => {
  await rm(directory, { force: true, recursive: true });
});

const read = async (config: unknown) => {
  const path = join(directory, "updater.json");
  await writeFile(
    path,
    typeof config === "string" ? config : JSON.stringify(config),
  );
  return Effect.runPromise(
    readUpdaterConfig(path).pipe(
      Effect.provide(platformLayer),
      Effect.match({
        onFailure: (error) => error.message,
        onSuccess: (value) => value,
      }),
    ),
  );
};

describe("updater config", () => {
  it("reads Nodes in order, local and over SSH, with optional settings", async () => {
    const config = await read({
      channel: "canary",
      nodes: [
        { local: true, name: "here", root: "~/.maia" },
        {
          host: "worker.example",
          name: "there",
          profile: "prod",
          runtime: "/opt/node/bin/node",
        },
      ],
      registry: "https://registry.npmjs.org",
      soakMinutes: 90,
    });
    expect(typeof config).toBe("object");
    expect(config).toMatchObject({ soakMinutes: 90 });
    expect(
      await read({
        crashLimit: 5,
        crashWindowMinutes: 30,
        nodes: [{ local: true, name: "a" }],
      }),
    ).toMatchObject({ crashLimit: 5, crashWindowMinutes: 30 });
  });

  it("leaves the idle wait to its default of 10 minutes when the key is absent", async () => {
    expect(DEFAULT_IDLE_WAIT_MINUTES).toBe(10);
    expect(
      await read({ nodes: [{ local: true, name: "a" }] }),
    ).not.toHaveProperty("idleWaitMinutes");
  });

  it.each([0, 10, 60])(
    "accepts an idle wait of %i minutes",
    async (idleWaitMinutes) => {
      expect(
        await read({ idleWaitMinutes, nodes: [{ local: true, name: "a" }] }),
      ).toMatchObject({ idleWaitMinutes });
    },
  );

  it("leaves the busy restart to its default of 30 minutes when the key is absent", async () => {
    expect(DEFAULT_BUSY_RESTART_MINUTES).toBe(30);
    expect(
      await read({ nodes: [{ local: true, name: "a" }] }),
    ).not.toHaveProperty("busyRestartMinutes");
  });

  it.each([0, 30, 1440])(
    "accepts a busy restart of %i minutes, 0 meaning never",
    async (busyRestartMinutes) => {
      expect(
        await read({
          busyRestartMinutes,
          nodes: [{ local: true, name: "a" }],
        }),
      ).toMatchObject({ busyRestartMinutes });
    },
  );

  it.each([
    ["no nodes", { nodes: [] }],
    [
      "a busy restart of 1441 minutes",
      { busyRestartMinutes: 1441, nodes: [{ local: true, name: "a" }] },
    ],
    [
      "a negative busy restart",
      { busyRestartMinutes: -1, nodes: [{ local: true, name: "a" }] },
    ],
    [
      "a fractional busy restart",
      { busyRestartMinutes: 0.5, nodes: [{ local: true, name: "a" }] },
    ],
    [
      "an idle wait of 61 minutes",
      { idleWaitMinutes: 61, nodes: [{ local: true, name: "a" }] },
    ],
    [
      "a negative idle wait",
      { idleWaitMinutes: -1, nodes: [{ local: true, name: "a" }] },
    ],
    [
      "a fractional idle wait",
      { idleWaitMinutes: 1.5, nodes: [{ local: true, name: "a" }] },
    ],
    ["a Node with neither local nor host", { nodes: [{ name: "x" }] }],
    [
      "a host that could be an ssh option",
      { nodes: [{ host: "-oProxyCommand=x", name: "x" }] },
    ],
    ["a bad Node name", { nodes: [{ local: true, name: "Bad Name" }] }],
    [
      "a crash limit of one, which one restart would trip",
      { crashLimit: 1, nodes: [{ local: true, name: "a" }] },
    ],
    [
      "a crash window of zero minutes",
      { crashWindowMinutes: 0, nodes: [{ local: true, name: "a" }] },
    ],
    [
      "a negative soak",
      { nodes: [{ local: true, name: "a" }], soakMinutes: -1 },
    ],
    [
      "an unknown channel",
      { channel: "latest", nodes: [{ local: true, name: "a" }] },
    ],
    [
      "the nightly channel, which D-185 stopped",
      { channel: "nightly", nodes: [{ local: true, name: "a" }] },
    ],
    [
      "an http registry",
      {
        nodes: [{ local: true, name: "a" }],
        registry: "http://registry.npmjs.org",
      },
    ],
  ])("refuses %s", async (_name, config) => {
    expect(await read(config)).toBe("The updater config is invalid.");
  });

  it("reads the opt-in web app: an absolute swap program and an absolute releases folder", async () => {
    const web = {
      releases: "/srv/maia-web/releases",
      swap: "/srv/maia-web/swap",
    };
    expect(
      await read({ nodes: [{ local: true, name: "a" }], web }),
    ).toMatchObject({ web });
    expect(
      await read({ nodes: [{ local: true, name: "a" }] }),
    ).not.toHaveProperty("web");
  });

  it.each([
    ["a relative swap program", { releases: "/srv/r", swap: "swap" }],
    ["a relative releases folder", { releases: "r", swap: "/srv/swap" }],
    [
      "a swap path with a control character",
      { releases: "/srv/r", swap: "/srv/s\nwap" },
    ],
    [
      "a releases path with a control character",
      { releases: "/srv/r\u0000", swap: "/srv/swap" },
    ],
  ])("refuses a web app with %s", async (_name, web) => {
    expect(await read({ nodes: [{ local: true, name: "a" }], web })).toBe(
      "The updater config's web paths must be absolute and free of control characters.",
    );
  });

  it.each([
    ["a missing swap program", { releases: "/srv/r" }],
    ["a missing releases folder", { swap: "/srv/swap" }],
    [
      "a key it does not know",
      { extra: true, releases: "/srv/r", swap: "/srv/swap" },
    ],
    ["a number for a path", { releases: 1, swap: "/srv/swap" }],
    ["a text instead of an object", "/srv/swap"],
    ["an array", []],
  ])("refuses a web app with %s", async (_name, web) => {
    expect(await read({ nodes: [{ local: true, name: "a" }], web })).toBe(
      "The updater config is invalid.",
    );
  });

  it("refuses repeated names and a root that is neither home nor absolute", async () => {
    expect(
      await read({
        nodes: [
          { local: true, name: "a" },
          { host: "h", name: "a" },
        ],
      }),
    ).toBe("The updater config repeats a Node name.");
    expect(
      await read({ nodes: [{ local: true, name: "a", root: "relative/dir" }] }),
    ).toBe("Node a has an invalid root.");
  });

  it("refuses text that is not JSON and a file that is missing", async () => {
    expect(await read("not json")).toBe("The updater config is invalid.");
    expect(
      await Effect.runPromise(
        readUpdaterConfig(join(directory, "missing.json")).pipe(
          Effect.provide(platformLayer),
          Effect.match({
            onFailure: (error) => error.message,
            onSuccess: () => "",
          }),
        ),
      ),
    ).toBe("The updater config could not be read.");
  });
});

/** The profile an updater uses, or its refusal as `code: message`. */
const profileOf = (config: UpdaterConfig, given?: string) =>
  Effect.runSync(
    updaterProfileOf(config, given).pipe(
      Effect.match({
        onFailure: (error) => `${error.code}: ${error.message}`,
        onSuccess: (profile) => profile,
      }),
    ),
  );

describe("the profile of an updater", () => {
  const remote = { host: "node-a", name: "vps" };
  const local = { local: true, name: "mac", profile: "nightly" } as const;

  it("is the local Node's, else the one asked for, else default", () => {
    expect(profileOf({ nodes: [remote, local] })).toBe("nightly");
    expect(profileOf({ nodes: [local] }, "nightly")).toBe("nightly");
    expect(profileOf({ nodes: [remote] }, "dev-s10")).toBe("dev-s10");
    expect(profileOf({ nodes: [remote] })).toBe("default");
  });

  it("refuses a --profile that differs from the local Node's", () => {
    expect(profileOf({ nodes: [local] }, "default")).toBe(
      "blocked: --profile default differs from profile nightly of the config's local Node mac; the updater of a profile updates that profile's own Node.",
    );
  });
});
