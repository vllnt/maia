import type { RemoteNodeListResult, RemoteNodeRecord } from "@maiaos/protocol";

type NodeUpdate = NonNullable<RemoteNodeRecord["update"]>;

/**
 * One record of the updater: what it remembers of a Node, in the fields
 * `node.update.show` lists, and the transport, root and profile its state key
 * names. The Node's composition root hands in the updater's own reader, which
 * this shape must accept.
 */
export type UpdaterEntry = {
  readonly identity?: {
    readonly profile: string;
    readonly root: string;
    readonly transport: string;
  };
  readonly view: Omit<
    Extract<NodeUpdate, { readonly state: "recorded" }>,
    "paused" | "pauseReason" | "state"
  >;
};

/** Every record of the updater, beside its pause flag and the reason for it. */
export type UpdaterListing = {
  readonly nodes: readonly UpdaterEntry[];
  readonly paused: boolean;
  readonly reason?: string;
};

/** The updater's records: every record, or the reason it could not read them. */
export type UpdaterReading = UpdaterListing | { readonly unreadable: string };

/** The transport and profile of a listed Node; a Node with no install root of its own leaves `root` out. */
type Target = {
  readonly profile: string;
  readonly root?: string;
  readonly transport: string;
};

const REASON_LIMIT = 256;

const unknownUpdate = (reason: string): NodeUpdate => ({
  reason: reason.slice(0, REASON_LIMIT),
  state: "unknown",
});

/**
 * An updater root names the install root as the config spelled it: absolute,
 * or `~/` under the host's home. A registry root is the absolute path the
 * install resolved, so a home-relative one matches by its tail; a Node with no
 * root of its own (registered, or this machine's) matches any.
 */
const rootMatches = (spec: string, root: string | undefined): boolean => {
  if (root === undefined) return true;
  return spec.startsWith("~/") ? root.endsWith(spec.slice(1)) : spec === root;
};

const matching = (
  entries: readonly UpdaterEntry[],
  target: Target,
): readonly UpdaterEntry[] =>
  entries.filter(
    ({ identity }) =>
      identity?.transport === target.transport &&
      identity.profile === target.profile &&
      rootMatches(identity.root, target.root),
  );

const recorded = (
  entry: UpdaterEntry,
  { paused, reason }: UpdaterListing,
): NodeUpdate => ({
  ...entry.view,
  ...(reason === undefined ? {} : { pauseReason: reason }),
  paused,
  state: "recorded",
});

/**
 * Each target's update state, in order. A skipped target (undefined) and a
 * target with no matching record get none. A target that matches more than one
 * record, or whose record also matches another target, is unknown: the join
 * never picks one.
 */
const updateStates = (
  reading: UpdaterReading,
  targets: readonly (Target | undefined)[],
): readonly (NodeUpdate | undefined)[] => {
  if ("unreadable" in reading)
    return targets.map((target) =>
      target === undefined ? undefined : unknownUpdate(reading.unreadable),
    );
  const found = targets.map((target) =>
    target === undefined ? [] : matching(reading.nodes, target),
  );
  return found.map((candidates) => {
    const [entry] = candidates;
    if (entry === undefined) return;
    if (candidates.length > 1)
      return unknownUpdate(
        `${String(candidates.length)} updater records match this Node (${candidates.map(({ view }) => view.name).join(", ")}), so it cannot tell which one is current.`,
      );
    return found.filter((others) => others.includes(entry)).length > 1
      ? unknownUpdate(
          `The updater record ${entry.view.name} matches more than one Node in this list, so it cannot tell which one it describes.`,
        )
      : recorded(entry, reading);
  });
};

/** A removed Node is no longer on its host, so the updater has nothing to say about it. */
const targetOf = (node: RemoteNodeRecord): Target | undefined =>
  node.state === "removed"
    ? undefined
    : {
        profile: node.profile,
        ...(node.root === undefined ? {} : { root: node.root }),
        transport: `ssh:${node.host}`,
      };

/**
 * The registry's Nodes and this machine's own, each with what the updater
 * says about it, joined by transport, root and profile and never by name: the
 * updater's names come from its config file and may differ from the registry's.
 */
export const withUpdateStates = (input: {
  readonly nodes: readonly RemoteNodeRecord[];
  /** The profile this Node runs, which names this machine's Node in the updater's records. */
  readonly profile: string;
  readonly reading: UpdaterReading;
}): Pick<RemoteNodeListResult, "local" | "nodes"> => {
  const { nodes, profile, reading } = input;
  const [local, ...states] = updateStates(reading, [
    { profile, transport: "local" },
    ...nodes.map(targetOf),
  ]);
  return {
    ...(local === undefined ? {} : { local: { update: local } }),
    nodes: nodes.map((node, index) => {
      const update = states[index];
      return update === undefined ? node : { ...node, update };
    }),
  };
};
