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
  requirePrompterForHostSession,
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

  it("lets the parent wake prompt a host Session a person opted in, and no one else", async () => {
    const optedIn = {
      ...reader("none"),
      showSession: () =>
        Effect.succeed({
          session: { containment: "none", wakeOnChildSettle: true } as const,
        }),
    };
    const parentWake = "actor_node-automation_parent-wake_session_child";
    await Effect.runPromise(
      requirePrompterForHostSession(optedIn, "s", parentWake),
    );
    await Effect.runPromise(
      requirePrompterForHostSession(optedIn, "s", "actor_local_user"),
    );
    await Effect.runPromise(
      requirePrompterForHostSession(reader(), "s", "actor_other"),
    );
    expect(
      await Promise.all([
        code(requirePrompterForHostSession(reader("none"), "s", parentWake)),
        code(
          requirePrompterForHostSession(
            optedIn,
            "s",
            "actor_node-automation_pr-watcher_link_01",
          ),
        ),
        code(requirePrompterForHostSession(optedIn, "s", "actor_other")),
        code(requireOperatorForHostSession(optedIn, "s", parentWake)),
      ]),
    ).toEqual(Array.from({ length: 4 }, () => SESSION_ROLE_DENIED_ERROR_CODE));
  });

  it("lets a host Session's own wake prompt it, and no other Session's", async () => {
    const own = "actor_node-automation_self-wake_s";
    await Effect.runPromise(
      requirePrompterForHostSession(reader("none"), "s", own),
    );
    expect(
      await Promise.all([
        code(
          requirePrompterForHostSession(
            reader("none"),
            "s",
            "actor_node-automation_self-wake_other",
          ),
        ),
        code(requireOperatorForHostSession(reader("none"), "s", own)),
      ]),
    ).toEqual([SESSION_ROLE_DENIED_ERROR_CODE, SESSION_ROLE_DENIED_ERROR_CODE]);
  });

  it("refuses a message's notice to a host Session: another Session's message never prompts it", async () => {
    expect(
      await code(
        requirePrompterForHostSession(
          reader("none"),
          "s",
          "actor_node-automation_message-wake_s",
        ),
      ),
    ).toBe(SESSION_ROLE_DENIED_ERROR_CODE);
  });

  it("lets the Node hand a host Session the answer it holds for that Session's cut-off question, and refuses every other Node prompt", async () => {
    const answered = {
      approvalId: "approval_1",
      kind: "question",
      sessionId: "s",
      status: "answered",
    };
    const holding = (...held: readonly (typeof answered)[]) => ({
      ...reader("none"),
      approvals: { heldAnswers: Effect.succeed(held) },
    });
    const keptAnswer = "actor_node-automation_kept-answer_approval_1";
    await Effect.runPromise(
      requirePrompterForHostSession(holding(answered), "s", keptAnswer),
    );
    expect(
      await Promise.all([
        ...[
          holding({ ...answered, sessionId: "other" }),
          holding({ ...answered, status: "pending" }),
          holding({ ...answered, kind: "command" }),
          holding({ ...answered, approvalId: "approval_2" }),
          holding(),
          reader("none"),
        ].map((database) =>
          code(requirePrompterForHostSession(database, "s", keptAnswer)),
        ),
        ...[
          "actor_node-automation_harness-updater_s",
          "actor_node-automation_kept-answer_approval_1x",
          "actor_node-automation_parent-wake_approval_1",
          "actor_node-automation_pr-watcher_approval_1",
          "actor_node-automation_routine-scheduler_approval_1",
          "actor_node-automation_self-wake_approval_1",
          "node",
        ].map((actorId) =>
          code(requirePrompterForHostSession(holding(answered), "s", actorId)),
        ),
        code(requireOperatorForHostSession(holding(answered), "s", keptAnswer)),
      ]),
    ).toEqual(Array.from({ length: 14 }, () => SESSION_ROLE_DENIED_ERROR_CODE));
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
