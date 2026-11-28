import type {
  ProtocolError,
  Session,
  SessionRemoteChild,
  SessionResumeParameters,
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
 * What supervision found for one Session below a parent: `stopped` with the
 * state its Node reported, `orphaned` when its Node gave no reply by the
 * fleet ask deadline, `reconciled` once its Node answered for an orphan,
 * `unreachable` for an orphan whose Node is still silent or a stop that got
 * no reply, and `refused` when its Node answered with a refusal or the walk
 * refused to go past it. No Session reads as stopped without its Node's
 * answer.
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

/** A Node that gave no answer a walk needed: the Sessions it holds were not checked. */
export type UnansweredNode = {
  readonly error: ProtocolError;
  readonly node: string;
};

/**
 * One line of a subtree's supervision (D-389): a descendant with its own
 * parent, or a Node that did not answer.
 */
export type DescendantSupervision =
  (ChildSupervision & { readonly parentSessionId: string }) | UnansweredNode;

declare const supervisedClaim: unique symbol;

/**
 * The parent claim of a resume (D-336) as `resumeSupervised` alone makes it,
 * after its wait for reconciliation (D-236). The request a Node gets is the
 * protocol's. No client method takes a plain claim, so a resume that carries
 * one outside that path does not typecheck; and the SDK's request boundary
 * lets a claim leave as the same object that path made for that resume and
 * no other, so it refuses a cast, a copy or a request built by hand before
 * anything leaves.
 */
export type SupervisedResumeClaim = NonNullable<
  SessionResumeParameters["parent"]
> & { readonly [supervisedClaim]: true };

/** A resume as a client sends it: the protocol's parameters, with no parent claim but the one `resumeSupervised` made. */
export type SessionResumeRequest = Omit<SessionResumeParameters, "parent"> & {
  readonly parent?: SupervisedResumeClaim;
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
