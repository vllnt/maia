import type { RemoteNodeRecord } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import {
  type UpdaterEntry,
  type UpdaterListing,
  withUpdateStates,
} from "./update-state.js";

const AT = "2026-11-22T10:00:00.000Z";
const PROFILE = "default";
const HOST = "ubuntu@node-b";

/** An installed Node: it names the root the install resolved on its host. */
const installed = (
  name: string,
  patch: Partial<RemoteNodeRecord> = {},
): RemoteNodeRecord => ({
  createdAt: AT,
  executors: [],
  host: HOST,
  launcherPath: "/home/u/.maia/profiles/default/bridge",
  maiaVersion: "0.1.0-canary.64",
  name,
  profile: PROFILE,
  revision: "1",
  root: "/home/u/.maia",
  schemaVersion: "maia.remote-node/v1",
  state: "ready",
  unitName: "maia-node-default.service",
  updatedAt: AT,
  ...patch,
});

/** A Node registered as it already ran: it has a launcher and no root. */
const registered = (name: string, host = HOST): RemoteNodeRecord => ({
  createdAt: AT,
  executors: [],
  host,
  launcherPath: "/home/u/lab/bridge",
  name,
  origin: "registered",
  profile: PROFILE,
  revision: "1",
  schemaVersion: "maia.remote-node/v1",
  state: "ready",
  updatedAt: AT,
});

const entry = ({
  name,
  profile = PROFILE,
  root = "~/.maia",
  transport = `ssh:${HOST}`,
  ...view
}: Omit<UpdaterEntry["view"], "name"> & {
  readonly name: string;
  readonly profile?: string;
  readonly root?: string;
  readonly transport?: string;
}): UpdaterEntry => ({
  identity: { profile, root, transport },
  view: { name, ...view },
});

const listing = (
  nodes: readonly UpdaterEntry[],
  patch: Partial<UpdaterListing> = {},
): UpdaterListing => ({ nodes, paused: false, ...patch });

const updateOf = (
  node: RemoteNodeRecord,
  reading: Parameters<typeof withUpdateStates>[0]["reading"],
) =>
  withUpdateStates({ nodes: [node], profile: PROFILE, reading }).nodes[0]
    ?.update;

/** The update state of this machine's own Node, which runs `profile`. */
const localUpdate = (profile: string, records: readonly UpdaterEntry[]) =>
  withUpdateStates({ nodes: [], profile, reading: listing(records) }).local
    ?.update;

