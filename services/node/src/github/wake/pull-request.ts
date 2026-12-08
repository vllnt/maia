import type { DatabaseSync } from "node:sqlite";

import type { PullRequestTriggerTopic } from "@maiaos/protocol";

import {
  endTargetTriggers,
  recordTargetTriggerFires,
} from "../../trigger/storage/index.js";

/**
 * The `pull_request` trigger source over the Node's pull request links. A
 * Session arms a trigger on a link of its Project; the watcher polls a link
 * while a person watches it or a trigger waits on it, and each poll fires
 * the armed triggers whose topics its events name. A merge or a close ends
 * every trigger on the link; a link the Node no longer reads, or one a
 * person unlinked, fails them.
 */

/** Why every trigger on a link ended: it merged or closed, the Node no longer reads it, or a person unlinked it. */
type EndReason =
  "pr_closed" | "pr_merged" | "pr_unlinked" | "target_unreadable";

/**
 * Ends every armed `pull_request` trigger on a link, in the caller's open
 * transaction: `fired` once the pull request merged or closed, `failed`
 * once the Node no longer reads it or a person unlinked it.
 */
export const endPullRequestTriggers = (
  database: DatabaseSync,
  input: {
    readonly linkId: string;
    readonly reason: EndReason;
    readonly recordedAt: string;
  },
): number =>
  endTargetTriggers(database, {
    reason: input.reason,
    recordedAt: input.recordedAt,
    source: "pull_request",
    state:
      input.reason === "pr_merged" || input.reason === "pr_closed"
        ? "fired"
        : "failed",
    targetKey: input.linkId,
  });

/** One event a reading shows, under its key and the topic it fires. */
export type PullRequestTriggerEvent = {
  readonly key: string;
  readonly topic: PullRequestTriggerTopic;
  /** When a person wrote a comment or a review; a trigger armed after it does not fire for it. */
  readonly writtenAt?: string;
};

/**
 * Fires the armed `pull_request` triggers on a link for each event a
 * reading shows, in the caller's open transaction. A trigger fires once
 * per event, so a state that holds fires a trigger armed after it once
 * and never again; a comment or a review fires a trigger armed before a
 * person wrote it, never one armed after. A merge or a close then ends
 * every trigger on the link, after its own fire.
 */
export const recordPullRequestTriggerFires = (
  database: DatabaseSync,
  input: {
    readonly events: readonly PullRequestTriggerEvent[];
    readonly linkId: string;
    readonly recordedAt: string;
  },
): void => {
  const { events, linkId, recordedAt } = input;
  const detailJson = JSON.stringify({ linkId });
  events.forEach(({ key, ...event }) => {
    recordTargetTriggerFires(database, {
      ...event,
      detailJson,
      eventKey: key,
      recordedAt,
      source: "pull_request",
      targetKey: linkId,
    });
  });
  const ended = events
    .map(({ topic }) => topic)
    .find((topic) => topic === "merged" || topic === "closed");
  if (ended !== undefined)
    endPullRequestTriggers(database, {
      linkId,
      reason: ended === "merged" ? "pr_merged" : "pr_closed",
      recordedAt,
    });
};
