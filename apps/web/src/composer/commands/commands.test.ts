import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import { failedWith, fakePage } from "../../testing/fake-page";

import {
  confirmSteer,
  previewSteer,
  queueMessage,
  type SteerPreview,
} from "./commands";

const REFUSAL = {
  code: "storage_conflict",
  message: "The Session changed.",
} as const;

/** Runs a command against a Node that refuses everything, and returns what the page sent and why it failed. */
const refusedRun = async <TValue>(
  program: Effect.Effect<TValue, { readonly text: string }, Connection>,
) => {
  const page = fakePage((sent) => failedWith(sent, REFUSAL));
  const failure = await Effect.runPromise(
    program.pipe(
      Effect.flip,
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  const [request] = page.sent;
  return { failure, request: JSON.parse(request?.body ?? "{}") as unknown };
};

const parameters = (request: unknown): Record<string, unknown> => {
  const { payload } = request as {
    payload?: { parameters?: Record<string, unknown> };
  };
  return payload?.parameters ?? {};
};

describe("queueing a message", () => {
  it("sends turn.send with the Session revision and the text", async () => {
    const { failure, request } = await refusedRun(
      queueMessage({
        revision: "7",
        sessionId: "session_one",
        text: "Fix the build",
      }),
    );
    expect(JSON.stringify(request)).toContain("turn.send");
    expect(parameters(request)).toMatchObject({
      expectedRevision: "7",
      input: { text: "Fix the build", type: "text" },
      sessionId: "session_one",
    });
    expect(failure.text).toBe("The Session changed.");
  });
});

describe("steering", () => {
  it("previews with the running turn and the Session revision", async () => {
    const { request } = await refusedRun(
      previewSteer({ revision: "7", text: "Use pnpm", turnId: "turn_one" }),
    );
    expect(JSON.stringify(request)).toContain("turn.steer.preview");
    expect(parameters(request)).toMatchObject({
      expectedRevision: "7",
      input: { text: "Use pnpm", type: "text" },
      turnId: "turn_one",
    });
  });

  it("confirms with what the preview bound, under the preview's command ID", async () => {
    const preview: SteerPreview = {
      commandId: "command_preview",
      expectedRevision: "7",
      input: { text: "Use pnpm", type: "text" },
      inputDigest: "a".repeat(64),
      method: "turn.steer.preview",
      path: "native",
      proof: "p".repeat(43),
      turnId: "turn_one",
      validUntil: "2026-11-23T08:05:00.000Z",
    };
    const { request } = await refusedRun(confirmSteer(preview));
    expect(JSON.stringify(request)).toContain("turn.steer.confirm");
    expect(parameters(request)).toMatchObject({
      commandId: "command_preview",
      inputDigest: preview.inputDigest,
      proof: preview.proof,
      turnId: "turn_one",
      validUntil: preview.validUntil,
    });
  });
});
