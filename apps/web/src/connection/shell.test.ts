import { CONFIRMATION_DEADLINE_MILLISECONDS } from "@maiaos/client-core/cockpit";
import {
  MAIA_PROTOCOL_VERSION,
  MaiaClientError,
  type MaiaTransport,
  type StreamRelayEvent,
} from "@maiaos/sdk";
import { type Duration, Effect, Fiber, Layer, PubSub, Stream } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { INSTANCE_READ_DEADLINE, makeChangeFeed, makeLink } from "./changes";
import { Connection } from "./connection";
import {
  boundedTransport,
  makeShellConnection,
  pairedEntryOf,
  SHELL_REQUESTS_AT_ONCE,
  type ShellBridge,
  shellChangeSourceOf,
} from "./shell";

type Envelope = Parameters<MaiaTransport["request"]>[0];
import { writeNode } from "./write";

type Call = {
  readonly command: string;
  readonly parameters: Record<string, unknown>;
};

const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

/** The Node's change of one Session, as the shell sends it on a subscription's channel. */
const sessionChanged = (correlationId: string): StreamRelayEvent => ({
  kind: "frame",
  text: JSON.stringify({
    checkpoint: {
      coverage: "complete",
      cursor: `scur_${"c".repeat(48)}`,
      eventCursor: "9",
      instanceId: "instance_one",
      policyRevision: "1",
      principalId: "principal_one",
      scopeDigest: `sha256:${"a".repeat(64)}`,
    },
    correlationId,
    data: {
      records: [
        {
          aggregateId: "session_one",
          aggregateRevision: "5",
          aggregateType: "session",
          eventCursor: "9",
          eventType: "turn.completed",
          recordedAt: "2026-09-30T00:00:00.000Z",
          schemaVersion: "maia.node-observation/v1",
        },
      ],
    },
    kind: "event",
    operationId: "observe.events",
    protocolVersion: "maia.protocol/v1alpha1",
    schemaVersion: "maia.node-api/v1",
    sequence: "1",
    streamId: "stream_one",
    terminal: false,
  }),
});

/**
 * A shell a test drives: it records each call, sends one change on the
 * channel a change subscription opened, and refuses every Node request
 * with the shell's typed `reason`.
 */
const fakeShell = (reason = "request_denied") => {
  const calls: Call[] = [];
  const channels: ((event: StreamRelayEvent) => void)[] = [];
  const bridge: ShellBridge = {
    command: (command, parameters = {}) => {
      calls.push({ command, parameters });
      if (command === "observation_subscribe") {
        const messageId = String(fieldOf(parameters.subscribe, "messageId"));
        channels.at(-1)?.(sessionChanged(messageId));
      }
      return Promise.resolve();
    },
    openChannel: (onEvent) => {
      channels.push(onEvent);
      return { channel: channels.length };
    },
    projection: "desktop",
    request: (command, parameters) => {
      calls.push({ command, parameters });
      return Promise.reject(Object.assign(new Error("refused"), { reason }));
    },
  };
  return { bridge, calls };
};

const idle = TestClock.withLive(Effect.sleep("10 millis"));

const pass = (duration: Duration.Input) =>
  idle.pipe(Effect.andThen(TestClock.adjust(duration)), Effect.andThen(idle));

/** Waits, up to two seconds, until the shell has seen `count` calls, so the clock moves after the page subscribed. */
const callsReach = (calls: readonly Call[], count: number) =>
  Effect.andThen(
    idle,
    Effect.sync(() => calls.length),
  ).pipe(Effect.repeat({ times: 200, until: (seen) => seen >= count }));

