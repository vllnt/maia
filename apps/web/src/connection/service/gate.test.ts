import {
  createLocalNodeClient,
  MAIA_PROTOCOL_VERSION,
  MaiaClientError,
  type MaiaTransport,
} from "@maiaos/sdk";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { faultOf } from "../requests";

import { errorCodeOf, makeReadGate, READS_AT_ONCE } from "./gate";

type Envelope = Parameters<MaiaTransport["request"]>[0];

const FAST = { firstWait: "1 millis", retries: 5 } as const;

/** The Node's answer to one request: correlated unless `uncorrelated`, as the Node answers a busy refusal. */
const answerTo = (
  envelope: Envelope,
  payload: object,
  uncorrelated = false,
) => ({
  ...(uncorrelated ? {} : { correlationId: envelope.messageId }),
  kind: "response",
  messageId: "response_fake",
  payload,
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

const STATUS = {
  method: "node.status",
  state: "ready",
};

const busy = (envelope: Envelope) =>
  answerTo(
    envelope,
    {
      error: {
        code: "saturated",
        message: "The Node API ordinary operation limit was reached.",
        retryable: true,
        saturation: "admission",
      },
      ok: false,
    },
    true,
  );

const refusedPrecondition = (envelope: Envelope) =>
  answerTo(envelope, {
    error: {
      code: "configuration_invalid",
      message:
        "The Session has no worktree of its own; a coding Session has one.",
      retryable: false,
    },
    ok: false,
  });

/**
 * A fake inner transport: it records each request and answers with `answer`,
 * after `wait` when given; `onSent` hears the count of requests after each.
 */
const innerOf = (
  answer: (envelope: Envelope, count: number) => unknown,
  wait?: Promise<unknown>,
  onSent?: (count: number) => void,
) => {
  const sent: Envelope[] = [];
  let open = 0;
  let mostOpen = 0;
  const transport: MaiaTransport = {
    request: async (envelope) => {
      sent.push(envelope);
      open += 1;
      mostOpen = Math.max(mostOpen, open);
      onSent?.(sent.length);
      await (wait ?? Promise.resolve());
      open -= 1;
      return answer(envelope, sent.length);
    },
  };
  return { mostOpen: () => mostOpen, sent, transport };
};

const envelopeOf = (messageId: string, payload: object): Envelope => ({
  kind: "request",
  messageId,
  payload,
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

const DIFF = { method: "session.diff", parameters: { sessionId: "one" } };

describe("the read gate", () => {
  it("rejects an unrelated frame refusal before sharing or retrying a health read", async () => {
    const inner = innerOf((envelope, count) =>
      count === 1
        ? answerTo(envelopeOf("other_request", DIFF), {
            error: {
              code: "frame_invalid",
              message: "The request format is invalid.",
              retryable: false,
            },
            ok: false,
          })
        : answerTo(envelope, { ok: true, result: {} }),
    );
    const gate = makeReadGate(inner.transport, FAST);
    const status = { method: "node.status", parameters: { hostHealth: true } };
    const client = createLocalNodeClient(gate.transport);
    await expect(
      client.status({ hostHealth: true, messageId: "message_one" }),
    ).rejects.toMatchObject({ code: "correlation_mismatch" });
    expect(inner.sent).toHaveLength(1);
    await expect(
      gate.transport.request(envelopeOf("message_two", status)),
    ).resolves.toMatchObject({ correlationId: "message_two" });
    expect(inner.sent).toHaveLength(2);
  });

  it("preserves a frame refusal received before the Node could read the message ID", async () => {
    const inner = innerOf((envelope) =>
      answerTo(
        envelope,
        {
          error: {
            code: "frame_invalid",
            message: "The request format is invalid.",
            retryable: false,
          },
          ok: false,
        },
        true,
      ),
    );
    const gate = makeReadGate(inner.transport, FAST);
    const answer = await gate.transport.request(
      envelopeOf("message_one", DIFF),
    );
    expect(answer).not.toHaveProperty("correlationId");
    expect(inner.sent).toHaveLength(1);
  });

  it("sends one request for reads of the same operation and input, and answers each caller under its own message id", async () => {
    const { promise: wait, resolve: release } =
      Promise.withResolvers<"released">();
    const inner = innerOf(
      (envelope) => answerTo(envelope, { ok: true, result: {} }),
      wait,
    );
    const gate = makeReadGate(inner.transport, FAST);
    const first = gate.transport.request(envelopeOf("message_one", DIFF));
    const second = gate.transport.request(
      envelopeOf("message_two", {
        method: "session.diff",
        // The same input in another key order is the same read.
        parameters: { sessionId: "one" },
      }),
    );
    release("released");
    const answers = await Promise.all([first, second]);
    expect(inner.sent).toHaveLength(1);
    expect(
      answers.map((answer): unknown =>
        Reflect.get(new Object(answer), "correlationId"),
      ),
    ).toStrictEqual(["message_one", "message_two"]);
  });

  it("serves the answer again for a moment, asks again after a write forgets it, and keeps other inputs apart", async () => {
    const inner = innerOf((envelope) =>
      answerTo(envelope, { ok: true, result: {} }),
    );
    const gate = makeReadGate(inner.transport, FAST);
    await gate.transport.request(envelopeOf("message_one", DIFF));
    await gate.transport.request(envelopeOf("message_two", DIFF));
    expect(inner.sent).toHaveLength(1);
    await gate.transport.request(
      envelopeOf("message_three", {
        method: "session.diff",
        parameters: { sessionId: "two" },
      }),
    );
    expect(inner.sent).toHaveLength(2);
    await Effect.runPromise(gate.forget);
    await gate.transport.request(envelopeOf("message_four", DIFF));
    expect(inner.sent).toHaveLength(3);
  });

  it("forgets the held answers of one operation alone", async () => {
    const inner = innerOf((envelope) =>
      answerTo(envelope, { ok: true, result: {} }),
    );
    const gate = makeReadGate(inner.transport, FAST);
    const status = { method: "node.status", parameters: {} };
    await gate.transport.request(envelopeOf("message_one", DIFF));
    await gate.transport.request(envelopeOf("message_two", status));
    await Effect.runPromise(gate.forgetOf("session.diff"));
    await gate.transport.request(envelopeOf("message_three", DIFF));
    await gate.transport.request(envelopeOf("message_four", status));
    expect(inner.sent.map(({ messageId }) => messageId)).toStrictEqual([
      "message_one",
      "message_two",
      "message_three",
    ]);
  });

  it(`sends at most ${String(READS_AT_ONCE)} reads to the Node at once`, async () => {
    const { promise: wait, resolve: release } =
      Promise.withResolvers<"released">();
    const arrived = Promise.withResolvers<"released">();
    const inner = innerOf(
      (envelope) => answerTo(envelope, { ok: true, result: {} }),
      wait,
      (count) => {
        if (count === READS_AT_ONCE) arrived.resolve("released");
      },
    );
    const gate = makeReadGate(inner.transport, FAST);
    const reads = Array.from({ length: 12 }, (_, index) =>
      gate.transport.request(
        envelopeOf(`message_${String(index)}`, {
          method: "session.diff",
          parameters: { sessionId: `s${String(index)}` },
        }),
      ),
    );
    await arrived.promise;
    release("released");
    await Promise.all(reads);
    expect(inner.sent).toHaveLength(12);
    expect(inner.mostOpen()).toBe(READS_AT_ONCE);
  });

  it("waits and sends again while the Node is busy, then gives the caller the answer", async () => {
    const inner = innerOf((envelope, count) =>
      count < 3
        ? busy(envelope)
        : answerTo(envelope, { ok: true, result: STATUS }),
    );
    const gate = makeReadGate(inner.transport, FAST);
    const answer = await gate.transport.request(
      envelopeOf("message_one", { method: "node.status", parameters: {} }),
    );
    expect(inner.sent).toHaveLength(3);
    expect(errorCodeOf(answer)).toBeUndefined();
  });

  it.each([
    [
      "the Node's connection limit over HTTP",
      new MaiaClientError("remote_error", "Refused at the connection limit.", {
        remoteError: {
          code: "saturated",
          message: "The Node API connection limit was reached.",
          retryable: true,
          saturation: "admission",
        },
      }),
    ],
    [
      "a shell limit, which carries no remote error",
      new MaiaClientError(
        "saturated",
        "The shell request bridge is saturated.",
        {
          cause: { reason: "saturated" },
        },
      ),
    ],
  ])(
    "asks again when the transport held the read back at %s, then passes its error on (D-398)",
    async (_, held) => {
      let calls = 0;
      const gate = makeReadGate(
        {
          request: () => {
            calls += 1;
            return Promise.reject(held);
          },
        },
        FAST,
      );
      const caught = await gate.transport
        .request(envelopeOf("message_one", DIFF))
        .catch((error: unknown) => error);
      expect(calls).toBe(1 + FAST.retries);
      expect(caught).toBe(held);
    },
  );

  it("does not ask again while a native confirmation is already open (D-398)", async () => {
    let calls = 0;
    const open = new MaiaClientError(
      "saturated",
      "A native confirmation is unavailable or already open; nothing was sent.",
      { cause: { reason: "confirmation_unavailable" } },
    );
    const gate = makeReadGate(
      {
        request: () => {
          calls += 1;
          return Promise.reject(open);
        },
      },
      FAST,
    );
    await gate.transport
      .request(envelopeOf("message_one", DIFF))
      .catch((error: unknown) => error);
    expect(calls).toBe(1);
  });

  it.each([
    ["an account's limit", { saturation: "account" }],
    ["the machine's disk", { resource: "disk", saturation: "host" }],
    ["a refusal of no kind", {}],
  ])(
    "does not ask again when the Node is full for %s, which does not free in moments",
    async (_, kind) => {
      const inner = innerOf((envelope) =>
        answerTo(
          envelope,
          {
            error: {
              code: "saturated",
              message: "Host disk headroom refused: 3% free, 10% required.",
              retryable: true,
              ...kind,
            },
            ok: false,
          },
          true,
        ),
      );
      const gate = makeReadGate(inner.transport, FAST);
      const answer = await gate.transport.request(
        envelopeOf("message_one", { method: "node.status", parameters: {} }),
      );
      expect(inner.sent).toHaveLength(1);
      expect(errorCodeOf(answer)).toBe("saturated");
    },
  );

  it.each([
    ["an account's limit", { saturation: "account" } as const],
    ["the machine's disk", { resource: "disk", saturation: "host" } as const],
    ["a refusal of no kind", {}],
  ])(
    "sends once and passes the error on when the transport throws the Node's refusal for %s (D-398)",
    async (_, kind) => {
      let calls = 0;
      const refused = new MaiaClientError(
        "remote_error",
        "Refused by the Node.",
        {
          remoteError: {
            code: "saturated",
            message: "Host disk headroom refused: 3% free, 10% required.",
            retryable: true,
            ...kind,
          },
        },
      );
      const gate = makeReadGate(
        {
          request: () => {
            calls += 1;
            return Promise.reject(refused);
          },
        },
        FAST,
      );
      const caught = await gate.transport
        .request(envelopeOf("message_one", DIFF))
        .catch((error: unknown) => error);
      expect(calls).toBe(1);
      expect(caught).toBe(refused);
    },
  );

  it("gives a Node that stays busy as a busy fault, never as one that did not answer", async () => {
    const inner = innerOf((envelope) => busy(envelope));
    const client = createLocalNodeClient(
      makeReadGate(inner.transport, FAST).transport,
    );
    const error = await client
      .status({ messageId: "message_one" })
      .then(() => "answered")
      .catch((error_: unknown) => error_);
    expect(inner.sent).toHaveLength(1 + FAST.retries);
    expect(error).toBeInstanceOf(MaiaClientError);
    expect(faultOf(error)).toBe("busy");
  });

  it("serves a precondition refusal again without asking, until a write forgets it", async () => {
    const inner = innerOf(refusedPrecondition);
    const gate = makeReadGate(inner.transport, FAST);
    await gate.transport.request(envelopeOf("message_one", DIFF));
    await gate.transport.request(envelopeOf("message_two", DIFF));
    expect(inner.sent).toHaveLength(1);
    await Effect.runPromise(gate.forget);
    await gate.transport.request(envelopeOf("message_three", DIFF));
    expect(inner.sent).toHaveLength(2);
  });

  it("asks again after any other failure, and passes the transport's error on as it is", async () => {
    const failure = new Error("connection reset");
    let calls = 0;
    const gate = makeReadGate(
      {
        request: () => {
          calls += 1;
          return Promise.reject(failure);
        },
      },
      FAST,
    );
    const caught = await gate.transport
      .request(envelopeOf("message_one", DIFF))
      .catch((error: unknown) => error);
    await gate.transport
      .request(envelopeOf("message_two", DIFF))
      .catch((error: unknown) => error);
    expect(caught).toBe(failure);
    expect(calls).toBe(2);
  });

  it("keeps a shared request for the callers that stay when one gives up", async () => {
    const { promise: wait, resolve: release } =
      Promise.withResolvers<"released">();
    const aborted: boolean[] = [];
    const gate = makeReadGate(
      {
        request: async (envelope, options) => {
          await wait;
          aborted.push(options?.signal?.aborted === true);
          return answerTo(envelope, { ok: true, result: {} });
        },
      },
      FAST,
    );
    const leaving = new AbortController();
    const left = gate.transport
      .request(envelopeOf("message_one", DIFF), { signal: leaving.signal })
      .catch(() => "left");
    const stays = gate.transport.request(envelopeOf("message_two", DIFF));
    leaving.abort();
    release("released");
    expect(await left).toBe("left");
    expect(errorCodeOf(await stays)).toBeUndefined();
    expect(aborted).toStrictEqual([false]);
  });
});
