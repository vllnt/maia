import type { ReloadReason } from "@maiaos/client-core/records";

import type { Fault } from "../host/index.js";

const RELOAD_TEXT: Readonly<Record<ReloadReason, string>> = {
  "instance-changed": "The Node restarted, so the list was read again.",
  resync: "The list was read again to catch up with the Node.",
  "subscription-lost": "The live feed dropped, so the list was read again.",
};

/** The state before the first answer of the Node. */
export const Loading = ({ what }: { readonly what: string }) => (
  <p className="notice" data-state="loading" role="status">
    Loading {what}…
  </p>
);

/**
 * Why a read failed, in the words of the screen: `unavailable` names the
 * request the Node must meet (the `unavailable` text), and `denied`,
 * `not_found` and `offline` say what the screen knows.
 */
export const FaultNotice = ({
  fault,
  unavailable,
}: {
  readonly fault: Fault;
  /** The sentence that names the runtime request, for a Node that lacks the read. */
  readonly unavailable: string;
}) => {
  if (fault === "unavailable")
    return (
      <div className="notice" data-state="unavailable" role="status">
        <p className="notice-title">Not on this Node yet</p>
        <p>{unavailable}</p>
      </div>
    );
  if (fault === "denied")
    return (
      <div className="notice" data-state="denied" role="status">
        <p className="notice-title">Not allowed</p>
        <p>This session may not read this list from the Node.</p>
      </div>
    );
  if (fault === "not_found")
    return (
      <div className="notice" data-state="not_found" role="status">
        <p className="notice-title">Not found</p>
        <p>The Node holds no such record. It may have been removed.</p>
      </div>
    );
  return (
    <div className="notice" data-state="offline" role="status">
      <p className="notice-title">Node not answering</p>
      <p>The list returns when the Node answers.</p>
    </div>
  );
};

/** The short notice that a snapshot reloaded, and why. */
export const Reloaded = ({ reason }: { readonly reason: ReloadReason }) => (
  <p className="notice" data-state="reloaded" role="status">
    {RELOAD_TEXT[reason]}
  </p>
);

/** The notice that a list holds the first records of a longer one. */
export const Truncated = ({
  label,
  limit,
}: {
  readonly label: string;
  readonly limit: number;
}) => (
  <p className="notice" data-state="truncated" role="status">
    Showing the first {limit} {label}. The Node holds more.
  </p>
);
