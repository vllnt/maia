import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ConfigProvider, Effect, type FileSystem } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { platformLayer } from "../testing/host.js";

import {
  pauseWith,
  readCheck,
  readHostListing,
  readListing,
  readOverview,
  requestRollback,
  resumeWith,
  rollbackSource,
  type UpdaterFiles,
} from "./control.js";
import { lockPathOf, withUpdateLock } from "./lock.js";
import { identityOfKey, stateKey } from "./state.js";

const VERSION = "1.0.0-canary.9";
const KEY_A = "a|local|~/.maia|default";
const KEY_B = "b|local|~/.maia-b|default";
const KEY_OTHER = "a|local|~/.maia-other|default";
const KEY_WORK = "c|local|~/.maia|work";
const KEY_SSH = "d|ssh:host|~/.maia|default";
const AVAILABLE = {
  channel: "stable",
  checkedAt: Date.UTC(2026, 10, 24, 8, 30, 0),
  version: "1.0.0-canary.10",
};

let directory: string;
let files: UpdaterFiles;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "maia-control-"));
  files = {
    pause: join(directory, "update-paused"),
    state: join(directory, "state", "update-state.json"),
  };
});

afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});

const seed = async (state: unknown) => {
  await mkdir(join(directory, "state"), { recursive: true });
  await writeFile(files.state, JSON.stringify(state));
};

const savedState = async () => readFile(files.state, "utf8");

const exit = <TValue, TError>(
  effect: Effect.Effect<TValue, TError, FileSystem.FileSystem>,
) => Effect.runPromise(Effect.exit(effect.pipe(Effect.provide(platformLayer))));

const run = async <TValue, TError>(
  effect: Effect.Effect<TValue, TError, FileSystem.FileSystem>,
): Promise<TValue> => {
  const result = await exit(effect);
  if (result._tag === "Failure") throw new Error(JSON.stringify(result.cause));
  return result.value;
};

/** The updater's own error code and message, or nothing when the effect succeeded. */
const refusal = async <TValue>(
  effect: Effect.Effect<
    TValue,
    { readonly code: string; readonly message: string },
    FileSystem.FileSystem
  >,
) => {
  const result = await exit(effect);
  if (result._tag === "Success") return;
  const error = result.cause.reasons.find((reason) => reason._tag === "Fail");
  return error === undefined
    ? undefined
    : { code: error.error.code, message: error.error.message };
};

describe("updater overview", () => {
  it("is empty and running before the updater has recorded anything", async () => {
    expect(await run(readOverview(files))).toEqual({
      nodes: [],
      paused: false,
    });
  });

  it("lists what the updater remembers about each Node, by name", async () => {
    await seed({
      attempts: { [KEY_B]: "1.0.0-canary.10" },
      nodes: {
        [KEY_A]: {
          failed: "1.0.0-canary.9",
          reachedAt: Date.UTC(2026, 10, 21, 9, 0, 0),
          repair: { text: "Restore the backup by hand." },
          rollback: { from: "1.0.0-canary.9" },
          version: "1.0.0-canary.8",
          watch: "1.0.0-canary.9",
        },
      },
    });
    expect(await run(readOverview(files))).toEqual({
      nodes: [
        {
          failed: "1.0.0-canary.9",
          name: "a",
          reachedAt: "2026-11-21T09:00:00.000Z",
          repair: "Restore the backup by hand.",
          rollbackRequested: true,
          version: "1.0.0-canary.8",
          watching: "1.0.0-canary.9",
        },
        { installing: "1.0.0-canary.10", name: "b" },
      ],
      paused: false,
    });
  });

  it("leaves what the last run found to the check", async () => {
    await seed({ available: AVAILABLE, nodes: {} });
    expect(await run(readOverview(files))).toEqual({
      nodes: [],
      paused: false,
    });
  });

  it("lists at most 64 Nodes", async () => {
    await seed({
      nodes: Object.fromEntries(
        Array.from({ length: 70 }, (_, index) => [
          `node-${String(index).padStart(2, "0")}|local|~/.maia|default`,
          { version: VERSION },
        ]),
      ),
    });
    const { nodes } = await run(readOverview(files));
    expect(nodes).toHaveLength(64);
    expect(nodes[0]?.name).toBe("node-00");
  });

  it("refuses a state file it cannot read, without naming its path", async () => {
    await seed("not the state shape");
    const failure = await refusal(readOverview(files));
    expect(failure?.message).toContain("state file");
    expect(failure?.message).not.toContain(directory);
  });
});

