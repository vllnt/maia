import {
  NODE_LIFECYCLE_TONE,
  type StatusTone,
} from "@maiaos/client-core/status-tone";

import type { NodeReach, NodeStatus, UpdateCheck, UpdatePolicy } from "..";
import { relativeText } from "..";

/** The Node's word for its place in its life, as the sidebar's Node row words it. */
export const LIFECYCLE = {
  draining: { label: "Draining", tone: NODE_LIFECYCLE_TONE.draining },
  failed: { label: "Failed", tone: NODE_LIFECYCLE_TONE.failed },
  ready: { label: "Connected", tone: NODE_LIFECYCLE_TONE.ready },
  starting: { label: "Starting", tone: NODE_LIFECYCLE_TONE.starting },
  stopped: { label: "Stopped", tone: NODE_LIFECYCLE_TONE.stopped },
};

/** The storage check as one line: the Node's integrity answer and its schema version. */
export const storageText = ({ storage }: NodeStatus): string =>
  storage.integrity === "ok"
    ? `Healthy, schema ${String(storage.schemaVersion)}`
    : `Unavailable, schema ${String(storage.schemaVersion)}`;

/** The private-network listener in a line: off, listening where, or why it failed. */
export const reachText = ({ bind, code, state }: NodeReach): string => {
  if (state === "off") return "Off: the Node listens on this machine only";
  if (state === "failed")
    return code === undefined ? "Failed to open" : `Failed to open (${code})`;
  return bind === undefined
    ? "Listening"
    : `Listening on ${bind.address}:${String(bind.port)}`;
};

export const POLICY_LABEL: Readonly<Record<UpdatePolicy, string>> = {
  automatic: "Install automatically",
  manual: "Install when you choose",
  notify: "Tell me, then I choose",
};

export type UpdateView = {
  readonly checked: string;
  readonly headline: { readonly label: string; readonly tone: StatusTone };
};

/** What the updater found, in one headline and when it last looked. */
export const updateView = (update: UpdateCheck, now: number): UpdateView => {
  const checked =
    update.checkedAt === undefined
      ? "Not checked yet"
      : (relativeText(update.checkedAt, now) ?? "Unknown time");
  if (update.paused)
    return { checked, headline: { label: "Updates paused", tone: "off" } };
  if (update.available !== undefined && update.available !== update.current)
    return {
      checked,
      headline: { label: `${update.available} available`, tone: "needs-you" },
    };
  return { checked, headline: { label: "Up to date", tone: "ok" } };
};

const USER_NAMESPACES = {
  allowed: "user namespaces allowed",
  ["no_nesting"]: "user namespaces without nesting",
  restricted: "user namespaces restricted",
} as const;

/** What the executors' sandboxes find on the host, in one line; a Node off Linux reports none. */
export const sandboxText = ({
  executorHost,
}: Pick<NodeStatus, "executorHost">): string =>
  executorHost === undefined
    ? "Not reported (the Node reads it on Linux only)"
    : [
        `bubblewrap ${executorHost.bubblewrap}`,
        `socat ${executorHost.socat}`,
        USER_NAMESPACES[executorHost.userNamespaces],
        ...(executorHost.readDenials === "inside_tmp"
          ? ["read denials inside /tmp (refuses Codex)"]
          : []),
      ].join(" · ");
