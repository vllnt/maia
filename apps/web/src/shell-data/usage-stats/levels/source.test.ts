import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../../connection";
import { fakePage, type Sent, succeeded } from "../../../testing/fake-page";
import { sessionOf } from "../../../testing/session-fixtures";
import { eventsOf, usageOf } from "../testing/events";

import {
  makePollingUsageSource,
  POLL_EVERY,
  sessionUsage,
  UsageSource,
} from "./source";

const EVENTS = eventsOf("session_one", [
  {
    at: "2026-11-23T08:00:00.000Z",
    end: "completed",
    turnId: "turn_a",
    usage: usageOf(10, 5),
  },
]);

const pageAfter = (body: string) => ({
  headSessionCursor: "4",
  items: body.includes('"afterSessionCursor":"0"') ? EVENTS : [],
  method: "session.events.list",
  sessionId: "session_one",
});

describe("the polling usage source", () => {
  it("polls, pushes nothing, and keeps one cache across reads", async () => {
    const sent: Sent[] = [];
    const page = fakePage((request) => {
      sent.push(request);
      return succeeded(request, pageAfter(request.body));
    });
    const source = makePollingUsageSource();
    expect(source.every).toBe(POLL_EVERY);
    const layers = Layer.mergeAll(
      Layer.succeed(Connection, makeConnection(page.platform)),
      Layer.succeed(UsageSource, source),
    );
    const read = sessionUsage(sessionOf()).pipe(Effect.provide(layers));
    await Effect.runPromise(read);
    const again = await Effect.runPromise(read);
    expect(again.tokens.total).toBe(15);
    expect(
      sent.map(({ body }) => /"afterSessionCursor":"(\d+)"/u.exec(body)?.[1]),
    ).toEqual(["0", "4"]);
    expect(source.changes).toBeUndefined();
  });
});