describe("updater pause flag", () => {
  it("pauses with a reason and resumes, as the install path reads the flag", async () => {
    await run(pauseWith(files, "demo freeze"));
    expect(await readFile(files.pause, "utf8")).toBe("demo freeze");
    expect(await run(readOverview(files))).toEqual({
      nodes: [],
      paused: true,
      reason: "demo freeze",
    });
    await run(resumeWith(files));
    expect(await run(readOverview(files))).toEqual({
      nodes: [],
      paused: false,
    });
  });

  it("pauses without a reason, and resuming twice is resuming once", async () => {
    await run(pauseWith(files, ""));
    expect(await run(readOverview(files))).toEqual({ nodes: [], paused: true });
    await run(resumeWith(files));
    await run(resumeWith(files));
    const overview = await run(readOverview(files));
    expect(overview.paused).toBe(false);
  });
});

describe("rollback source", () => {
  it("names the version a Node runs by the updater's record", async () => {
    await seed({ nodes: { [KEY_A]: { version: VERSION } } });
    expect(await run(rollbackSource(files, "a"))).toBe(VERSION);
  });

  it.each([
    { code: "not_installed", nodes: {}, title: "a Node it has no record of" },
    {
      code: "not_installed",
      nodes: { [KEY_A]: { reachedAt: 1 } },
      title: "a Node it recorded no version for",
    },
    {
      code: "blocked",
      nodes: { [KEY_A]: { repair: { text: "fix it" }, version: VERSION } },
      title: "a Node with an open repair",
    },
    {
      code: "blocked",
      nodes: {
        [KEY_A]: { version: VERSION },
        [KEY_OTHER]: { version: VERSION },
      },
      title: "two records under one name",
    },
  ])("refuses $title", async ({ code, nodes }) => {
    await seed({ nodes });
    const failure = await refusal(rollbackSource(files, "a"));
    expect(failure?.code).toBe(code);
  });

  it("refuses a Node with an install under way", async () => {
    await seed({
      attempts: { [KEY_A]: "1.0.0-canary.10" },
      nodes: { [KEY_A]: { version: VERSION } },
    });
    const failure = await refusal(rollbackSource(files, "a"));
    expect(failure?.code).toBe("blocked");
    expect(failure?.message).toContain("install is under way");
  });
});

describe("rollback request", () => {
  it("records the request for the next run and keeps the rest of the record", async () => {
    await seed({ nodes: { [KEY_A]: { reachedAt: 5, version: VERSION } } });
    await run(requestRollback(files, "a", VERSION));
    expect(JSON.parse(await savedState())).toEqual({
      nodes: {
        [KEY_A]: {
          reachedAt: 5,
          rollback: { from: VERSION },
          version: VERSION,
        },
      },
    });
  });

  it("is the same request when repeated", async () => {
    await seed({ nodes: { [KEY_A]: { version: VERSION } } });
    await run(requestRollback(files, "a", VERSION));
    const once = await savedState();
    await run(requestRollback(files, "a", VERSION));
    expect(await savedState()).toBe(once);
  });

  it("refuses a Node that no longer runs the version the person saw", async () => {
    await seed({ nodes: { [KEY_A]: { version: "1.0.0-canary.10" } } });
    const before = await savedState();
    const failure = await refusal(requestRollback(files, "a", VERSION));
    expect(failure?.code).toBe("blocked");
    expect(failure?.message).toContain("preview the rollback again");
    expect(await savedState()).toBe(before);
  });

  it("refuses while an update run holds the lock, and writes nothing", async () => {
    await seed({ nodes: { [KEY_A]: { version: VERSION } } });
    const before = await savedState();
    const failure = await run(
      withUpdateLock(
        lockPathOf(files.state),
        Effect.flip(requestRollback(files, "a", VERSION)),
      ),
    );
    expect(failure.code).toBe("busy");
    expect(await savedState()).toBe(before);
  });

  it("refuses a Node with an open repair and writes nothing", async () => {
    await seed({
      nodes: { [KEY_A]: { repair: { text: "fix it" }, version: VERSION } },
    });
    const before = await savedState();
    const failure = await refusal(requestRollback(files, "a", VERSION));
    expect(failure?.code).toBe("blocked");
    expect(await savedState()).toBe(before);
  });
});

describe("state key identity", () => {
  it("reads back the transport, root and profile `stateKey` wrote", () => {
    expect(
      identityOfKey(
        stateKey({
          host: "ubuntu@node-b",
          name: "b",
          profile: "work",
          root: "/srv/maia",
        }),
      ),
    ).toEqual({
      profile: "work",
      root: "/srv/maia",
      transport: "ssh:ubuntu@node-b",
    });
    expect(identityOfKey(stateKey({ local: true, name: "a" }))).toEqual({
      profile: "default",
      root: "~/.maia",
      transport: "local",
    });
  });

  it.each(["a", "a|local", "a|local|~/.maia", "a|local|~/.maia|default|more"])(
    "names no identity for the key %s",
    (key) => {
      expect(identityOfKey(key)).toBeUndefined();
    },
  );
});

