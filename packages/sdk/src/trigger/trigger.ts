import type {
  TriggerCancelParameters,
  TriggerCancelResult,
  TriggerCreateParameters,
  TriggerCreateResult,
  TriggerListParameters,
  TriggerListResult,
  TriggerShowParameters,
  TriggerShowResult,
} from "@maiaos/protocol";

import type { LocalNodeRequestOptions } from "../request/index.js";

/** A Session's triggers: the events it waits on, and the fires each one recorded. */
export type TriggerClient = {
  /** Cancels exact triggers of one Session; a trigger no longer armed keeps its state. */
  readonly cancelTriggers: (
    parameters: TriggerCancelParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<TriggerCancelResult>;
  /** Arms one trigger for a Session. */
  readonly createTrigger: (
    parameters: TriggerCreateParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<TriggerCreateResult>;
  /** The triggers of one Session, one Project or the Node, newest first. */
  readonly listTriggers: (
    parameters: TriggerListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<TriggerListResult>;
  /** One trigger with its newest fires. */
  readonly showTrigger: (
    parameters: TriggerShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<TriggerShowResult>;
};
