import { Effect } from "effect";

import type { CodexLaunchAuthorization } from "../contract/index.js";

/** A Codex launch authorization whose hooks do nothing unless overridden. */
export const codexAuthorizationHooks = (
  overrides: Partial<CodexLaunchAuthorization> = {},
): CodexLaunchAuthorization => ({
  authorizationRevision: "authorization_revision_v1",
  fenceId: "fence_01",
  onLaunchFailed: () => Effect.void,
  onPreparedToStart: () => Effect.void,
  onTreeSettled: () => Effect.void,
  permitId: "permit_01",
  policy: {
    adapterVersion: "codex-0.1.0",
    sandboxPolicyRevision: "sandbox-v1",
    vouchPolicyRevision: "vouch-v1",
  },
  vouchTarget: {
    adapter: "codex",
    adapterVersion: "codex-0.1.0",
    executablePath: "/opt/codex/bin/codex",
    ownerKinds: ["codex-probe", "codex-session"],
    sandboxPolicyRevision: "sandbox-v1",
    sha256: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    vouchPolicyRevision: "vouch-v1",
  },
  ...overrides,
});
