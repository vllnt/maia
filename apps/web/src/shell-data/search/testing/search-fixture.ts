import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import {
  Connection,
  makeConnection,
  type NodeEntry,
} from "../../../connection";
import { fakePage, type Sent } from "../../../testing/fake-page";
import { readSessionSearch } from "../search";

const AT = "2026-11-23T08:00:00.000Z";

export const payloadOf = (sent: Sent): Record<string, unknown> => {
  const payload: unknown = Reflect.get(JSON.parse(sent.body), "payload");
  if (typeof payload !== "object" || payload === null)
    throw new Error("The page sent no payload.");
  return Object.fromEntries(Object.entries(payload));
};

export const MESSAGE_HIT = {
  at: AT,
  field: "message",
  projectId: "project_one",
  role: "user",
  sessionId: "session_1",
  snippet: { ranges: [{ end: 11, start: 4 }], text: "run rollout now" },
  turnId: "turn_1",
};
export const TITLE_HIT = {
  at: AT,
  field: "title",
  projectId: "project_one",
  sessionId: "session_2",
  snippet: { ranges: [{ end: 6, start: 0 }], text: "Deploy" },
  title: "Deploy",
};

/** Moves the test clock on, with the fibers settled before and after. */
export const pass = (duration: "100 millis" | "200 millis") =>
  TestClock.withLive(Effect.sleep("10 millis")).pipe(
    Effect.andThen(TestClock.adjust(duration)),
    Effect.andThen(TestClock.withLive(Effect.sleep("10 millis"))),
  );

/** The program of one typed query against a Node that answers `answer`, with the requests it sent and its exit once the pause passed. */
export const searched = (
  text: string,
  answer: (sent: Sent) => Response,
  projectIds: readonly string[] = ["project_one"],
) => {
  const node = fakePage(answer);
  return Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        readSessionSearch(text, projectIds).pipe(
          Effect.provideService(Connection, makeConnection(node.platform)),
        ),
      );
      yield* pass("100 millis");
      const before = node.sent.length;
      yield* pass("200 millis");
      const exit = yield* Fiber.await(fiber);
      return { before, exit, sent: node.sent.map(payloadOf) };
    }).pipe(Effect.provide(TestClock.layer())),
  );
};

/** A Node the host's registry lists, as the shell names it. */
export const remote = (name: string, reachable = true): NodeEntry => ({
  key: `remote:${name}`,
  label: name,
  live: false,
  reachable,
  route: { kind: "shell", target: `remote:${name}` },
});

export const STUDIO_HIT = {
  ...TITLE_HIT,
  projectId: "project_b",
  sessionId: "session_b",
  snippet: { ranges: [{ end: 5, start: 0 }], text: "lemur only on b" },
  title: "lemur only on b",
};

export const STUDIO_FOUND = {
  node: { key: "remote:studio", label: "studio" },
  sessionId: "session_b",
  snippet: STUDIO_HIT.snippet,
  title: "lemur only on b",
};
