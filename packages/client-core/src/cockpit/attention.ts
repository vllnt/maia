import type { Session, SessionObservation } from "@maiaos/sdk";

export type SessionRuntime = NonNullable<SessionObservation["runtime"]>;

/**
 * Why a Session needs a person, most urgent first. Every reason comes from a
 * Node-reported Session state or runtime observation; the client invents
 * none and drops the item as soon as the Node reports it settled.
 */
export type AttentionReason =
  "failed" | "interrupted" | "recovering" | "stalled" | "waiting-approval";

export type AttentionItem = {
  readonly projectId: string;
  readonly reason: AttentionReason;
  readonly sessionId: string;
  readonly updatedAt: string;
};

const SEVERITY: readonly AttentionReason[] = [
  "waiting-approval",
  "failed",
  "stalled",
  "interrupted",
  "recovering",
];

/** Bounds the list a person triages; the portfolio list shows the rest. */
export const MAX_ATTENTION_ITEMS = 500;

const reasonFor = (
  session: Session,
  runtime: SessionRuntime | undefined,
): AttentionReason | undefined => {
  if (session.state === "waiting-approval") return "waiting-approval";
  if (session.state === "failed") return "failed";
  if (runtime?.health === "stalled") return "stalled";
  if (session.state === "interrupted") return "interrupted";
  if (session.state === "recovering") return "recovering";
  return undefined;
};

const byUrgency = (left: AttentionItem, right: AttentionItem): number =>
  SEVERITY.indexOf(left.reason) - SEVERITY.indexOf(right.reason) ||
  right.updatedAt.localeCompare(left.updatedAt) ||
  left.sessionId.localeCompare(right.sessionId);

/** The ordered, bounded list of Sessions that need a person now. */
export const deriveAttention = (
  sessions: Iterable<Session>,
  runtimes: ReadonlyMap<string, SessionRuntime>,
): readonly AttentionItem[] =>
  [...sessions]
    .flatMap((session) => {
      const reason = reasonFor(session, runtimes.get(session.id));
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

/** Short labels for people; the reason code stays the source. */
export const attentionLabel = (reason: AttentionReason): string => {
  switch (reason) {
    case "failed":
      return "Failed";
    case "interrupted":
      return "Interrupted";
    case "recovering":
      return "Recovering";
    case "stalled":
      return "Stalled";
    case "waiting-approval":
      return "Needs approval";
  }
};
