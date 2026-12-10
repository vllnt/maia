import type { LocalNodeStatusResult } from "@maiaos/sdk";
import { Effect } from "effect";

import { type Fault, readNode } from "../connection";
import type { Loaded } from "../host";

/** The Node's word for its place in its life: `ready`, `draining`, `starting`, `stopped` or `failed`. */
export type NodeLifecycle = LocalNodeStatusResult["lifecycle"];

/** What `node.status` tells the app: the Node's lifecycle and the name of its profile. */
export type NodeReading = {
  readonly lifecycle: NodeLifecycle;
  readonly name: string;
};

/** The Node's lifecycle and name, or why it gave none. */
export const readNodeStatus = readNode((client, options) =>
  client.status(options),
).pipe(
  Effect.map(({ lifecycle, profile }): NodeReading => ({
    lifecycle,
    name: profile,
  })),
);

/**
 * How the app shows the connection: a tone for the dot, the words that
 * describe the state (`label`) and the line a row shows beside the dot
 * (`text`: the Node's name, or why there is none).
 */
export type NodeStatusView = {
  readonly label: string;
  readonly text: string;
  readonly tone: "danger" | "neutral" | "success" | "warning";
};

const LIFECYCLE: Readonly<
  Record<NodeLifecycle, Pick<NodeStatusView, "label" | "tone">>
> = {
  draining: { label: "Draining", tone: "warning" },
  failed: { label: "Node failed", tone: "danger" },
  ready: { label: "Connected", tone: "success" },
  starting: { label: "Node starting", tone: "warning" },
  stopped: { label: "Node stopped", tone: "danger" },
};

const FAILURE: Readonly<Record<Fault, string>> = {
  busy: "Refreshing…",
  denied: "Access denied",
  failed: "Node error",
  full: "Node has no room",
  offline: "Node unreachable",
  unavailable: "Node out of date",
};

/** What a row says while no Node answers. */
export const NO_NODE = "None connected.";

/** What the shell shows for the state of the read of `node.status`. */
export const nodeStatusView = (
  status: Loaded<NodeReading, Fault>,
): NodeStatusView => {
  if (status.status === "loading")
    return { label: "Connecting", text: "Connecting…", tone: "neutral" };
  return status.status === "ready"
    ? { ...LIFECYCLE[status.value.lifecycle], text: status.value.name }
    : { label: FAILURE[status.fault], text: NO_NODE, tone: "danger" };
};
