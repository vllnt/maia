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
 */
export const TRIGGER_SOURCE_REGISTRY = {
  session: { target: "session", topics: ["turn.settled", "question"] },
  time: { target: "none", topics: ["due"] },
} as const;

export type TriggerSourceKind = keyof typeof TRIGGER_SOURCE_REGISTRY;
export const TRIGGER_SOURCES: readonly TriggerSourceKind[] = [
  "session",
  "time",
];

export const SESSION_TRIGGER_TOPICS: typeof TRIGGER_SOURCE_REGISTRY.session.topics =
  TRIGGER_SOURCE_REGISTRY.session.topics;
export type SessionTriggerTopic = (typeof SESSION_TRIGGER_TOPICS)[number];
export const TIME_TRIGGER_TOPICS: typeof TRIGGER_SOURCE_REGISTRY.time.topics =
  TRIGGER_SOURCE_REGISTRY.time.topics;
export type TriggerTopic =
  (typeof TIME_TRIGGER_TOPICS)[number] | SessionTriggerTopic;
