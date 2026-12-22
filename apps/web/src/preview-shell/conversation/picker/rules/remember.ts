import { Effect, Option, Schema } from "effect";

import { writeKey } from "../../../../browser-store";
import { worktreeProblem } from "../worktree";

import type { PickerChoice, PickerOffer } from "./rules";

/** Where this browser keeps the last choice for a Project's new Sessions. */
export const rememberKey = (projectId: string) =>
  `maia.picker.last.${projectId}`;

/**
 * The fields a choice keeps for the next new Session. The branch stays out:
 * the Node refuses a branch that exists, so each worktree names its own. The
 * permission mode stays out too: leaving the Maia sandbox is a consent for
 * one Session, given on the page each time.
 */
const FIELDS = [
  "baseRef",
  "checkout",
  "effort",
  "executor",
  "machine",
  "model",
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

/** What a stored choice may hold: strings the offer then checks. Any other field, such as an older permission mode, drops. */
const storedChoiceSchema = Schema.Struct({
  baseRef: text,
  checkout: text,
  effort: text,
  executor: text,
  machine: text,
  model: text,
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
  return {
    ...worktreeFrom(raw, offer),
    ...(effort === undefined ? {} : { effort }),
    executor: executor.id,
    ...(machine === undefined ? {} : { machine }),
    ...(model === undefined ? {} : { model }),
  };
};

/** Keeps the choice for the Project's next new Session; a store that refuses keeps nothing. */
export const rememberChoice = (projectId: string, choice: PickerChoice) =>
  writeKey(rememberKey(projectId), encodeChoice(choice));

export const FAVORITES_KEY = "maia.picker.favorites.v1";
const MAX_FAVORITES = 48;
const identityPart = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
);
const favoriteSchema = Schema.Struct({
  connectionId: Schema.optionalKey(identityPart),
  executor: identityPart,
  model: identityPart,
});
export type Favorite = typeof favoriteSchema.Type;
const favoritesSchema = Schema.fromJsonString(
  Schema.Struct({
    models: Schema.Array(favoriteSchema).check(
      Schema.isMaxLength(MAX_FAVORITES),
    ),
    version: Schema.Literal(1),
  }),
);
const decodeFavorites = Schema.decodeUnknownOption(favoritesSchema);
const encodeFavorites = Schema.encodeOption(favoritesSchema);

export const favoriteId = ({ connectionId, executor, model }: Favorite) =>
  JSON.stringify([executor, connectionId, model]);

export const favoritesOf = (stored: string | undefined) => {
  const models = Option.getOrUndefined(decodeFavorites(stored))?.models ?? [];
  return new Map(models.map((model) => [favoriteId(model), model]));
};

export const rememberFavorites = (models: ReadonlyMap<string, Favorite>) => {
  const encoded = Option.getOrUndefined(
    encodeFavorites({
      models: [...models.values()].slice(-MAX_FAVORITES),
      version: 1,
    }),
  );
  return writeKey(FAVORITES_KEY, encoded ?? '{"models":[],"version":1}').pipe(
    Effect.as(encoded),
  );
};