describe("joining the updater's records to the listed Nodes", () => {
  it("joins by transport, root and profile, whatever either side names the Node", () => {
    const result = withUpdateStates({
      nodes: [installed("prod-b")],
      profile: PROFILE,
      reading: listing([
        entry({
          name: "b",
          reachedAt: AT,
          version: "0.1.0-canary.65",
          watching: "0.1.0-canary.65",
        }),
      ]),
    });
    expect(result.nodes[0]?.update).toEqual({
      name: "b",
      paused: false,
      reachedAt: AT,
      state: "recorded",
      version: "0.1.0-canary.65",
      watching: "0.1.0-canary.65",
    });
    expect(result.local).toBeUndefined();
  });

  it("carries whether updates are paused and why, and every field the show operation lists", () => {
    const view = {
      failed: "0.1.0-canary.64",
      installing: "0.1.0-canary.66",
      reachedAt: AT,
      repair: "Restore the backup by hand.",
      rollbackRequested: true,
      version: "0.1.0-canary.65",
      watching: "0.1.0-canary.65",
    } as const;
    expect(
      updateOf(
        installed("b"),
        listing([entry({ name: "b", ...view })], {
          paused: true,
          reason: "release freeze",
        }),
      ),
    ).toEqual({
      ...view,
      name: "b",
      paused: true,
      pauseReason: "release freeze",
      state: "recorded",
    });
  });

  it("gives no update to a Node the updater holds no record of", () => {
    const records = [
      entry({ name: "b", transport: "ssh:ubuntu@node-c" }),
      entry({ name: "b", profile: "work" }),
      entry({ name: "b", root: "~/.maia-other" }),
      entry({ name: "b", root: "/srv/maia" }),
      entry({ name: "b", transport: "local" }),
      { view: { name: "b" } },
    ];
    expect(
      records.filter(
        (record) => updateOf(installed("b"), listing([record])) !== undefined,
      ),
    ).toEqual([]);
    expect(updateOf(installed("b"), listing([]))).toBeUndefined();
  });

  it("matches an absolute updater root exactly and a home-relative one by its tail", () => {
    const node = installed("b");
    const kind = (root: string) =>
      updateOf(node, listing([entry({ name: "b", root })]))?.state;
    expect(kind("/home/u/.maia")).toBe("recorded");
    expect(kind("~/.maia")).toBe("recorded");
    expect(kind("/home/u/.maia-b")).toBeUndefined();
    expect(kind("~/.maia-b")).toBeUndefined();
  });

  it("matches a Node with no root of its own on its transport and profile", () => {
    expect(
      updateOf(
        registered("lab"),
        listing([entry({ name: "lab", root: "/srv/lab/.maia" })]),
      )?.state,
    ).toBe("recorded");
    expect(
      updateOf(
        registered("lab", "ubuntu@elsewhere"),
        listing([entry({ name: "lab" })]),
      ),
    ).toBeUndefined();
  });

  it("reports unknown, naming both records, when two records match one Node", () => {
    const update = updateOf(
      registered("lab"),
      listing([
        entry({ name: "a" }),
        entry({ name: "b", root: "~/.maia-b", version: "0.1.0-canary.65" }),
      ]),
    );
    expect(update).toMatchObject({ state: "unknown" });
    expect(update).toHaveProperty(
      "reason",
      expect.stringContaining("2 updater records match this Node (a, b)"),
    );
    expect(update).not.toHaveProperty("version");
  });

  it("reports unknown for both Nodes when one record matches two", () => {
    const { nodes } = withUpdateStates({
      nodes: [registered("one"), registered("two")],
      profile: PROFILE,
      reading: listing([entry({ name: "a", version: "0.1.0-canary.65" })]),
    });
    const unknown = {
      update: {
        reason: expect.stringContaining("matches more than one Node"),
        state: "unknown",
      },
    };
    expect(nodes).toMatchObject([unknown, unknown]);
  });

  it("gives every Node an explicit unknown with the reason when the state cannot be read", () => {
    const reason =
      "The updater state file (update-state.json in the Maia state directory) is invalid; repair or remove it.";
    const result = withUpdateStates({
      nodes: [
        installed("b"),
        registered("lab"),
        installed("old", { state: "removed" }),
      ],
      profile: PROFILE,
      reading: { unreadable: reason },
    });
    const unknown = { reason, state: "unknown" };
    expect(result.local).toEqual({ update: unknown });
    expect(result.nodes.map(({ update }) => update)).toEqual([
      unknown,
      unknown,
      undefined,
    ]);
    expect(
      withUpdateStates({
        nodes: [],
        profile: PROFILE,
        reading: { unreadable: "x".repeat(300) },
      }).local?.update,
    ).toMatchObject({ reason: "x".repeat(256) });
  });

  it("leaves a removed Node without an update and out of every other Node's way", () => {
    const { nodes } = withUpdateStates({
      nodes: [installed("old", { state: "removed" }), installed("b")],
      profile: PROFILE,
      reading: listing([entry({ name: "b", version: "0.1.0-canary.65" })]),
    });
    expect(nodes[0]?.update).toBeUndefined();
    expect(nodes[1]?.update).toMatchObject({ state: "recorded" });
  });

  it("joins this machine's Node by the profile it runs", () => {
    const here = entry({
      name: "main",
      transport: "local",
      version: "0.1.0-canary.65",
    });
    expect(localUpdate(PROFILE, [here])).toMatchObject({
      name: "main",
      state: "recorded",
    });
    expect(localUpdate("work", [here])).toBeUndefined();
    expect(
      localUpdate(PROFILE, [
        here,
        entry({ name: "spare", transport: "local" }),
      ]),
    ).toMatchObject({ state: "unknown" });
    expect(
      localUpdate(PROFILE, [entry({ name: "b", version: "0.1.0-canary.65" })]),
    ).toBeUndefined();
  });
});
