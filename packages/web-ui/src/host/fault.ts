import { classifyClientError } from "@maiaos/sdk";

/**
 * Why a one-shot read of the Node gave no answer a screen can show: it may not
 * read this (`denied`), the target is not there (`not_found`), the Node gave
 * no answer (`offline`), or the Node lacks the read (`unavailable`).
 */
export type Fault = "denied" | "not_found" | "offline" | "unavailable";

/** The screen's word for an SDK failure of a read: refusal, missing target, absent operation, or no answer. */
export const faultOf = (error: unknown): Fault => {
  const { kind } = classifyClientError(error, { mutation: false });
  return kind === "denied" || kind === "not_found" || kind === "unavailable"
    ? kind
    : "offline";
};
