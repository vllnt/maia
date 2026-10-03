import type { Approval } from "@maiaos/protocol";
import type { Effect } from "effect";

import type { SessionItemSink } from "../../session/stream/index.js";

/** One request a worker's harness raises for a person during a turn. */
export type WorkerApprovalAsk = Pick<
  Approval,
  | "executor"
  | "forSessionOffered"
  | "kind"
  | "options"
  | "reason"
  | "sessionId"
  | "summary"
  | "turnId"
  | "workspaceId"
>;

/** What the adapter tells the vendor: anything but a person's yes denies. */
export type WorkerApprovalOutcome =
  | { readonly answer: string; readonly decision: "answer" }
  | { readonly decision: "approve"; readonly forSession: boolean }
  | { readonly decision: "deny"; readonly reason: string };

/**
 * The Node's hold on worker requests: `ask` records the request, shows it as
 * an `approval_request` item and waits for a person, its expiry or the end
 * of the Session or turn. It never fails; a failure denies.
 */
export type WorkerApprovals = {
  readonly ask: (
    request: WorkerApprovalAsk,
    items?: SessionItemSink,
  ) => Effect.Effect<WorkerApprovalOutcome>;
};