describe("the change source of a shell's Node", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("wakes a read at a change the shell sends, before the read's old interval", async () => {
    const shell = fakeShell();
    const feed = makeChangeFeed({
      forget: Effect.void,
      instanceId: Effect.succeed("instance_one"),
      link: makeLink(),
      signedIn: Stream.concat(Stream.make(true), Stream.never),
      source: shellChangeSourceOf(shell.bridge, "local"),
    });
    const wakes = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          Stream.runCollect(Stream.take(feed.wakeOf({}, "10 seconds"), 1)),
        );
        yield* callsReach(shell.calls, 1);
        yield* pass("1 second");
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(wakes).toEqual(["wake"]);
    expect(shell.calls[0]?.command).toBe("observation_subscribe");
  });

  it("sends the shell nothing when the page goes away, and subscribes once more when the page cache restores it", async () => {
    const page = new EventTarget();
    vi.stubGlobal("window", page);
    const shell = fakeShell();
    const commands = await Effect.runPromise(
      Effect.gen(function* () {
        const restores = yield* PubSub.unbounded<"restored">();
        const feed = makeChangeFeed({
          forget: Effect.void,
          instanceId: Effect.succeed("instance_one"),
          link: makeLink(),
          restored: Stream.fromPubSub(restores),
          signedIn: Stream.concat(Stream.make(true), Stream.never),
          source: shellChangeSourceOf(shell.bridge, "local"),
        });
        const fiber = yield* Effect.forkChild(
          Stream.runDrain(feed.wakeOf({}, "10 seconds")),
        );
        yield* idle;
        yield* Effect.sync(() =>
          page.dispatchEvent(
            Object.assign(new Event("pagehide"), { persisted: true }),
          ),
        );
        yield* idle;
        const away = shell.calls.map(({ command }) => command);
        yield* PubSub.publish(restores, "restored");
        yield* idle;
        yield* Fiber.interrupt(fiber);
        return { away, restored: shell.calls.map(({ command }) => command) };
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(commands.away).toEqual(["observation_subscribe"]);
    expect(commands.restored.slice(0, 3)).toEqual([
      "observation_subscribe",
      "observation_cancel",
      "observation_subscribe",
    ]);
  });

  it("streams a paired Node's changes live, naming that Node to the shell", async () => {
    const shell = fakeShell();
    const feed = makeChangeFeed({
      forget: Effect.void,
      instanceId: Effect.succeed("instance_one"),
      link: makeLink(),
      signedIn: Stream.concat(Stream.make(true), Stream.never),
      source: shellChangeSourceOf(shell.bridge, "paired:node_b"),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          Stream.runCollect(Stream.take(feed.wakeOf({}, "10 seconds"), 1)),
        );
        yield* callsReach(shell.calls, 1);
        yield* pass("1 second");
        return yield* Fiber.join(fiber);
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(shell.calls[0]).toMatchObject({
      command: "observation_subscribe",
      parameters: { target: "paired:node_b" },
    });
    expect(
      pairedEntryOf({ active: false, id: "node_b", label: "node-b" }),
    ).toStrictEqual({
      key: "paired:node_b",
      label: "node-b",
      live: true,
      reachable: true,
      route: { kind: "shell", target: "paired:node_b" },
    });
  });

  it("gives a remote Node no stream, at once, so its screens poll it", async () => {
    const shell = fakeShell();
    const source = shellChangeSourceOf(shell.bridge, "remote:lab");
    const error = await Effect.runPromise(
      Effect.flip(Stream.runCollect(source.watchNodeChanges("instance_one"))),
    );
    expect(error).toBeInstanceOf(MaiaClientError);
    expect(shell.calls).toEqual([]);
  });
});

// SYNC-HIDDEN, remote Node: with no stream to wake them, a remote Node's
// reads poll it while a person hides the window.
describe("a remote Node's changes over a shell, on a hidden page", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("poll the Node: nothing at the subscribe, its instance read at the first poll", async () => {
    vi.stubGlobal(
      "document",
      Object.assign(new EventTarget(), { visibilityState: "hidden" }),
    );
    const shell = fakeShell();
    const connection = makeShellConnection(shell.bridge, "remote:lab");
    // The shell holds a remote Node's credential: its page holds a sign-in at once.
    connection.status.set("signed-in");
    const sent = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          Stream.runDrain(connection.changes.wakeOf({}, "10 seconds")),
        );
        yield* idle;
        const atSubscribe = shell.calls.length;
        yield* pass("3 seconds");
        yield* Fiber.interrupt(fiber);
        return { atFirstPoll: shell.calls.length, atSubscribe };
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(sent).toEqual({ atFirstPoll: 1, atSubscribe: 0 });
    expect(shell.calls[0]?.parameters.target).toBe("remote:lab");
  });
});

