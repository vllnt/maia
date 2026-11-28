/**
 * The Project Settings view model, as the Node holds it: instructions
 * (`project.instructions.show`), knowledge files (`project.knowledge.list`)
 * and the Session guard (`project.guard.show`).
 */

/** One knowledge file: its relative path and its length in bytes. */
export type KnowledgeFile = {
  readonly bytes: number;
  readonly path: string;
};

/** The Session guard limits, by their protocol names. */
export type GuardLimits = {
  readonly maxDepth: number;
  readonly maxLeasesPerSession: number;
  readonly maxLiveChildren: number;
  readonly maxMessagesPerMinute: number;
};

export type GuardLimitKey = keyof GuardLimits;

/** What the Project's coordinator may do with pending approvals. */
export type CoordinatorGrant = "answer" | "decide" | "none";

export type ProjectGuard = {
  readonly coordinator: CoordinatorGrant;
  readonly limits: GuardLimits;
};

export type ProjectSetup = {
  readonly guard: ProjectGuard;
  readonly instructions: string;
  readonly knowledge: readonly KnowledgeFile[];
};

/** One line of the instructions change preview. */
export type ChangeLine = {
  /** Its side and line number, such as `old-3` or `new-5`: unique in one preview. */
  readonly id: string;
  readonly kind: "added" | "kept" | "removed";
  readonly text: string;
};

/** A change the page asks the Node for; `onDone` runs with the Node's receipt. */
export type ProjectRequest = { readonly onDone?: () => void } & (
  | {
      readonly kind: "instructions";
      readonly projectId: string;
      readonly text: string;
    }
  | {
      readonly kind: "remove-file";
      readonly path: string;
      readonly projectId: string;
    }
);

/** Project Settings' read of the Node; `refresh` reads again at once. */
export type ProjectRead =
  | {
      readonly refresh: () => void;
      readonly setup: ProjectSetup;
      readonly status: "ready";
    }
  | { readonly status: "failed"; readonly text: string }
  | { readonly status: "loading" };
