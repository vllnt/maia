import type { ShellNodeTarget } from "@maiaos/sdk/shell";

/**
 * How the page reaches a Node. A shell reaches its local Node and the
 * remote Nodes that Node registered through its bridge (`target`). A later
 * slice adds an HTTPS origin with its own pairing as a second kind; the
 * host that opens a Node reads this, and no screen does.
 */
export type NodeRoute = {
  readonly kind: "shell";
  readonly target: ShellNodeTarget;
};

/** A Node the page can show: what a person reads and picks, and how the host reaches it. */
export type NodeEntry = {
  /** Unique among the host's Nodes; the host keys the page's tree by it. */
  readonly key: string;
  readonly label: string;
  /** True when the Node sends the page its changes; otherwise its reads poll. */
  readonly live: boolean;
  /** False when the Node's registry says it cannot serve now. */
  readonly reachable: boolean;
  readonly route: NodeRoute;
};

/** The Node a shell's page opens on: the shell's own. */
export const LOCAL_SHELL_NODE: NodeEntry = {
  key: "local",
  label: "This machine",
  live: true,
  reachable: true,
  route: { kind: "shell", target: "local" },
};

/**
 * The page's current Node and one connection per Node it opened. `open`
 * makes a Node's page the first time a person picks it; a later pick reuses
 * that page, so its reads and their held answers stay its own.
 */
export type NodeSwitch<TPage> = {
  readonly current: () => NodeEntry;
  readonly pageOf: (entry: NodeEntry) => TPage;
  /** Makes `entry` current and tells every listener; picking the current Node changes nothing. */
  readonly select: (entry: NodeEntry) => void;
  readonly subscribe: (listener: () => void) => () => void;
};

/** `open` once per Node key: a later call hands back the page the first one made. */
const openedOnce = <TPage>(open: (entry: NodeEntry) => TPage) => {
  const pages = new Map<string, TPage>();
  return (entry: NodeEntry): TPage => {
    const held = pages.get(entry.key);
    if (held !== undefined) return held;
    const made = open(entry);
    pages.set(entry.key, made);
    return made;
  };
};

export const makeNodeSwitch = <TPage>(
  first: NodeEntry,
  open: (entry: NodeEntry) => TPage,
): NodeSwitch<TPage> => {
  let current = first;
  const listeners = new Set<() => void>();
  return {
    current: () => current,
    pageOf: openedOnce(open),
    select: (entry) => {
      if (entry.key === current.key) return;
      current = entry;
      listeners.forEach((listener) => {
        listener();
      });
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
