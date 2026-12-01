import type { PermissionOption } from "@agentclientprotocol/sdk";
import { it } from "@effect/vitest";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect, Ref } from "effect";
import { describe, expect } from "vitest";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { AcpEntry } from "../registry/index.js";

import { permissionResponse } from "./conversation.js";
import {
  acpCapabilities,
  acpExecutorUnavailable,
  authorizedAcpExecutable,
  requireUsableAcpSession,
} from "./executor-runtime.js";

const entry: AcpEntry = {
  command: "stub-agent",
  id: EXECUTOR_IDS.pi,
  label: "Stub",
  ownerKind: "execution-command",
  readMode: { modeId: "read-only" },
  resume: true,
  serverArguments: ["acp"],
  signInStep: "run 'stub-agent login'",
};

const option = (
  optionId: string,
  kind: PermissionOption["kind"],
): PermissionOption => ({ kind, name: optionId, optionId });

const ALL = [
  option("once", "allow_once"),
  option("always", "allow_always"),
  option("no", "reject_once"),
  option("never", "reject_always"),
];

describe("a person's decision on an ACP permission request", () => {
  it("selects a one-time allow for a yes, and the standing allow only for a yes for the Session", () => {
    expect(
      permissionResponse(ALL, { decision: "approve", forSession: false }),
    ).toEqual({ outcome: { optionId: "once", outcome: "selected" } });
    expect(
      permissionResponse(ALL, { decision: "approve", forSession: true }),
    ).toEqual({ outcome: { optionId: "always", outcome: "selected" } });
  });

  it("selects a reject for a no, and cancels when the agent offers no option that matches", () => {
    expect(permissionResponse(ALL, { decision: "deny", reason: "no" })).toEqual(
      { outcome: { optionId: "no", outcome: "selected" } },
    );
    expect(
      permissionResponse([option("always", "allow_always")], {
        decision: "approve",
        forSession: false,
      }),
    ).toEqual({ outcome: { outcome: "cancelled" } });
    expect(
      permissionResponse([option("once", "allow_once")], {
        decision: "deny",
        reason: "no",
      }),
    ).toEqual({ outcome: { outcome: "cancelled" } });
  });
});

const usable = (signedOut: boolean, reads: Ref.Ref<number>) =>
  requireUsableAcpSession(entry, {
    resolveExecutable: () =>
      Ref.update(reads, (count) => count + 1).pipe(Effect.as("/opt/stub")),
    signedOut: Effect.succeed(signedOut),
  });

const approvedStub = () => Effect.succeed("/opt/stub");

describe("an ACP executor's Sessions", () => {
  it.effect(
    "are refused for writing and host access, and while the CLI answers signed out, before the approval is read",
    () =>
      Effect.gen(function* () {
        const reads = yield* Ref.make(0);
        const refused = yield* Effect.forEach(["write", "host"], (access) =>
          Effect.flip(usable(false, reads)(access)),
        );
        expect(refused[0]?.message).toContain("runs reading Sessions only");
        const signedOut = yield* Effect.flip(usable(true, reads)("read"));
        expect(signedOut).toMatchObject({
          code: "authentication_failed",
          message:
            "The Stub CLI answered that it is not signed in on this node: run 'stub-agent login'.",
        });
        expect(yield* Ref.get(reads)).toBe(0);
        yield* usable(false, reads)("read");
        expect(yield* Ref.get(reads)).toBe(1);
      }),
  );

  it.effect(
    "report the reason a new Session would fail as the executor's unavailable reason",
    () =>
      Effect.gen(function* () {
        const reason = (
          signedOut: boolean,
          resolveExecutable: () => Effect.Effect<string, NodeRuntimeError>,
        ) =>
          acpExecutorUnavailable(entry, {
            resolveExecutable,
            signedOut: Effect.succeed(signedOut),
          })();
        expect(yield* reason(true, approvedStub)).toBe(
          "The Stub CLI answered that it is not signed in on this node: run 'stub-agent login'.",
        );
        expect(
          yield* reason(
            false,
            authorizedAcpExecutable(entry, () => Effect.undefined),
          ),
        ).toContain(`maia integration plan ${EXECUTOR_IDS.pi}`);
        expect(yield* reason(false, approvedStub)).toBeUndefined();
        expect(
          yield* acpExecutorUnavailable(
            { ...entry, readMode: "unenforced" },
            {
              resolveExecutable: approvedStub,
              signedOut: Effect.succeed(false),
            },
          )(),
        ).toBe(
          `The ${EXECUTOR_IDS.pi} executor cannot keep a reading Session read-only, so it runs no Session.`,
        );
      }),
  );

  it.effect(
    "are refused on an entry that declares no read mode, before the approval is read",
    () =>
      Effect.gen(function* () {
        const reads = yield* Ref.make(0);
        const refused = yield* Effect.flip(
          requireUsableAcpSession(
            { ...entry, readMode: "unenforced" },
            {
              resolveExecutable: () =>
                Ref.update(reads, (count) => count + 1).pipe(
                  Effect.as("/opt/stub"),
                ),
              signedOut: Effect.succeed(false),
            },
          )("read"),
        );
        expect(refused).toMatchObject({
          code: "command_not_implemented",
          message: `The ${EXECUTOR_IDS.pi} executor cannot keep a reading Session read-only, so it runs no Session.`,
        });
        expect(yield* Ref.get(reads)).toBe(0);
      }),
  );

  it.effect("launch only the executable an active approval vouches", () =>
    Effect.gen(function* () {
      const shown = (state: string) => () =>
        Effect.succeed({
          authorization: { executablePath: "/opt/stub", state },
        });
      expect(yield* authorizedAcpExecutable(entry, shown("active"))()).toBe(
        "/opt/stub",
      );
      const missing = yield* Effect.flip(
        authorizedAcpExecutable(entry, () => Effect.undefined)(),
      );
      expect(missing.message).toContain(
        `maia integration plan ${EXECUTOR_IDS.pi}`,
      );
      const fenced = yield* Effect.flip(
        authorizedAcpExecutable(entry, shown("cleanup_unknown"))(),
      );
      expect(fenced.message).toContain("fenced");
    }),
  );

  it("declare steer and resume from the entry alone", () => {
    expect(acpCapabilities(entry)).toMatchObject({
      approvals: true,
      interrupt: true,
      resume: true,
      steer: false,
    });
    expect(
      acpCapabilities({
        ...entry,
        resume: false,
        steer: { method: "_stub/steer" },
      }),
    ).toMatchObject({ resume: false, steer: true });
  });
});
