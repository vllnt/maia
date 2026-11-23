import type { Interaction, InteractionDetail } from "@maiaos/sdk";
import { Effect, Option } from "effect";

import { pageOf, type RecordsKind } from "./kind.js";
import { makeRecordsView } from "./records.js";
import type { RecordsState } from "./state.js";

const INTERACTION_AGGREGATE_TYPE = "interaction";

/** The Session whose Interactions a view holds. */
export type InteractionsScope = {
  readonly projectId: string;
  readonly sessionId: string;
};

/** The state of an Interactions view. */
export type InteractionsState = RecordsState<Interaction>;

/**
 * A list row never carries the answer, but `interaction.show` does for the
 * asking principal. A held record drops it: a renderer reads an answer when a
 * person opens it and never keeps it in the collection.
 */
const withoutAnswer = (detail: InteractionDetail): Interaction => {
  const { answer, respondingActorId, responseDigest, ...projection } = detail;
  return projection;
};

const interactionsKind = ({
  projectId,
  sessionId,
}: InteractionsScope): RecordsKind<Interaction> => ({
  aggregateType: INTERACTION_AGGREGATE_TYPE,
  id: (interaction) => interaction.interactionId,
  inScope: (interaction) =>
    interaction.projectId === projectId && interaction.sessionId === sessionId,
  list: (api, page) =>
    api
      .listInteractions({ ...page, projectId, sessionId })
      .pipe(Effect.map((result) => pageOf(result.items, result.nextCursor))),
  revision: (interaction) => interaction.revision,
  show: (api, id) =>
    api
      .showInteraction(id)
      .pipe(
        Effect.map(Option.map((result) => withoutAnswer(result.interaction))),
      ),
});

/**
 * The Interactions of one Session, live: `interaction.list` fills the
 * snapshot and `interaction.show` reads each Interaction a committed change
 * names. An Interaction expires by the clock with no change, so one that reads
 * `pending` here may read `expired` at the next `reread`.
 */
export const makeInteractionsView = (
  scope: InteractionsScope,
  emit: (state: InteractionsState) => void,
) => makeRecordsView(interactionsKind(scope), emit);
