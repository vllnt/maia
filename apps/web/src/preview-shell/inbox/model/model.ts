/**
 * The Inbox (owner decision 31): one queue of what waits for a principal.
 * It lists the Sessions that wait on the person (`waitingOf`): their
 * questions, approvals, plans and failures, so it counts what the rail and
 * the Sessions panel count; then the Node's own open items (`inbox.list`)
 * no waiting Session stands for, which the person marks Done or snoozes.
 * A `read` item is a text a Session posted for the person (MUSTREAD-1): the
 * detail pane shows it, and Mark read settles it.
 * Mentions, assignments and review requests have no item source yet (R-MP5).
 */

import type { SessionWait } from "../..";

/** What an item asks of the person. */
export type InboxKind =
  | "approval"
  | "assignment"
  | "drift"
  | "failure"
  | "finished"
  | "mention"
  | "proposal"
  | "question"
  | "read"
  | "review"
  | "secret";

/** The filter tabs: All, Mentions, Approvals and Assigned to me. */
export type InboxFilter = "all" | "approvals" | "assigned" | "mentions";

export type InboxState = "done" | "open" | "snoozed";

/** Where an item came from: Workspace › Project › Session (or goal). */
export type InboxPlace = {
  readonly goalId?: string;
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly workspaceId: string;
};

export type InboxItem = {
  /** Who sent it: a person, an Agent or a Team id of the roster. */
  readonly actorId: string;
  /** ISO time it arrived. */
  readonly at: string;
  /** The quoted text: the question, the mention, the proposal's reason. */
  readonly detail?: string;
  readonly id: string;
  readonly kind: InboxKind;
  /** The Node's Inbox item behind it: Done (`inbox.settle`) and Snooze (`inbox.snooze`) change it at this revision. */
  readonly node?: { readonly id: string; readonly revision: string };
  /** The Node's own words for a failure, which can be a raw error: folded under the plain line, never the detail itself. */
  readonly nodeWords?: string;
  /** For an approval or a proposal: the exact operation the person confirms. */
  readonly operation?: {
    /** The operation's protocol method, shown in the confirmation. */
    readonly method: string;
    /** One line: what will change. */
    readonly summary: string;
    /** The exact target, never "all". */
    readonly target: string;
  };
  /** For a question: the answers on offer; the first is the recommended one. */
  readonly options?: readonly string[];
  readonly place: InboxPlace;
  /** Why an Agent proposes it: one line. */
  readonly reason?: string;
  /** For a secret: the name the Session asked for, which the person sets (`secret.set.*`). */
  readonly secretName?: string;
  /** ISO time a snoozed item comes back. */
  readonly snoozedUntil?: string;
  readonly state: InboxState;
  /** The action in words, after the actor's name: "asked you a question". */
  readonly summary: string;
  readonly unread: boolean;
  /** What the Session behind the item waits on, read and answered through the request book. */
  readonly wait?: SessionWait;
};

/** A key's triage action, or `undefined` for a key the list leaves alone. */
export type InboxKeyAction =
  | "archive"
  | "done"
  | "next"
  | "open"
  | "previous"
  | "snooze"
  | "toggle-unread";
