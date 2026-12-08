import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";

export type TriggerRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `trigger.${string}` }
>;

export type TriggerResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `trigger.${string}` }
>;
