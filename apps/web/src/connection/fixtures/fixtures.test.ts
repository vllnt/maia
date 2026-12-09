import { protocolErrorEnvelopeSchema } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import { fixtureAnswer, fixtureOf, FIXTURES } from "./fixtures.ts";

const envelope = (method: string) =>
  JSON.stringify({
    kind: "request",
    messageId: "message_1",
    payload: { method, parameters: {} },
    protocolVersion: "1",
  });

/** The refusal a fixture answers, decoded as the browser transport decodes it. */
const refusalOf = (answer: ReturnType<typeof fixtureAnswer>) => {
  if (answer.kind !== "answer")
    throw new Error(`expected an answer, got ${answer.kind}`);
  const { payload } = protocolErrorEnvelopeSchema.parse(
    JSON.parse(answer.body),
  );
  return { error: payload.error, status: answer.status };
};

describe("the named fixtures", () => {
  it("name only the known fixtures", () => {
    expect(FIXTURES.map((name) => fixtureOf(name))).toEqual([...FIXTURES]);
    expect(fixtureOf("many")).toBeUndefined();
    expect(fixtureOf("")).toBeUndefined();
  });

  it("drop every request while offline", () => {
    expect(fixtureAnswer("offline", envelope("project.list"))).toEqual({
      kind: "drop",
    });
  });

  it("refuse every operation to a refused session, reads included", () => {
    expect(
      refusalOf(fixtureAnswer("refused", envelope("project.list"))),
    ).toMatchObject({ error: { code: "role_denied" }, status: 403 });
  });

  it("let a reader read and refuse its writes", () => {
    expect(fixtureAnswer("reader", envelope("project.list"))).toEqual({
      kind: "forward",
    });
    expect(
      refusalOf(fixtureAnswer("reader", envelope("turn.send"))),
    ).toMatchObject({
      error: { code: "role_denied" },
      status: 403,
    });
  });

  it("refuse a write for no room when the account is rate limited, never answering it as done", () => {
    expect(
      refusalOf(fixtureAnswer("rate-limited", envelope("turn.send"))),
    ).toMatchObject({
      error: { code: "saturated", saturation: "account" },
      status: 429,
    });
    const answered = FIXTURES.map((fixture) =>
      fixtureAnswer(fixture, envelope("turn.send")),
    ).flatMap((answer) => (answer.kind === "answer" ? [answer] : []));
    expect(answered.map((answer) => refusalOf(answer).status)).toEqual([
      429, 403, 403,
    ]);
  });

  it("forward a body that holds no operation", () => {
    expect(fixtureAnswer("refused", "not json")).toEqual({ kind: "forward" });
  });
});
