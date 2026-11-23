import { classifyClientError } from "@maiaos/sdk";

/** Why a one-shot read of the Node gave no answer a screen can show. */
export type Fault = "denied" | "offline" | "unavailable";

/** The screen's word for an SDK failure of a read: absent operation, refusal, or no answer. */
export const faultOf = (error: unknown): Fault => {
  const { kind } = classifyClientError(error, { mutation: false });
  return kind === "unavailable" || kind === "denied" ? kind : "offline";
};
