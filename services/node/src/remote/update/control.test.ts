import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ConfigProvider, Effect, FileSystem, Layer } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { platformLayer } from "../testing/host.js";

import {
  applySource,
  pauseWith,
  readCheck,
  readHostListing,
  readListing,
  readOverview,
  requestApply,
  requestRollback,
  resumeWith,
  rollbackSource,
  type UpdaterFiles,
} from "./control.js";
import { lockPathOf, withUpdateLock } from "./state/index.js";
import { identityOfKey, stateKey } from "./state/index.js";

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

/** Seeds the state file and its folder for their owner alone, as the updater writes them, whatever the umask. */
const seed = async (state: unknown) => {
  await mkdir(join(directory, "state"), { mode: 0o700, recursive: true });
  await writeFile(files.state, JSON.stringify(state), { mode: 0o600 });
};

const savedState = async () => readFile(files.state, "utf8");

const policyFile = () => join(directory, "state", "update-policy");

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

/** A state file whose last run found a release at `time`. */
const checkedAt = (time: number) => ({
  available: { ...AVAILABLE, checkedAt: time },
  nodes: {},
});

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

  it("says why the updater holds a release it never installed, and drops a reason left from an older hold", async () => {
    await seed({
      nodes: {
        [KEY_A]: {
          failed: "1.0.0-canary.9",
          held: {
            reason: "It would migrate the data.",
            version: "1.0.0-canary.9",
          },
          version: "1.0.0-canary.8",
        },
        [KEY_B]: {
          failed: "1.0.0-canary.11",
          held: {
            reason: "It would migrate the data.",
            version: "1.0.0-canary.9",
          },
          version: "1.0.0-canary.8",
        },
      },
    });
    expect(await run(readOverview(files))).toEqual({
      nodes: [
        {
          failed: "1.0.0-canary.9",
          heldReason: "It would migrate the data.",
          name: "a",
          version: "1.0.0-canary.8",
        },
        { failed: "1.0.0-canary.11", name: "b", version: "1.0.0-canary.8" },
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

  it.each([
    ["a check time", checkedAt(1e20)],
    ["the largest time a date holds", checkedAt(8.64e15)],
    ["the first time past year 9999", checkedAt(253_402_300_800_000)],
    ["a time before 1970", checkedAt(-1)],
    [
      "a reached time",
      { nodes: { [KEY_A]: { reachedAt: 1e20, version: VERSION } } },
    ],
  ])("refuses %s as an invalid state file", async (_name, state) => {
    await seed(state);
    const failures = [
      await refusal(readOverview(files)),
      await refusal(readCheck(files, "default")),
    ];
    expect(failures.map((failure) => failure?.message)).toEqual([
      expect.stringMatching(/state file.*is invalid/u),
      expect.stringMatching(/state file.*is invalid/u),
    ]);
  });

  it("reads the last millisecond of year 9999 as ISO text", async () => {
    await seed(checkedAt(253_402_300_799_999));
    expect(await run(readCheck(files, "default"))).toMatchObject({
      available: { checkedAt: "9999-12-31T23:59:59.999Z" },
    });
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

const FOUND = AVAILABLE.version;
const doorbellPath = () => join(directory, "state", "update-requested");

describe("update source", () => {
  it("names the version a Node runs and the release the updater found", async () => {
    await seed({
      available: AVAILABLE,
      nodes: { [KEY_A]: { version: VERSION } },
    });
    expect(await run(applySource(files, "a"))).toEqual({
      from: VERSION,
      to: FOUND,
    });
  });

  it.each([
    {
      code: "not_installed",
      message: "no record of a Node named a",
      nodes: {},
      title: "a Node it has no record of",
    },
    {
      code: "not_installed",
      message: "not recorded a version",
      nodes: { [KEY_A]: { reachedAt: 1 } },
      title: "a Node it recorded no version for",
    },
    {
      code: "blocked",
      message: "open repair",
      nodes: { [KEY_A]: { repair: { text: "fix it" }, version: VERSION } },
      title: "a Node with an open repair",
    },
    {
      code: "blocked",
      message: "more than one record named a",
      nodes: {
        [KEY_A]: { version: VERSION },
        [KEY_OTHER]: { version: VERSION },
      },
      title: "two records under one name",
    },
    {
      code: "blocked",
      message: `already runs ${FOUND}`,
      nodes: { [KEY_A]: { version: FOUND } },
      title: "a Node that already runs the release",
    },
    {
      code: "blocked",
      message: `rolled ${FOUND} back earlier`,
      nodes: { [KEY_A]: { failed: FOUND, version: VERSION } },
      title: "a release the Node rolled back",
    },
    {
      code: "blocked",
      message: `The updater holds ${FOUND} for Node a: It would migrate the data.`,
      nodes: {
        [KEY_A]: {
          failed: FOUND,
          held: { reason: "It would migrate the data.", version: FOUND },
          version: VERSION,
        },
      },
      title: "a release the updater holds",
    },
    {
      code: "blocked",
      message: "A rollback of Node a waits for the next updater run",
      nodes: { [KEY_A]: { rollback: { from: VERSION }, version: VERSION } },
      title: "a Node whose confirmed rollback has not run yet",
    },
    {
      code: "blocked",
      message: `${FOUND} does not follow the 1.0.0-canary.11 that Node a runs`,
      nodes: { [KEY_A]: { version: "1.0.0-canary.11" } },
      title: "a Node that runs a newer build than the release",
    },
    {
      code: "blocked",
      message: `${FOUND} does not follow the 1.0.0 that Node a runs`,
      nodes: { [KEY_A]: { version: "1.0.0" } },
      title: "a Node on another channel than the release",
    },
  ])("refuses $title", async ({ code, message, nodes }) => {
    await seed({ available: AVAILABLE, nodes });
    const failure = await refusal(applySource(files, "a"));
    expect(failure?.code).toBe(code);
    expect(failure?.message).toContain(message);
  });

  it("refuses a Node with an install under way", async () => {
    await seed({
      attempts: { [KEY_A]: FOUND },
      available: AVAILABLE,
      nodes: { [KEY_A]: { version: VERSION } },
    });
    const failure = await refusal(applySource(files, "a"));
    expect(failure?.code).toBe("blocked");
    expect(failure?.message).toContain("install is under way");
  });

  it("refuses when the updater has recorded no release", async () => {
    await seed({ nodes: { [KEY_A]: { version: VERSION } } });
    const failure = await refusal(applySource(files, "a"));
    expect(failure?.code).toBe("blocked");
    expect(failure?.message).toContain("has not recorded a release yet");
  });

  it("refuses while updates are paused, before it looks at the Node", async () => {
    await seed({ available: AVAILABLE, nodes: {} });
    await run(pauseWith(files, "demo freeze"));
    const failure = await refusal(applySource(files, "a"));
    expect(failure?.code).toBe("blocked");
    expect(failure?.message).toBe("Updates are paused; resume updates first.");
  });

  it("refuses while the policy file cannot be read", async () => {
    await seed({
      available: AVAILABLE,
      nodes: { [KEY_A]: { version: VERSION } },
    });
    await writeFile(policyFile(), "sometimes");
    const failure = await refusal(applySource(files, "a"));
    expect(failure?.code).toBe("blocked");
    expect(failure?.message).toContain("policy file cannot be read");
  });
});

describe("update request", () => {
  const request = { from: VERSION, to: FOUND };
  const seeded = {
    available: AVAILABLE,
    nodes: { [KEY_A]: { reachedAt: 5, version: VERSION } },
  };

  it("records the release and the time on the Node's record and keeps the rest", async () => {
    await seed(seeded);
    const before = Date.now();
    await run(requestApply(files, "a", request));
    const saved = await savedState();
    expect(JSON.parse(saved)).toEqual({
      available: AVAILABLE,
      nodes: {
        [KEY_A]: {
          reachedAt: 5,
          requested: { at: expect.any(Number), version: FOUND },
          version: VERSION,
        },
      },
    });
    const at = Number(/"at":(\d+)/u.exec(saved)?.[1]);
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(Date.now());
  });

  it("rings the doorbell with the time, for the owner alone", async () => {
    await seed(seeded);
    await run(requestApply(files, "a", request));
    const saved = await savedState();
    const at = /"at":(\d+)/u.exec(saved)?.[1];
    expect(await readFile(doorbellPath(), "utf8")).toBe(`${String(at)}\n`);
    const { mode } = await stat(doorbellPath());
    expect(mode & 0o777).toBe(0o600);
  });

  it("rings only after it released the updater lock, so the run the ring starts can take it", async () => {
    await seed(seeded);
    const heldAtRing: boolean[] = [];
    const watching = Layer.effect(
      FileSystem.FileSystem,
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        return {
          ...fileSystem,
          rename: (from: string, to: string) =>
            to === doorbellPath()
              ? fileSystem.exists(lockPathOf(files.state)).pipe(
                  Effect.tap((held) =>
                    Effect.sync(() => {
                      heldAtRing.push(held);
                    }),
                  ),
                  Effect.andThen(fileSystem.rename(from, to)),
                )
              : fileSystem.rename(from, to),
        };
      }),
    ).pipe(Layer.provide(platformLayer));
    await Effect.runPromise(
      requestApply(files, "a", request).pipe(Effect.provide(watching)),
    );
    expect(heldAtRing).toEqual([false]);
    expect(await savedState()).toContain('"requested"');
  });

  it("keeps the request when the doorbell cannot be rung, for the timer to find", async () => {
    await seed(seeded);
    await mkdir(doorbellPath());
    await run(requestApply(files, "a", request));
    expect(await savedState()).toContain(`"version":"${FOUND}"`);
    expect(await savedState()).toContain('"requested"');
  });

  it("is one request when repeated", async () => {
    await seed(seeded);
    await run(requestApply(files, "a", request));
    await run(requestApply(files, "a", request));
    const saved = await savedState();
    expect(saved.match(/"requested"/gu)).toHaveLength(1);
  });

  it.each([
    {
      message: "preview the update again",
      nodes: { [KEY_A]: { version: "1.0.0-canary.8" } },
      title: "a Node that no longer runs the version the person saw",
    },
    {
      message: "already runs",
      nodes: { [KEY_A]: { version: FOUND } },
      title: "a Node that reached the release meanwhile",
    },
    {
      message: "open repair",
      nodes: { [KEY_A]: { repair: { text: "fix it" }, version: VERSION } },
      title: "a Node with an open repair",
    },
  ])("refuses $title and writes nothing", async ({ message, nodes }) => {
    await seed({ available: AVAILABLE, nodes });
    const before = await savedState();
    const failure = await refusal(requestApply(files, "a", request));
    expect(failure?.code).toBe("blocked");
    expect(failure?.message).toContain(message);
    expect(await savedState()).toBe(before);
    await expect(stat(doorbellPath())).rejects.toThrow();
  });

  it("refuses a release the channel moved past since the preview, and writes nothing", async () => {
    await seed({
      available: { ...AVAILABLE, version: "1.0.0-canary.11" },
      nodes: { [KEY_A]: { version: VERSION } },
    });
    const before = await savedState();
    const failure = await refusal(requestApply(files, "a", request));
    expect(failure?.message).toContain("preview the update again");
    expect(await savedState()).toBe(before);
    await expect(stat(doorbellPath())).rejects.toThrow();
  });

  it("refuses once updates are paused, and writes nothing", async () => {
    await seed(seeded);
    await run(pauseWith(files, "demo freeze"));
    const before = await savedState();
    const failure = await refusal(requestApply(files, "a", request));
    expect(failure?.message).toBe("Updates are paused; resume updates first.");
    expect(await savedState()).toBe(before);
    await expect(stat(doorbellPath())).rejects.toThrow();
  });

  it("refuses while an update run holds the lock, and writes nothing", async () => {
    await seed(seeded);
    const before = await savedState();
    const failure = await run(
      withUpdateLock(
        lockPathOf(files.state),
        Effect.flip(requestApply(files, "a", request)),
      ),
    );
    expect(failure.code).toBe("busy");
    expect(await savedState()).toBe(before);
    await expect(stat(doorbellPath())).rejects.toThrow();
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

  it("reads the shared pause a release before per-profile state left under HOME, and moves no file", async () => {
    const state = join(directory, ".local", "state", "maia");
    await mkdir(state, { mode: 0o700, recursive: true });
    const shared = join(state, "update-state.json");
    await writeFile(
      shared,
      JSON.stringify({ nodes: { [KEY_A]: { version: VERSION } } }),
      { mode: 0o600 },
    );
    await writeFile(join(state, "update-paused"), "release freeze");
    const listing = await run(
      readHostListing("default").pipe(
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({ env: { ["HOME"]: directory } }),
          ),
        ),
      ),
    );
    expect(listing).toMatchObject({ paused: true, reason: "release freeze" });
    expect(await readFile(shared, "utf8")).toContain(VERSION);
    await expect(stat(join(state, "profiles"))).rejects.toThrow("ENOENT");
  });

  it("fails with a reason, and does not stop, on a machine without HOME", async () => {
    const failure = await refusal(
      readHostListing("default").pipe(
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

  it("reports what the updater remembers of the web app with its times as ISO text, and keeps it out of the overview", async () => {
    const at = Date.parse("2026-11-24T08:30:00.000Z");
    await seed({
      nodes: {},
      web: {
        failure: {
          at,
          attempts: 2,
          text: "The swap failed.",
          version: "9.9.9",
        },
        live: { at, version: VERSION },
      },
    });
    expect(await run(readCheck(files, "default"))).toMatchObject({
      web: {
        failure: {
          at: "2026-11-24T08:30:00.000Z",
          attempts: 2,
          text: "The swap failed.",
          version: "9.9.9",
        },
        live: { at: "2026-11-24T08:30:00.000Z", version: VERSION },
      },
    });
    expect(await run(readOverview(files))).not.toHaveProperty("web");
  });

  it("leaves the web app out when the updater remembers none", async () => {
    await seed({ nodes: {} });
    expect(await run(readCheck(files, "default"))).not.toHaveProperty("web");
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

  it("reports the release a person asked this Node to install, with its time as ISO text", async () => {
    const at = Date.now() - 60_000;
    await seed({
      available: AVAILABLE,
      nodes: {
        [KEY_A]: { requested: { at, version: FOUND }, version: VERSION },
      },
    });
    expect(await run(readCheck(files, "default"))).toMatchObject({
      node: "a",
      requested: { at: new Date(at).toISOString(), version: FOUND },
    });
  });

  it.each([
    {
      available: AVAILABLE,
      requested: { at: Date.now() - 24 * 60 * 60_000, version: FOUND },
      title: "a day old",
    },
    {
      available: { ...AVAILABLE, version: "1.0.0-canary.11" },
      requested: { at: Date.now(), version: FOUND },
      title: "for a release the updater no longer names",
    },
    {
      available: undefined,
      requested: { at: Date.now(), version: FOUND },
      title: "left without a recorded release",
    },
  ])(
    "leaves out a request that is $title, as the next run would drop it",
    async ({ available, requested }) => {
      await seed({
        ...(available === undefined ? {} : { available }),
        nodes: { [KEY_A]: { requested, version: VERSION } },
      });
      const check = await run(readCheck(files, "default"));
      expect(check).toMatchObject({ node: "a" });
      expect(check).not.toHaveProperty("requested");
    },
  );

  it("reports no request for a Node without one, or when no one Node is named", async () => {
    await seed({ nodes: { [KEY_A]: { version: VERSION } } });
    expect(await run(readCheck(files, "default"))).not.toHaveProperty(
      "requested",
    );
    const requested = { at: 1, version: FOUND };
    await seed({
      nodes: {
        [KEY_A]: { requested, version: VERSION },
        [KEY_B]: { requested, version: VERSION },
      },
    });
    expect(await run(readCheck(files, "default"))).not.toHaveProperty(
      "requested",
    );
  });
});
