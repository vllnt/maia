import { EXECUTOR_IDS, type SessionEvent } from "@maiaos/protocol";

/**
 * One Session event a writer stores: a protocol event type and the payload
 * the protocol admits for it, so a payload the event reader would refuse
 * fails the type check. The stored row adds the runtime profile, which the
 * reader strips.
 */
export type SessionEventWrite = {
  readonly [K in SessionEvent["eventType"]]: {
    readonly eventPayload: Extract<
      SessionEvent,
      { readonly eventType: K }
    >["payload"];
    readonly eventType: K;
  };
}[SessionEvent["eventType"]];

export type SessionRuntimeProfile =
  | { readonly profile: "codex"; readonly runtime: "codex" }
  | { readonly profile: "pi-rpc"; readonly runtime: typeof EXECUTOR_IDS.pi };

export const sessionRuntimeProfile = (
  session:
    | { readonly profile: "pi-rpc"; readonly runtime: typeof EXECUTOR_IDS.pi }
    | { readonly profile?: "codex"; readonly runtime: "codex" },
): SessionRuntimeProfile =>
  session.runtime === EXECUTOR_IDS.pi
    ? { profile: "pi-rpc", runtime: EXECUTOR_IDS.pi }
    : { profile: "codex", runtime: "codex" };
