import type { Session, SessionObservation } from "@maiaos/sdk";

export type SessionRuntime = NonNullable<SessionObservation["runtime"]>;

/**
 * Why a Session needs a person, as the Node reports it (`session.list` and
 * `session.observe` carry it). The client derives none of these values.
 */
export type AttentionReason = NonNullable<SessionObservation["attention"]>;

export type AttentionItem = {
  readonly projectId: string;
  readonly reason: AttentionReason;
  readonly sessionId: string;
  readonly updatedAt: string;
};

/** Most urgent first: a person blocks the work, then failures, then review. */
const SEVERITY: readonly AttentionReason[] = [
  "approval_pending",
  "question",
  "failed",
  "turn_failed",
  "stalled",
  "settled_unreviewed",
];

/** Bounds the list a person triages; the portfolio list shows the rest. */
export const MAX_ATTENTION_ITEMS = 500;

const byUrgency = (left: AttentionItem, right: AttentionItem): number =>
  SEVERITY.indexOf(left.reason) - SEVERITY.indexOf(right.reason) ||
  right.updatedAt.localeCompare(left.updatedAt) ||
  left.sessionId.localeCompare(right.sessionId);

/**
 * The ordered, bounded list of Sessions the Node says need a person now.
 * A Session the Node reports nothing for is absent.
 */
export const deriveAttention = (
  sessions: Iterable<Session>,
  reasons: ReadonlyMap<string, AttentionReason>,
): readonly AttentionItem[] =>
  [...sessions]
    .flatMap((session) => {
      const reason = reasons.get(session.id);
      return reason === undefined
        ? []
        : [
            {
              projectId: session.projectId,
              reason,
              sessionId: session.id,
              updatedAt: session.updatedAt,
            },
          ];
    })
    .toSorted(byUrgency)
    .slice(0, MAX_ATTENTION_ITEMS);

/** Short labels for people; the Node's value stays the source. */
export const attentionLabel = (reason: AttentionReason): string => {
  switch (reason) {
    case "approval_pending":
      return "Needs approval";
    case "failed":
      return "Failed";
    case "question":
      return "Question";
    case "settled_unreviewed":
      return "Review";
    case "stalled":
      return "Stalled";
    case "turn_failed":
      return "Turn failed";
  }
};
