/**
 * The Routine changes a view may ask the Node for. Pause and resume are
 * direct compare-and-set operations with a receipt; disabling ends the
 * schedule for good and Run now starts a Session, so the Node previews
 * either one and the person confirms. Creating one goes the same way: the
 * Node previews what it would create, the person confirms, the receipt
 * follows.
 */

import { changeSlot } from "../../node-flow";

import type { RoutineDraft } from "./draft";

export type RoutineRequest = {
  readonly kind: "disable" | "pause" | "resume" | "run";
  readonly routineId: string;
};

export const routineChange = changeSlot<RoutineRequest>(
  "This page is not connected to a Node, so it cannot change a Routine.",
);

/** The Routine the Node created, to open it. */
export type CreatedRoutine = {
  readonly projectId: string;
  readonly receiptId: string;
  readonly routineId: string;
};

/** A New Routine form's request: the draft, the names its review shows, and what opens the new Routine. */
export type RoutineCreateRequest = {
  readonly draft: RoutineDraft;
  /** The Project's name and who runs each fire, as the form shows them. */
  readonly labels: { readonly project: string; readonly runner: string };
  readonly open: (created: CreatedRoutine) => void;
};

export const routineCreate = changeSlot<RoutineCreateRequest>(
  "This page is not connected to a Node, so it cannot create a Routine.",
);
