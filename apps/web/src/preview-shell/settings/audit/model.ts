/** How an operation ended: applied, failed on the way, or refused until someone confirms. */
export type AuditResult = "done" | "failed" | "refused";

/**
 * The receipt behind an event: what the Node recorded when it ran the
 * operation. No Node source yet: the Node does not tell people apart yet, so no field
 * here has an SDK source (runtime ask R-MP1).
 */
export type AuditReceipt = {
  readonly confirmerId?: string;
  /** The digest of the normalized input that the confirmation covers. */
  readonly digest: string;
  readonly idempotencyKey: string;
  readonly operation: string;
  readonly outcome: string;
  readonly revision: number;
};

export type AuditEvent = {
  /** A stable code a machine can filter on, such as `member.suspend`. */
  readonly action: string;
  readonly actorId: string;
  readonly at: string;
  readonly id: string;
  /** The person an Agent acted for. */
  readonly onBehalfOfId?: string;
  readonly projectId?: string;
  readonly receipt: AuditReceipt;
  readonly result: AuditResult;
  /** What happened, as a sentence a person reads. */
  readonly sentence: string;
  /** What it happened to. */
  readonly target: string;
};
