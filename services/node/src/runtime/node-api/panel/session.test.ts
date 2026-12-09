import { Clock, Deferred, Effect, Fiber, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../errors/index.js";

import {
  clearedPanelCookie,
  isPanelSecret,
  makePanelTickets,
  panelCookie,
  panelSessionCookie,
  panelSessionEnded,
} from "./session.js";

const SECRET = Buffer.alloc(32, 7).toString("base64url");
const runTest = <TValue>(effect: Effect.Effect<TValue>) =>
  Effect.runPromise(effect.pipe(Effect.provide(TestClock.layer())));

describe("panel session values", () => {
  it("admits a 32-byte secret in canonical base64url and nothing else", () => {
    expect(isPanelSecret(SECRET)).toBe(true);
    expect(isPanelSecret(`${SECRET.slice(0, 42)}B`)).toBe(false);
    expect(isPanelSecret(SECRET.slice(1))).toBe(false);
    expect(isPanelSecret(42)).toBe(false);
  });

  it("reads the panel cookie when it appears once and refuses two", () => {
    expect(panelCookie(`theme=dark; maia-panel=${SECRET}`)).toBe(SECRET);
    expect(panelCookie("theme=dark")).toBeUndefined();
    expect(
      panelCookie(`maia-panel=${SECRET}; maia-panel=${SECRET}`),
    ).toBeUndefined();
  });

  it("scopes the cookie to /panel/, HttpOnly and SameSite=Strict, for the session's lifetime", async () => {
    const cookie = await runTest(
      panelSessionCookie(SECRET, "1970-01-01T12:00:00.000Z", false),
    );
    expect(cookie).toBe(
      `maia-panel=${SECRET}; HttpOnly; SameSite=Strict; Path=/panel/; Max-Age=43200`,
    );
    expect(clearedPanelCookie(false)).toBe(
      "maia-panel=; HttpOnly; SameSite=Strict; Path=/panel/; Max-Age=0",
    );
  });

  it("adds Secure to the set cookie and the cleared cookie alike for the configured HTTPS origin", async () => {
    const cookie = await runTest(
      panelSessionCookie(SECRET, "1970-01-01T12:00:00.000Z", true),
    );
    expect(cookie).toBe(
      `maia-panel=${SECRET}; HttpOnly; SameSite=Strict; Path=/panel/; Secure; Max-Age=43200`,
    );
    expect(clearedPanelCookie(true)).toBe(
      "maia-panel=; HttpOnly; SameSite=Strict; Path=/panel/; Secure; Max-Age=0",
    );
  });
});

describe("panel observation tickets", () => {
  it("spends a ticket on its first use", async () => {
    const taken = await runTest(
      Effect.gen(function* () {
        const tickets = makePanelTickets();
        const { ticket } = yield* tickets.issue("session_a");
        return [yield* tickets.take(ticket), yield* tickets.take(ticket)];
      }),
    );
    expect(taken).toEqual(["session_a", undefined]);
  });

  it("refuses a ticket after its 30 seconds", async () => {
    const taken = await runTest(
      Effect.gen(function* () {
        const tickets = makePanelTickets();
        const { expiresAt, ticket } = yield* tickets.issue("session_a");
        expect(expiresAt).toBe("1970-01-01T00:00:30.000Z");
        yield* TestClock.adjust("30 seconds");
        return yield* tickets.take(ticket);
      }),
    );
    expect(taken).toBeUndefined();
  });
});

describe("panel session end", () => {
  it("wakes on a commit and completes once the session stops resolving", async () => {
    await runTest(
      Effect.gen(function* () {
        const committed = yield* Deferred.make<boolean>();
        const live = yield* Ref.make(true);
        const commits = {
          awaitAfter: () => Effect.asVoid(Deferred.await(committed)),
          generation: Effect.succeed(0),
        };
        const sessions = {
          resolve: () =>
            Effect.flatMap(Ref.get(live), (isLive) =>
              isLive
                ? Effect.succeed({
                    expiresAt: "1970-01-02T00:00:00.000Z",
                    role: "operator" as const,
                  })
                : Effect.fail(
                    makeNodeRuntimeError("authentication_failed", "revoked"),
                  ),
            ),
        };
        const ended = yield* panelSessionEnded(
          commits,
          sessions,
          "session_a",
        ).pipe(Effect.forkChild);
        yield* Ref.set(live, false);
        yield* Deferred.succeed(committed, true);
        yield* Fiber.join(ended);
      }),
    );
  });

  it("completes at the session's expiry without a commit", async () => {
    await runTest(
      Effect.gen(function* () {
        const ended = yield* panelSessionEnded(
          { awaitAfter: () => Effect.never, generation: Effect.succeed(0) },
          {
            resolve: () =>
              Effect.flatMap(Clock.currentTimeMillis, (now) =>
                now < 60_000
                  ? Effect.succeed({
                      expiresAt: "1970-01-01T00:01:00.000Z",
                      role: "operator" as const,
                    })
                  : Effect.fail(
                      makeNodeRuntimeError("authentication_failed", "expired"),
                    ),
              ),
          },
          "session_a",
        ).pipe(Effect.forkChild);
        yield* TestClock.adjust("1 minute");
        yield* Fiber.join(ended);
      }),
    );
  });
});
