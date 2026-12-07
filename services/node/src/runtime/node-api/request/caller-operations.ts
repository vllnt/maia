import { Context } from "effect";

/**
 * Which operations the caller's credential admits, for a read that runs
 * another read on the caller's behalf, such as a Page's `live` blocks. It
 * checks each one here, so it never reads what the caller could not call
 * directly.
 *
 * - `operator`: the operator's own credential; the Node API sets it when it
 *   authenticates the operator.
 * - `role`: a narrower credential, such as a paired client's role; its
 *   executor sets the operations that role admits.
 * - `unset`: no executor said who the caller is. It admits nothing, so a new
 *   path that forgets to set the gate fails closed.
 */
export type CallerGate =
  | { readonly kind: "operator" }
  | {
      readonly kind: "role";
      readonly operations: ReadonlySet<string>;
      readonly role: "operator" | "reader";
    }
  | { readonly kind: "unset" };

export const OPERATOR_CALLER: CallerGate = { kind: "operator" };

export class CallerOperations extends Context.Reference<CallerGate>(
  "@maiaos/node/request/CallerOperations",
  { defaultValue: (): CallerGate => ({ kind: "unset" }) },
) {}

/** Whether the gate admits `method`; an unset gate admits nothing. */
export const callerAdmits = (gate: CallerGate, method: string): boolean => {
  if (gate.kind === "operator") return true;
  return gate.kind === "role" && gate.operations.has(method);
};
