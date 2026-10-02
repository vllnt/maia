import type {
  InteractionCancelParameters,
  InteractionCancelResult,
  InteractionCreateParameters,
  InteractionCreateResult,
  InteractionListParameters,
  InteractionListResult,
  InteractionRespondParameters,
  InteractionRespondResult,
  InteractionShowParameters,
  InteractionShowResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeInteractionOperations } from "./effect.js";

export type InteractionClient = {
  readonly cancelInteraction: (
    parameters: InteractionCancelParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<InteractionCancelResult>;
  readonly createInteraction: (
    parameters: InteractionCreateParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<InteractionCreateResult>;
  readonly listInteractions: (
    parameters: InteractionListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<InteractionListResult>;
  readonly respondToInteraction: (
    parameters: InteractionRespondParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<InteractionRespondResult>;
  readonly showInteraction: (
    parameters: InteractionShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<InteractionShowResult>;
};

export const makeInteractionClient = (
  request: LocalNodeRequester,
): InteractionClient =>
  toPromiseClient<InteractionClient>(
    makeInteractionOperations(fromPromiseRequester(request)),
  );

export {
  type Interaction,
  INTERACTION_EXPIRED_ERROR_CODE,
  type InteractionAnswer,
  interactionAnswerSchema,
  type InteractionCancelParameters,
  interactionCancelParametersSchema,
  type InteractionCancelResult,
  interactionCancelResultSchema,
  type InteractionCreateParameters,
  interactionCreateParametersSchema,
  type InteractionCreateResult,
  interactionCreateResultSchema,
  type InteractionDetail,
  interactionDetailSchema,
  type InteractionListParameters,
  interactionListParametersSchema,
  type InteractionListResult,
  interactionListResultSchema,
  type InteractionRespondParameters,
  interactionRespondParametersSchema,
  type InteractionRespondResult,
  interactionRespondResultSchema,
  interactionSchema,
  type InteractionShowParameters,
  interactionShowParametersSchema,
  type InteractionShowResult,
  interactionShowResultSchema,
  MAX_INTERACTION_RESULT_BYTES,
} from "@maiaos/protocol";
