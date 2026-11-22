import {
  HOST_AUTHORITY_DISABLED_ERROR_CODE,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  CurrentNodeSettings,
  defaultNodeSettings,
} from "../../settings/index.js";

import {
  denyHostSession,
  denyHostTurn,
  hostAuthorityFromSettings,
  isHostAuthoritySession,
  requireHostAuthorityEnabled,
  requireHostAuthorityExecutor,
  requireOperatorForHostSession,
  requirePermissionForExecutor,
} from "./index.js";

const reader = (containment?: "none") => ({
  showSession: () => Effect.succeed({ session: { containment } }),
  showTurn: () => Effect.succeed({ turn: { sessionId: "session_1" } }),
});

const code = async <TValue>(
  effect: Effect.Effect<TValue, { readonly code: string }>,
) => {
  const exit = await Effect.runPromise(Effect.flip(effect));
  return exit.code;
};

const read = (hostAuthority?: "disabled" | "enabled") =>
  Effect.runPromise(
    hostAuthorityFromSettings.pipe(
      Effect.provideService(CurrentNodeSettings, {
        ...defaultNodeSettings,
        ...(hostAuthority === undefined ? {} : { hostAuthority }),
      }),
    ),
  );

describe("host-authority rules", () => {
  it("reads the mode from node.host_authority, disabled by default", async () => {
    expect([
      await read(),
      await read("enabled"),
      await read("disabled"),
    ]).toEqual(["disabled", "enabled", "disabled"]);
  });

  it("refuses the mode while the setting is not enabled", async () => {
    await Effect.runPromise(requireHostAuthorityEnabled("enabled"));
    expect(await code(requireHostAuthorityEnabled("disabled"))).toBe(
      HOST_AUTHORITY_DISABLED_ERROR_CODE,
    );
    expect(await code(requireHostAuthorityEnabled())).toBe(
      HOST_AUTHORITY_DISABLED_ERROR_CODE,
    );
  });

  it("reads the persisted containment, not the caller's claim", async () => {
    expect(
      await Effect.runPromise(isHostAuthoritySession(reader("none"), "s")),
    ).toBe(true);
    expect(await Effect.runPromise(isHostAuthoritySession(reader(), "s"))).toBe(
      false,
    );
  });

  it("limits a host Session to the operator and leaves sandboxed ones open", async () => {
    await Effect.runPromise(
      requireOperatorForHostSession(reader("none"), "s", "actor_local_user"),
    );
    await Effect.runPromise(
      requireOperatorForHostSession(reader(), "s", "actor_other"),
    );
    expect(
      await code(
        requireOperatorForHostSession(reader("none"), "s", "actor_other"),
      ),
    ).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
  });

  it("denies a coordinator on a host Session or its turn only", async () => {
    expect(await code(denyHostSession(reader("none"), "s"))).toBe(
      SESSION_ROLE_DENIED_ERROR_CODE,
    );
    expect(await code(denyHostTurn(reader("none"), "t"))).toBe(
      SESSION_ROLE_DENIED_ERROR_CODE,
    );
    await Effect.runPromise(denyHostSession(reader(), "s"));
    await Effect.runPromise(denyHostTurn(reader(), "t"));
  });

  it("admits a host launch for the listed executors only", async () => {
    await Effect.runPromise(requireHostAuthorityExecutor("claude-code"));
    await Effect.runPromise(requireHostAuthorityExecutor("codex-cli"));
    expect(await code(requireHostAuthorityExecutor("future-cli"))).toBe(
      "command_not_implemented",
    );
  });

  it("keeps a permission mode with the vendor that owns it", async () => {
    await Effect.runPromise(requirePermissionForExecutor("claude-code"));
    expect(
      await code(
        requirePermissionForExecutor("codex-cli", "bypassPermissions"),
      ),
    ).toBeDefined();
    expect(
      await code(requirePermissionForExecutor("codex-cli", "on-failure")),
    ).toBeDefined();
  });
});