/** A shell that records each call and never answers a Node request, as when a page cache restore lost the answer. */
const silentShell = () => {
  const calls: Call[] = [];
  const bridge: ShellBridge = {
    command: (command, parameters = {}) => {
      calls.push({ command, parameters });
      return Promise.resolve();
    },
    openChannel: () => ({ channel: 1 }),
    projection: "desktop",
    request: (command, parameters) => {
      calls.push({ command, parameters });
      return Effect.runPromise(Effect.never);
    },
  };
  return { bridge, calls };
};

describe("the Node's instance read over a shell", () => {
  it("cancels a read that outlives its deadline and gives its request place back", async () => {
    const shell = silentShell();
    const connection = makeShellConnection(shell.bridge);
    /** Waits, up to two seconds, until the shell has seen `count` calls of `command`, and gives the number it saw. */
    const sentReach = (command: string, count: number) =>
      Effect.andThen(
        idle,
        Effect.sync(
          () => shell.calls.filter((call) => call.command === command).length,
        ),
      ).pipe(Effect.repeat({ times: 200, until: (seen) => seen >= count }));
    const counts = await Effect.runPromise(
      Effect.gen(function* () {
        yield* Effect.sync(() => {
          connection.status.set("signed-in");
        });
        yield* Effect.forkChild(
          Stream.runDrain(connection.changes.wakeOf({}, "10 seconds")),
        );
        yield* callsReach(shell.calls, 1);
        yield* pass(INSTANCE_READ_DEADLINE);
        const cancels = yield* sentReach("node_cancel", 1);
        yield* Effect.forEach(
          ["panel_a", "panel_b", "panel_c", "panel_d"],
          (messageId) =>
            Effect.forkChild(
              Effect.tryPromise(() => connection.client.status({ messageId })),
            ),
          { discard: true },
        );
        const requests = yield* sentReach(
          "node_request",
          1 + SHELL_REQUESTS_AT_ONCE,
        );
        return { cancels, requests };
      }).pipe(Effect.provide(TestClock.layer())),
    );
    // The lost read, then all four new ones: none waits behind it.
    expect(counts).toEqual({
      cancels: 1,
      requests: 1 + SHELL_REQUESTS_AT_ONCE,
    });
  });
});

describe("a write the shell holds behind its native confirmation (B7)", () => {
  it("waits past the browser's 30 s for as long as the sheet may stay open, then reads as unanswered", async () => {
    const shell = silentShell();
    const connection = makeShellConnection(shell.bridge);
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          writeNode((client, { commandId, options }) =>
            client.stopSession(
              { commandId, expectedRevision: "1", sessionId: "session_one" },
              options,
            ),
          ).pipe(
            Effect.flip,
            Effect.provide(Layer.succeed(Connection, connection)),
          ),
        );
        yield* callsReach(shell.calls, 1);
        yield* pass("31 seconds");
        const pastBrowser = fiber.pollUnsafe();
        yield* pass(CONFIRMATION_DEADLINE_MILLISECONDS);
        return { failure: yield* Fiber.join(fiber), pastBrowser };
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(outcome.pastBrowser).toBeUndefined();
    expect(outcome.failure.unanswered).toBe(true);
    expect(connection.writeDeadlineMillis).toBeGreaterThan(120_000);
  });
});

