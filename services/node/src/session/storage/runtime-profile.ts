export type SessionRuntimeProfile =
  | { readonly profile: "codex"; readonly runtime: "codex" }
  | { readonly profile: "pi-rpc"; readonly runtime: "pi" };

export const sessionRuntimeProfile = (
  session:
    | { readonly profile: "pi-rpc"; readonly runtime: "pi" }
    | { readonly profile?: "codex"; readonly runtime: "codex" },
): SessionRuntimeProfile =>
  session.runtime === "pi"
    ? { profile: "pi-rpc", runtime: "pi" }
    : { profile: "codex", runtime: "codex" };
