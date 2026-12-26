import { randomBytes } from "node:crypto";

import {
  type DiscoverySessionsListParameters,
  MAIA_PROTOCOL_VERSION,
  NODE_API_OPERATION_PATH,
} from "@maiaos/protocol";
import { Effect, Fiber, FileSystem, Queue } from "effect";
import { TestClock } from "effect/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { NodeApiServer } from "../runtime/node-api/index.js";
import { makeLocalNodeRequestExecutor } from "../runtime/node-api/request/index.js";
import { makeSilentHarness } from "../testing/fake-runtimes/index.js";

import { executeDiscoveryRequest } from "./application.js";
import { isDiscoveryRequest } from "./contract.js";
import { makeCodexThreadStore } from "./sources/index.js";
import {
  type DiscoveryHarness,
  makeDiscoveryHarness,
} from "./testing/harness.js";

const token = randomBytes(32).toString("base64url");
let harness: DiscoveryHarness;

beforeAll(async () => {
  harness = await makeDiscoveryHarness();
  vi.stubEnv("CLAUDE_CONFIG_DIR", harness.claudeRoot);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await harness.release();
});

/**
 * The Node API listener on loopback with its own request limit, serving
 * discovery from the fixture stores and a harness that answers `initialize`
 * and nothing after it. `arrived` names each request the listener handed to
 * the limit, in order.
 */
const serve = Effect.gen(function* () {
  const silent = yield* makeSilentHarness;
  const arrived = yield* Queue.unbounded<string>();
  const services = {
    ...harness.services,
    codex: makeCodexThreadStore({
      environment: {},
      fileSystem: FileSystem.makeNoop({ makeDirectory: () => Effect.void }),
      maiaVersion: "0.0.0",
      manager: silent.manager,
      resolveExecutable: () =>
        Effect.succeed({ executable: "codex", prefixArguments: [] }),
      temporaryDirectory: "/discovery",
    }),
  };
  const execute = makeLocalNodeRequestExecutor({
    executeControlRequest: (request, _commandId, credential) =>
      isDiscoveryRequest(request)
        ? executeDiscoveryRequest(services, request, credential)
        : Effect.die("This fixture serves discovery alone."),
    localCredential: token,
    status: () => Effect.die("This fixture serves discovery alone."),
  });
  const server = yield* NodeApiServer;
  const { origin } = yield* server.acquire({
    cursorSigningKey: randomBytes(32),
    database: harness.database,
    executeRequest: (request, ...rest) =>
      Queue.offer(arrived, request.messageId).pipe(
        Effect.andThen(execute(request, ...rest)),
      ),
    instanceId: "instance_discovery_deadline",
    localCredential: token,
    requestForce: Effect.void,
    requestStop: Effect.void,
  });
  return { arrived, origin, silent };
});

type Answer = { readonly body: unknown; readonly status: number };

const list = (
  origin: string,
  messageId: string,
  sources: DiscoverySessionsListParameters["sources"],
): Effect.Effect<Answer> =>
  Effect.promise(async (signal) => {
    const response = await fetch(`${origin}${NODE_API_OPERATION_PATH}`, {
      body: JSON.stringify({
        kind: "request",
        messageId,
        payload: {
          method: "discovery.sessions.list",
          parameters: { limit: 10, sources },
        },
        protocolVersion: MAIA_PROTOCOL_VERSION,
      }),
      headers: new Headers([
        ["authorization", `Bearer ${token}`],
        ["content-type", "application/json"],
      ]),
      method: "POST",
      signal,
    });
    return { body: await response.json(), status: response.status };
  });

/** The ordinary request slots of the limit: each silent read holds one. */
const SLOTS = 6;
/** The longest a request waits for a slot; the limit then answers saturated. */
const SLOT_WAIT = "3 seconds";

describe("discovery reads of a harness that never answers, through the listener", () => {
  it(
    "gives back all six request slots at the read deadline, so a seventh request is served",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-11-28T12:00:00.000Z"));
        const { arrived, origin, silent } = yield* serve;
        const silentReads = yield* Effect.forEach(
          Array.from({ length: SLOTS }, (_, index) => index),
          (index) =>
            Effect.forkChild(
              list(origin, `request_silent_${String(index)}`, ["codex"]),
            ),
        );
        expect(yield* Queue.takeN(silent.unanswered, SLOTS)).toStrictEqual(
          Array.from({ length: SLOTS }, () => "thread/list"),
        );
        expect(yield* silent.active).toBe(SLOTS);
        yield* TestClock.adjust("10 seconds");
        const seventh = yield* Effect.forkChild(
          list(origin, "request_seventh", ["claude"]),
        );
        expect(yield* Queue.takeN(arrived, SLOTS + 1)).toContain(
          "request_seventh",
        );
        yield* TestClock.adjust(SLOT_WAIT);
        expect(yield* Fiber.join(seventh)).toMatchObject({
          body: {
            payload: {
              ok: true,
              result: { method: "discovery.sessions.list", sourceErrors: [] },
            },
          },
          status: 200,
        });
        const answers = yield* Effect.forEach(silentReads, Fiber.join);
        expect(answers).toHaveLength(SLOTS);
        answers.forEach((answer) => {
          expect(answer).toMatchObject({
            body: {
              payload: {
                ok: true,
                result: {
                  sourceErrors: [
                    {
                      code: "source_unavailable",
                      message:
                        "The harness did not answer the session read in time; try again.",
                      source: "codex",
                    },
                  ],
                },
              },
            },
            status: 200,
          });
        });
        expect(yield* silent.active).toBe(0);
        expect(yield* silent.readers).toBe(0);
      }).pipe(
        Effect.scoped,
        Effect.provide(NodeApiServer.layer),
        Effect.provide(TestClock.layer()),
        Effect.runPromise,
      ),
    20_000,
  );
});
