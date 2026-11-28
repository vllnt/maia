import { Option, Schema } from "effect";

import { writeKey } from "../../../browser-store";

import type { PickerChoice, PickerOffer } from "./rules";
import { worktreeProblem } from "./worktree";

/** Where this browser keeps the last choice for a Project's new Sessions. */
export const rememberKey = (projectId: string) =>
  `maia.picker.last.${projectId}`;

/**
 * The fields a choice keeps for the next new Session. The branch stays out:
 * the Node refuses a branch that exists, so each worktree names its own.
 */
const FIELDS = [
  "baseRef",
  "checkout",
  "effort",
  "executor",
  "machine",
  "model",
  "permission",
] as const;

/** The stored text of a choice: its protocol values, nothing else. */
export const encodeChoice = (choice: PickerChoice): string =>
  JSON.stringify(
    Object.fromEntries(
      FIELDS.flatMap((field) =>
        choice[field] === undefined ? [] : [[field, choice[field]]],
      ),
    ),
  );

const text = Schema.optional(Schema.String);

/** What a stored choice may hold: strings the offer then checks. */
const storedChoiceSchema = Schema.Struct({
  baseRef: text,
  checkout: text,
  effort: text,
  executor: text,
  machine: text,
  model: text,
  permission: text,
});

type Stored = typeof storedChoiceSchema.Type;

const storedChoice = Schema.decodeUnknownOption(
  Schema.fromJsonString(storedChoiceSchema),
);

const keep = (value: string | undefined, allowed: readonly string[]) =>
  value !== undefined && allowed.includes(value) ? value : undefined;

/** The remembered machine while the offer still lists it; Auto always fits. */
const placedOn = (machine: string | undefined, offer: PickerOffer) =>
  machine === "auto" ||
  offer.machines?.some(({ id }) => id === machine) === true
    ? machine
    : undefined;

/** The remembered worktree while the offer has worktrees and the base still fits the protocol. */
const worktreeFrom = (
  { baseRef, checkout }: Stored,
  offer: PickerOffer,
): Pick<PickerChoice, "baseRef" | "checkout"> => {
  if (offer.worktrees !== true || checkout !== "worktree") return {};
  const base =
    baseRef === undefined || worktreeProblem({ baseRef }) !== undefined
      ? undefined
      : baseRef;
  return {
    ...(base === undefined ? {} : { baseRef: base }),
    checkout: "worktree" as const,
  };
};

/**
 * A remembered choice that still fits what the Node offers now: the Node
 * offers its executor and can start it, and the choice drops every value the
 * executor no longer offers. Anything unreadable gives none.
 */
export const decodeChoice = (
  stored: string | undefined,
  offer: PickerOffer,
): PickerChoice | undefined => {
  const raw = Option.getOrUndefined(storedChoice(stored));
  const executor = offer.executors.find(({ id }) => id === raw?.executor);
  if (
    raw === undefined ||
    executor === undefined ||
    executor.unavailable !== undefined
  )
    return undefined;
  const effort = keep(raw.effort, executor.efforts);
  const machine = placedOn(raw.machine, offer);
  const model = keep(raw.model, executor.models);
  const worktree = worktreeFrom(raw, offer);
  const permission =
    worktree.checkout === undefined
      ? keep(raw.permission, executor.permissions ?? [])
      : undefined;
  return {
    ...worktree,
    ...(effort === undefined ? {} : { effort }),
    executor: executor.id,
    ...(machine === undefined ? {} : { machine }),
    ...(model === undefined ? {} : { model }),
    ...(permission === undefined ? {} : { permission }),
  };
};

/** Keeps the choice for the Project's next new Session; a store that refuses keeps nothing. */
export const rememberChoice = (projectId: string, choice: PickerChoice) =>
  writeKey(rememberKey(projectId), encodeChoice(choice));
