import { classifyClientError, MaiaClientError } from "@maiaos/sdk";

/**
 * Why a read of the updater gave no state. `unreachable` is a Node that did
 * not answer: a refused connection, a timeout, or the front's own gateway
 * page while the Node restarts. `denied` and `refused` are answers the Node
 * gave, in its own words.
 */
export type UpdateFailure =
  | { readonly kind: "denied"; readonly text: string }
  | { readonly kind: "refused"; readonly text: string }
  | { readonly kind: "unreachable" };

/**
 * Sorts a failed request by whether the Node answered. A typed answer from
 * the Node (an error envelope with its code and text) counts as an answer.
 * Every other failure, from a transport error to a reply that no Node sent
 * or an error the SDK built itself, means nothing reached the Node or
 * nothing came back from it.
 */
export const classifyFailure = (error: unknown): UpdateFailure => {
  if (
    !(error instanceof MaiaClientError) ||
    error.remoteError === undefined ||
    error.synthetic
  )
    return { kind: "unreachable" };
  const text = error.remoteError.message;
  return classifyClientError(error, { mutation: false }).kind === "denied"
    ? { kind: "denied", text }
    : { kind: "refused", text };
};

/** Whether a failure is a Node that did not answer, which a restart explains. */
export const isUnreachable = (failure: UpdateFailure): boolean =>
  failure.kind === "unreachable";
