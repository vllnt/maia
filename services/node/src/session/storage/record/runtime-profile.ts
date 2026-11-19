import { EXECUTOR_IDS } from "@maiaos/protocol";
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
