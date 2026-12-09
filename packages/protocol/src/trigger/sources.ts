/**
 * The static source registry: each kind of event a trigger may wait on, the
 * topics it reports and what it watches. Adding a source adds an entry here
 * and its Node adapter; nothing loads a source at run time.
 *
 * - `session`: another Session of the same Project on this Node.
 *   `turn.settled` when one of its turns ends (it finished), `question` when
 *   it asks a person a question.
 * - `time`: the Node's clock. `due` at one instant, or at every slot of an
 *   interval.
 * - `pull_request`: a pull request a Session of the same Project linked on
 *   this Node, read from its code host. Checks at the head commit (all
 *   passed, one failed, one awaiting approval, all done, none reported after
 *   a quarter hour), a review approving or requesting changes, a comment, a
 *   conflict, a base the branch is behind, a removal from the merge queue,
 *   and the merge or close, which ends every trigger on the pull request.
 */
export const TRIGGER_SOURCE_REGISTRY = {
  ["pull_request"]: {
    target: "pull_request_link",
    topics: [
      "checks.passed",
      "checks.failed",
      "checks.awaiting_approval",
      "checks.all_done",
      "checks.none_reported",
      "review.approved",
      "review.changes_requested",
      "comment",
      "conflict",
      "rebase_required",
      "merge_queue.removed",
      "merged",
      "closed",
    ],
  },
  session: { target: "session", topics: ["turn.settled", "question"] },
  time: { target: "none", topics: ["due"] },
} as const;

export type TriggerSourceKind = keyof typeof TRIGGER_SOURCE_REGISTRY;
export const TRIGGER_SOURCES: readonly TriggerSourceKind[] = [
  "session",
  "time",
  "pull_request",
];

export const SESSION_TRIGGER_TOPICS: typeof TRIGGER_SOURCE_REGISTRY.session.topics =
  TRIGGER_SOURCE_REGISTRY.session.topics;
export type SessionTriggerTopic = (typeof SESSION_TRIGGER_TOPICS)[number];
export const TIME_TRIGGER_TOPICS: typeof TRIGGER_SOURCE_REGISTRY.time.topics =
  TRIGGER_SOURCE_REGISTRY.time.topics;
export const PULL_REQUEST_TRIGGER_TOPICS: typeof TRIGGER_SOURCE_REGISTRY.pull_request.topics =
  TRIGGER_SOURCE_REGISTRY.pull_request.topics;
export type PullRequestTriggerTopic =
  (typeof PULL_REQUEST_TRIGGER_TOPICS)[number];
export type TriggerTopic =
  | (typeof TIME_TRIGGER_TOPICS)[number]
  | PullRequestTriggerTopic
  | SessionTriggerTopic;
