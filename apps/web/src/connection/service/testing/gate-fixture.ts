import { MAIA_PROTOCOL_VERSION, type MaiaTransport } from "@maiaos/sdk";

type Envelope = Parameters<MaiaTransport["request"]>[0];

export const FAST = { firstWait: "1 millis", retries: 5 } as const;

/** The Node's answer to one request: correlated unless `uncorrelated`, as the Node answers a busy refusal. */
export const answerTo = (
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

export const STATUS = {
  method: "node.status",
  state: "ready",
};

export const busy = (envelope: Envelope) =>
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

export const refusedPrecondition = (envelope: Envelope) =>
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
export const innerOf = (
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

export const envelopeOf = (messageId: string, payload: object): Envelope => ({
  kind: "request",
  messageId,
  payload,
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

export const DIFF = {
  method: "session.diff",
  parameters: { sessionId: "one" },
};
