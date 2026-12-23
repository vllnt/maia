import type { DatabaseSync } from "node:sqlite";

import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";

import type { PreviewProofs } from "../../session/preview-proof/index.js";

const GOAL_METHODS = [
  "goal.clear",
  "goal.list",
  "goal.mark",
  "goal.set",
  "goal.show",
  "goal.transition",
  "goal.update",
  "session.pause.confirm",
  "session.pause.preview",
] as const;

export type GoalRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: (typeof GOAL_METHODS)[number] }
>;
export type GoalPauseRequest = Extract<
  GoalRequest,
  { readonly method: `session.pause.${string}` }
>;
/** A goal change, which the kernel runs; the reads and the pause keep the store path. */
export type GoalMutationRequest = Exclude<
  GoalRequest,
  GoalPauseRequest | { readonly method: "goal.list" | "goal.show" }
>;
export type GoalResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: (typeof GOAL_METHODS)[number] }
>;

/** Who changes a goal: a person, or a parent acting as the Session `actingSessionId` through its own credential. */
export type GoalCaller = {
  readonly actingSessionId?: string;
  readonly actorId: string;
};

export type GoalStoreContext = {
  /** The Session the actor acts as: a parent through its own credential; absent for a person. */
  readonly actingSessionId?: string;
  readonly actorId: string;
  readonly database: DatabaseSync;
  readonly now: string;
  /** The Node's one set of preview proofs, which a pause preview seals with. */
  readonly previewProofs: PreviewProofs;
};

const GOAL_METHOD_SET: ReadonlySet<string> = new Set(GOAL_METHODS);

export const isGoalRequest = (
  request: LocalNodeRequestPayload,
): request is GoalRequest => GOAL_METHOD_SET.has(request.method);

const GOAL_MUTATION_METHODS: ReadonlySet<string> = new Set<
  GoalMutationRequest["method"]
>(["goal.clear", "goal.mark", "goal.set", "goal.transition", "goal.update"]);

export const isGoalMutationRequest = (
  request: GoalRequest,
): request is GoalMutationRequest => GOAL_MUTATION_METHODS.has(request.method);

/** Each Session's goal keeps its own journal stream, named by the Session. */
export const SESSION_GOAL_AGGREGATE = "session-goal";
