import assert from "node:assert/strict";
import test from "node:test";

import type { CockpitError } from "@maiaos/client-core/cockpit";
import type { SessionAttachFrame } from "@maiaos/sdk";
import { Cause, Effect, Exit, Option, Queue, Stream } from "effect";

import type { ObservationRelayEvent } from "./observation.ts";
import { attachRelayToQueue, attachSubscribe } from "./session-attach.ts";

const frame = (patch: Record<string, unknown>) => ({
  kind: "frame" as const,
  text: JSON.stringify({
    correlationId: "attach_one",
    operationId: "session.attach",
    protocolVersion: "maia.protocol/v1alpha1",
    schemaVersion: "maia.node-api/v1",
    streamId: "stream_one",
    terminal: false,
    ...patch,
  }),
});

const attached = frame({
  data: { epoch: "instance_one", mode: "replay", sessionId: "session_one" },
  kind: "attached",
});
const resync = frame({
  data: { reason: "backpressure", recovery: "reattach-after-cursor" },
  kind: "resync",
  terminal: true,
});

const relay = (events: readonly ObservationRelayEvent[], capacity?: number) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const queue = yield* Queue.make<
        SessionAttachFrame,
        Cause.Done | CockpitError
      >(capacity === undefined ? {} : { capacity });
      events.forEach((event) => {
        attachRelayToQueue(queue, "attach_one", event);
      });
      return yield* Effect.exit(Stream.runCollect(Stream.fromQueue(queue)));
    }),
  );

void test("the attach request names one Session and carries no credential", () => {
  const subscribe = attachSubscribe("attach_one", {
    after: { epoch: "instance_one", sequence: 7 },
    sessionId: "session_one",
  });
  assert.equal("authentication" in subscribe, false);
  assert.equal(subscribe.operationId, "session.attach");
  assert.deepEqual(subscribe.parameters, {
    after: { epoch: "instance_one", sequence: 7 },
    sessionId: "session_one",
  });
});

void test("relays validated frames in order and ends after a terminal frame", async () => {
  const exit = await relay([attached, resync, attached]);
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(
    exit.value.map((value) => value.kind),
    ["attached", "resync"],
  );
});

const reasonOf = (exit: Exit.Exit<unknown, CockpitError>) =>
  Exit.isFailure(exit)
    ? Option.getOrUndefined(Cause.findErrorOption(exit.cause))?.reason
    : "success";

void test("a closed relay is offline; a foreign or malformed frame is invalid", async () => {
  const closed = await relay([
    attached,
    { kind: "closed", reason: "transport_failed" },
  ]);
  const foreign = await relay([
    frame({
      correlationId: "attach_other",
      data: { epoch: "instance_one", mode: "replay", sessionId: "s" },
      kind: "attached",
    }),
  ]);
  const markup = await relay([
    frame({ data: { html: "<img src=x onerror=alert(1)>" }, kind: "records" }),
  ]);
  assert.deepEqual(
    [reasonOf(closed), reasonOf(foreign), reasonOf(markup)],
    ["offline", "invalid", "invalid"],
  );
});

void test("a refused frame is invalid and a renderer that falls behind reattaches", async () => {
  const tooLarge = await relay([
    attached,
    { kind: "closed", reason: "frame_too_large" },
  ]);
  const behind = await relay([attached, attached], 1);
  assert.deepEqual(
    [reasonOf(tooLarge), reasonOf(behind)],
    ["invalid", "offline"],
  );
});
