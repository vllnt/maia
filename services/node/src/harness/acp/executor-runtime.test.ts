import type { PermissionOption } from "@agentclientprotocol/sdk";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { it } from "@effect/vitest";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { Effect, FileSystem, Ref } from "effect";
import { describe, expect } from "vitest";

import { acpVouchPolicyRevision } from "../../integration-authorization/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import type { AcpEntry } from "../acp-entry/index.js";

import { permissionResponse } from "./conversation.js";
import {
  acpCapabilities,
  acpExecutorUnavailable,
  authorizedAcpExecutable,
  makeAcpExecutorRegistration,
  requireUsableAcpSession,
} from "./executor-runtime.js";

const entry: AcpEntry = {
  command: "stub-agent",
  id: EXECUTOR_IDS.antigravity,
  label: "Stub",
  ownerKind: "antigravity-session",
  readMode: { enforcedPlatforms: [process.platform], modeId: "read-only" },
  resume: true,
  serverArguments: ["acp", "--stdio"],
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
  it("selects allow_once alone and refuses allow_always even when forSession is true (F4)", () => {
    expect(
      permissionResponse(ALL, { decision: "approve", forSession: false }),
    ).toEqual({ outcome: { optionId: "once", outcome: "selected" } });
    expect(
      permissionResponse(ALL, { decision: "approve", forSession: true }),
    ).toEqual({ outcome: { optionId: "once", outcome: "selected" } });
    expect(
      permissionResponse([option("always", "allow_always")], {
        decision: "approve",
        forSession: true,
      }),
    ).toEqual({ outcome: { outcome: "cancelled" } });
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
        ).toContain(`maia integration plan ${EXECUTOR_IDS.antigravity}`);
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
          `The ${EXECUTOR_IDS.antigravity} executor cannot keep a reading Session read-only, so it runs no Session.`,
        );
      }),
  );

  it.effect(
    "refuse vendor mode alone when OS-level read-only workspace enforcement is unlisted on the platform (F1)",
    () =>
      Effect.gen(function* () {
        const reads = yield* Ref.make(0);
        const resolveExecutable = () =>
          Ref.update(reads, (count) => count + 1).pipe(Effect.as("/opt/stub"));
        const unenforced = yield* Effect.flip(
          requireUsableAcpSession(
            { ...entry, readMode: "unenforced" },
            { resolveExecutable, signedOut: Effect.succeed(false) },
          )("read"),
        );
        expect(unenforced.code).toBe("command_not_implemented");
        const modeOnly = yield* Effect.flip(
          requireUsableAcpSession(
            { ...entry, readMode: { enforcedPlatforms: [], modeId: "plan" } },
            {
              platform: "linux",
              resolveExecutable,
              signedOut: Effect.succeed(false),
            },
          )("read"),
        );
        expect(modeOnly).toMatchObject({
          code: "command_not_implemented",
          message: `The ${EXECUTOR_IDS.antigravity} executor cannot enforce an OS-level read-only workspace on linux, so it runs no Session.`,
        });
        expect(yield* Ref.get(reads)).toBe(0);
      }),
  );

  it.effect(
    "launch only an active approval matching exact owner and pinned argv policy (B3)",
    () =>
      Effect.gen(function* () {
        const validVouch = acpVouchPolicyRevision(entry);
        const shown =
          (overrides: {
            readonly ownerKinds?: readonly string[];
            readonly state?: string;
            readonly vouchPolicyRevision?: string;
          }) =>
          () =>
            Effect.succeed({
              authorization: {
                executablePath: "/opt/stub",
                ownerKinds: overrides.ownerKinds ?? [entry.ownerKind],
                state: overrides.state ?? "active",
                vouchPolicyRevision:
                  overrides.vouchPolicyRevision ?? validVouch,
              },
            });
        expect(yield* authorizedAcpExecutable(entry, shown({}))()).toBe(
          "/opt/stub",
        );
        const staleArgv = yield* Effect.flip(
          authorizedAcpExecutable(
            entry,
            shown({
              vouchPolicyRevision: acpVouchPolicyRevision({
                id: entry.id,
                serverArguments: ["acp"],
              }),
            }),
          )(),
        );
        expect(staleArgv.code).toBe("command_not_implemented");
        expect(staleArgv.message).toContain(
          `maia integration plan ${entry.id}`,
        );
        const wrongOwner = yield* Effect.flip(
          authorizedAcpExecutable(
            entry,
            shown({ ownerKinds: ["grok-cli-session"] }),
          )(),
        );
        expect(wrongOwner.code).toBe("command_not_implemented");
        const missing = yield* Effect.flip(
          authorizedAcpExecutable(entry, () => Effect.undefined)(),
        );
        expect(missing.message).toContain(`maia integration plan ${entry.id}`);
        const fenced = yield* Effect.flip(
          authorizedAcpExecutable(entry, shown({ state: "cleanup_unknown" }))(),
        );
        expect(fenced.message).toContain("fenced");
      }),
  );

  it.effect(
    "clears cached signed-out availability on explicit refresh without TTL (S5)",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const registration = yield* makeAcpExecutorRegistration(entry, {
          environment: {},
          fileSystem,
          manager: makeTestProcessResourceManager().manager,
          resolveExecutable: approvedStub,
        });
        expect(registration.refreshAvailability).toBeDefined();
        expect(
          yield* registration.unavailable?.() ?? Effect.undefined,
        ).toBeUndefined();
        yield* registration.refreshAvailability?.() ?? Effect.void;
        expect(
          yield* registration.unavailable?.() ?? Effect.undefined,
        ).toBeUndefined();
      }).pipe(Effect.scoped, Effect.provide(NodeFileSystem.layer)),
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