describe("updater listing", () => {
  it("keeps every record with the identity its key carries, past the overview's bound", async () => {
    await seed({
      attempts: { [KEY_B]: "1.0.0-canary.10" },
      nodes: {
        ...Object.fromEntries(
          Array.from({ length: 70 }, (_, index) => [
            `node-${String(index).padStart(2, "0")}|local|~/.maia|default`,
            { version: VERSION },
          ]),
        ),
        [KEY_A]: { version: VERSION },
        legacy: { version: VERSION },
      },
    });
    const listing = await run(readListing(files));
    expect(listing.nodes).toHaveLength(73);
    const named = (name: string) =>
      listing.nodes.find(({ view }) => view.name === name);
    expect(named("a")?.identity).toEqual({
      profile: "default",
      root: "~/.maia",
      transport: "local",
    });
    expect(named("b")).toEqual({
      identity: { profile: "default", root: "~/.maia-b", transport: "local" },
      view: { installing: "1.0.0-canary.10", name: "b" },
    });
    expect(named("legacy")).toEqual({
      view: { name: "legacy", version: VERSION },
    });
    const overview = await run(readOverview(files));
    expect(overview.nodes).toHaveLength(64);
  });

  it("carries the pause flag with its reason", async () => {
    await run(pauseWith(files, "demo freeze"));
    expect(await run(readListing(files))).toEqual({
      nodes: [],
      paused: true,
      reason: "demo freeze",
    });
  });

  it("reads this machine's default files under HOME", async () => {
    const state = join(directory, ".local", "state", "maia");
    await mkdir(state, { recursive: true });
    await writeFile(
      join(state, "update-state.json"),
      JSON.stringify({ nodes: { [KEY_A]: { version: VERSION } } }),
    );
    await writeFile(join(state, "update-paused"), "release freeze");
    const listing = await run(
      readHostListing.pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({ env: { ["HOME"]: directory } }),
          ),
        ),
      ),
    );
    expect(listing).toMatchObject({
      nodes: [{ view: { name: "a", version: VERSION } }],
      paused: true,
      reason: "release freeze",
    });
  });

  it("fails with a reason, and does not stop, on a machine without HOME", async () => {
    const failure = await refusal(
      readHostListing.pipe(
        Effect.provide(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
        ),
      ),
    );
    expect(failure).toEqual({
      code: "blocked",
      message: "HOME is not set, so the updater's files cannot be found.",
    });
  });
});

const policyFile = () => join(directory, "state", "update-policy");

describe("updater check", () => {
  it("follows canary and installs by itself before the updater has recorded anything", async () => {
    const check = await run(readCheck(files, "default"));
    expect(check).toEqual({
      channel: "canary",
      paused: false,
      policy: { policy: "automatic" },
    });
  });

  it("reports what the last run found, with its time as ISO text and its channel", async () => {
    await seed({ available: AVAILABLE, nodes: {} });
    expect(await run(readCheck(files, "default"))).toMatchObject({
      available: {
        channel: "stable",
        checkedAt: "2026-11-24T08:30:00.000Z",
        version: "1.0.0-canary.10",
      },
      channel: "stable",
    });
  });

  it("names the one local record that carries this Node's profile", async () => {
    await seed({
      nodes: {
        [KEY_A]: { version: VERSION },
        [KEY_SSH]: { version: VERSION },
        [KEY_WORK]: { version: VERSION },
      },
    });
    expect(await run(readCheck(files, "default"))).toMatchObject({ node: "a" });
    expect(await run(readCheck(files, "work"))).toMatchObject({ node: "c" });
  });

  it.each([
    {
      name: "two local records carry the profile",
      nodes: { [KEY_A]: { version: VERSION }, [KEY_B]: { version: VERSION } },
    },
    {
      name: "no record carries the profile",
      nodes: { [KEY_WORK]: { version: VERSION } },
    },
    {
      name: "the only record is on another machine",
      nodes: { [KEY_SSH]: { version: VERSION } },
    },
    {
      name: "a record has no identity",
      nodes: { legacy: { version: VERSION } },
    },
  ])("names no Node when $name", async ({ nodes }) => {
    await seed({ nodes });
    expect(await run(readCheck(files, "default"))).not.toHaveProperty("node");
  });

  it("carries the pause with its reason", async () => {
    await run(pauseWith(files, "demo freeze"));
    expect(await run(readCheck(files, "default"))).toMatchObject({
      paused: true,
      reason: "demo freeze",
    });
  });

  it("reads the policy beside the state file", async () => {
    await seed({ nodes: {} });
    await writeFile(policyFile(), "notify");
    expect(await run(readCheck(files, "default"))).toMatchObject({
      policy: { policy: "notify" },
    });
  });

  it("reads a policy it cannot understand as manual and unreadable", async () => {
    await seed({ nodes: {} });
    await writeFile(policyFile(), "sometimes");
    const { policy } = await run(readCheck(files, "default"));
    expect(policy).toEqual({ policy: "manual", unreadable: true });
  });
});