describe("the connection of a page a shell hosts", () => {
  it("names each request in the shell's form and addresses the local Node", async () => {
    const shell = fakeShell();
    const connection = makeShellConnection(shell.bridge);
    await expect(
      connection.client.status({ messageId: "panel_one" }),
    ).rejects.toBeInstanceOf(MaiaClientError);
    const [call] = shell.calls;
    expect(call?.command).toBe("node_request");
    expect(String(call?.parameters?.requestId)).toMatch(
      /^renderer_[0-9a-f]{32}$/u,
    );
    expect(call?.parameters).not.toHaveProperty("target");
  });

  it("addresses a remote Node by its name", async () => {
    const shell = fakeShell();
    const connection = makeShellConnection(shell.bridge, "remote:lab");
    await expect(
      connection.client.status({ messageId: "panel_one" }),
    ).rejects.toBeInstanceOf(MaiaClientError);
    expect(shell.calls[0]?.parameters?.target).toBe("remote:lab");
  });

  it("says a sign-out is unconfirmed, since none reaches the Node, and keeps the page as it was", async () => {
    const shell = fakeShell();
    const connection = makeShellConnection(shell.bridge);
    expect(await Effect.runPromise(connection.signOut)).toBe("unconfirmed");
    expect(connection.status.current()).toBe("starting");
    expect(shell.calls).toEqual([]);
  });

  it("runs the shell's own sign-out once where it has one, and still says the Node confirmed nothing", async () => {
    const shell = fakeShell();
    let forgotten = 0;
    const connection = makeShellConnection(
      shell.bridge,
      "local",
      Effect.sync(() => {
        forgotten += 1;
      }),
    );
    expect(await Effect.runPromise(connection.signOut)).toBe("unconfirmed");
    expect(forgotten).toBe(1);
    expect(shell.calls).toEqual([]);
  });

  it("holds no sign-in until the boot screen opens the page", () => {
    expect(makeShellConnection(fakeShell().bridge).status.current()).toBe(
      "starting",
    );
  });
});

/** How a write fails over the shell when it rejects with `reason`. */
const writeFailureFor = (reason: string) =>
  Effect.runPromise(
    writeNode((client, { commandId, options }) =>
      client.stopSession(
        { commandId, expectedRevision: "1", sessionId: "session_one" },
        options,
      ),
    ).pipe(
      Effect.flip,
      Effect.provide(
        Layer.succeed(
          Connection,
          makeShellConnection(fakeShell(reason).bridge),
        ),
      ),
    ),
  );

describe("a write the shell refuses", () => {
  it("is definite when the shell refused the frame before running anything", async () => {
    const failure = await writeFailureFor("request_denied");
    // The SDK reads it as `invalid_request`: nothing ran, so no "may have landed".
    expect(failure.unanswered).toBeUndefined();
    expect(failure.text).toBe("The Node does not let this session do that.");
  });

  it("may have landed when the outcome is unknown or the deadline passed", async () => {
    const unknown = await writeFailureFor("outcome_unknown");
    const late = await writeFailureFor("deadline_before_dispatch");
    expect([unknown.unanswered, late.unanswered]).toEqual([true, true]);
  });
});

const envelopeOf = (messageId: string): Envelope => ({
  kind: "request",
  messageId,
  payload: { method: "project.list", parameters: {} },
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

describe("the shell transport's bound", () => {
  it("sends 6 requests to the shell at most 4 at a time, and answers all 6", async () => {
    let inFlight = 0;
    let most = 0;
    const inner: MaiaTransport = {
      request: (envelope) => {
        inFlight += 1;
        most = Math.max(most, inFlight);
        return Effect.runPromise(
          Effect.sleep("5 millis").pipe(
            Effect.andThen(
              Effect.sync(() => {
                inFlight -= 1;
                return envelope.messageId;
              }),
            ),
          ),
        );
      },
    };
    const bounded = boundedTransport(inner);
    const ids = ["a", "b", "c", "d", "e", "f"];
    const answers = await Promise.all(
      ids.map((id) => bounded.request(envelopeOf(id))),
    );
    expect(SHELL_REQUESTS_AT_ONCE).toBe(4);
    expect(most).toBe(4);
    expect(answers).toEqual(ids);
  });

  it("hands a refusal to its caller unchanged", async () => {
    const refusal = Object.assign(new Error("refused"), {
      reason: "request_denied",
    });
    const bounded = boundedTransport({
      request: () => Promise.reject(refusal),
    });
    await expect(bounded.request(envelopeOf("a"))).rejects.toBe(refusal);
  });
});
