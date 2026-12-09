/** What the Node does on its own, not at a client's request. */
export type NodeAutomationPurpose =
  | "harness-updater"
  | "kept-answer"
  | "message-wake"
  | "parent-wake"
  | "pr-watcher"
  | "routine-scheduler"
  | "self-wake"
  | "trigger"
  | "usage-limit";

/**
 * The actor of work the Node starts itself. It acts for no client and holds
 * no credential: no bearer or Session credential resolves to it, so in-process
 * code alone acts as it, within the scope that code authorizes. Each purpose
 * names the subject whose work a receipt records, such as a Routine. Never
 * `actor_local_user` (D-138).
 */
export const nodeAutomationActorId = (
  purpose: NodeAutomationPurpose,
  subjectId: string,
): string => `actor_node-automation_${purpose}_${subjectId}`;

/** Whether the actor is the Node acting for this purpose, whatever its subject. */
export const isNodeAutomationActor = (
  purpose: NodeAutomationPurpose,
  actorId: string,
): boolean => actorId.startsWith(nodeAutomationActorId(purpose, ""));
