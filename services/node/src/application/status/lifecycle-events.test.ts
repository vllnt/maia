import { Effect, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import {
  makeInvocationAttachmentContextResolver,
  showAuthenticatedClientContext,
} from "../../invocation-context/index.js";
import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import {
  journalHeadrooms,
  untilStopped,
  webhookAuthorizer,
} from "./lifecycle-events.js";

const client = (
  overrides: Partial<{
    actorId: string;
    attachmentUsed: boolean;
    kind: string;
  }>,
) =>
  Effect.succeed({
    actorId: overrides.actorId ?? "actor_a",
    attachmentUsed: overrides.attachmentUsed ?? false,
    principal: { kind: overrides.kind ?? "client" },
  });

const allowed = (show: Parameters<typeof webhookAuthorizer>[0]) =>
  Effect.runPromise(webhookAuthorizer(show)("actor_a"));

describe("webhookAuthorizer", () => {
  it("allows the hook's creator as an unattached client", async () => {
    expect(await allowed(() => client({}))).toBe(true);
  });

  it("denies another actor, an attached caller and a non-client principal", async () => {
    expect(await allowed(() => client({ actorId: "actor_b" }))).toBe(false);
    expect(await allowed(() => client({ attachmentUsed: true }))).toBe(false);
    expect(await allowed(() => client({ kind: "session" }))).toBe(false);
  });

  it("denies when the context cannot be read", async () => {
    expect(await allowed(() => Effect.fail(new Error("gone")))).toBe(false);
  });
});

const decide = (
  creator: string,
  show: Parameters<typeof webhookAuthorizer>[0],
) => Effect.runPromise(webhookAuthorizer(show)(creator));

describe("webhookAuthorizer against the profile's real client context", () => {
  const profile = "default";
  const sessionCredential = new Uint8Array(32).fill(7);
  const attachment = {
    allowedActions: ["context.show"],
    attachmentId: "attachment_hook_test",
    expiresAt: "2026-11-04T00:00:00.000Z",
    issuedAt: "2026-11-03T00:00:00.000Z",
    processOwnerId: "process_owner_hook_test",
    revision: "1",
    schemaVersion: "maia.invocation-context/v1",
    sessionId: "session_hook_test",
    state: "active",
    workspaceId: "workspace_hook_test",
  } as const;
  const attachedShow = () =>
    makeInvocationAttachmentContextResolver({
      issue: () => Effect.succeed(attachment),
      resolve: () => Effect.succeed(attachment),
      revoke: () => Effect.succeed({ ...attachment, state: "revoked" }),
      verifyOwner: () => Effect.void,
    })(sessionCredential);
  const current = () => showAuthenticatedClientContext(profile);

  it("allows a hook its current operator client created", async () => {
    const { actorId } = await Effect.runPromise(current());
    expect(await decide(actorId, current)).toBe(true);
  });

  it("denies a hook whose creator is no longer the operator client", async () => {
    expect(await decide("actor_replaced_operator", current)).toBe(false);
  });

  it("denies a send while the profile resolves to an attached Session", async () => {
    const { actorId } = await Effect.runPromise(attachedShow());
    expect(await decide(actorId, attachedShow)).toBe(false);
  });
});

const recorder = () => {
  const reasons: string[] = [];
  const database = {
    recordNodeStopping: (reason: string) =>
      Effect.sync(() => {
        reasons.push(reason);
      }),
  };
  return { database, reasons };
};

describe("untilStopped", () => {
  it("journals node.stopping after a normal stop", async () => {
    const { database, reasons } = recorder();
    await Effect.runPromise(Effect.void.pipe(untilStopped(database)));
    expect(reasons).toEqual(["stop"]);
  });

  it("journals node.stopping when a signal interrupts the wait", async () => {
    const { database, reasons } = recorder();
    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          Effect.never.pipe(untilStopped(database)),
        );
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(fiber);
      }),
    );
    expect(reasons).toEqual(["stop"]);
  });

  it("journals node.stopping when the wait fails", async () => {
    const { database, reasons } = recorder();
    await Effect.runPromise(
      Effect.ignore(Effect.fail("terminal").pipe(untilStopped(database))),
    );
    expect(reasons).toEqual(["stop"]);
  });
});

const journaling = () => {
  const scopes: string[] = [];
  const database = {
    recordAdmissionRefused: (input: { readonly scope: string }) =>
      Effect.sync(() => {
        scopes.push(input.scope);
      }),
  };
  return { database, scopes };
};

describe("journalHeadrooms", () => {
  const refusal = makeNodeRuntimeError("saturated", "below threshold", true);

  it("journals a refused Session and a refused turn under their own scopes", async () => {
    const { database, scopes } = journaling();
    const { headroom, memoryHeadroom } = journalHeadrooms(
      {
        memory: Effect.fail(refusal),
        peek: Effect.succeed({}),
        session: Effect.fail(refusal),
      },
      database,
    );
    expect(await Effect.runPromise(Effect.flip(headroom))).toBe(refusal);
    expect(await Effect.runPromise(Effect.flip(memoryHeadroom))).toBe(refusal);
    expect(scopes).toEqual(["session.headroom", "turn.headroom"]);
  });

  it("journals nothing for an admitted command", async () => {
    const { database, scopes } = journaling();
    const { headroom, memoryHeadroom } = journalHeadrooms(
      { memory: Effect.void, peek: Effect.succeed({}), session: Effect.void },
      database,
    );
    await Effect.runPromise(Effect.all([headroom, memoryHeadroom]));
    expect(scopes).toEqual([]);
  });
});
