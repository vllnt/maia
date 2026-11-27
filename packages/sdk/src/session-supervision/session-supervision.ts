import type {
  ProtocolError,
  Session,
  SessionRemoteChild,
  SessionShowResult,
} from "@maiaos/protocol";

/**
 * What one Node answered, or the refusal it sent. A Node that gave no reply
 * answers `node_unavailable`, which is never a refusal from that Node.
 */
export type SupervisionAnswer<TValue> =
  | { readonly error: ProtocolError; readonly ok: false }
  | { readonly ok: true; readonly value: TValue };

/** The code a client reports for a Node that gave no reply. */
export const NO_REPLY_CODE = "node_unavailable";

/**
 * What supervision found for one child on another Node: `stopped` with the
 * state its Node reported, `orphaned` when its Node gave no reply by the
 * fleet ask deadline, `reconciled` once its Node answered for an orphan,
 * `unreachable` for an orphan whose Node is still silent, and `refused` when
 * its Node answered with a refusal. No child reads as stopped without its
 * Node's answer.
 */
export type ChildSupervision = {
  readonly error?: ProtocolError;
  readonly node: string;
  readonly orphanedAt?: string;
  readonly outcome:
    "orphaned" | "reconciled" | "refused" | "stopped" | "unreachable";
  readonly sessionId: string;
  readonly state?: Session["state"];
};

/**
 * The orphan record of `childSessionId` among the answers of every Node to a
 * `session.show` of its parent: the Node that holds the parent lists it.
 * Undefined when no Node marks it orphaned.
 */
export const orphanRecordOf = (
  answers: readonly Pick<SessionShowResult, "remoteChildren">[],
  childSessionId: string,
): SessionRemoteChild | undefined =>
  answers
    .flatMap(({ remoteChildren }) => remoteChildren ?? [])
    .find(
      (child) =>
        child.sessionId === childSessionId && child.state === "orphaned",
    );
