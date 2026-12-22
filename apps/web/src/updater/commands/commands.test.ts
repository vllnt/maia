import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  failedWith,
  fakePage,
  type Sent,
  succeeded,
} from "../../testing/fake-page";

import {
  changePolicy,
  confirmRollback,
  pauseUpdates,
  previewRollback,
  resumeUpdates,
  type RollbackPreview,
} from "./commands";

const PREVIEW: RollbackPreview = {
  commandId: "command_preview",
  from: "0.4.0",
  inputDigest: "a".repeat(64),
  method: "node.update.rollback.preview",
  node: "here",
  proof: "p".repeat(43),
  revision: "2",
  validUntil: "2026-11-24T15:10:00.000Z",
};

/** The request a body carries: its method and its parameters. */
const requestOf = ({ body }: Sent) => {
  const envelope = JSON.parse(body) as {
    payload: { method: string; parameters: Record<string, unknown> };
  };
  return envelope.payload;
};

/** Runs a command against a Node that answers with `answer`; gives the outcome and what the page sent. */
const sendOver = async <TValue>(
  program: Effect.Effect<TValue, { readonly text: string }, Connection>,
  answer: (sent: Sent) => Response,
) => {
  const page = fakePage(answer);
  const layer = Layer.succeed(Connection, makeConnection(page.platform));
  const outcome = await Effect.runPromise(
    program.pipe(Effect.result, Effect.provide(layer)),
  );
  return { outcome, sent: page.sent.map(requestOf) };
};

describe("the commands of the updater", () => {
  it("pauses with a trimmed reason", async () => {
    const { outcome, sent } = await sendOver(
      pauseUpdates("  release freeze  "),
      (request) =>
        succeeded(request, {
          method: "node.update.pause",
          paused: true,
          reason: "release freeze",
          receiptId: "receipt_one",
          replayed: false,
          revision: "2",
        }),
    );
    expect(outcome._tag).toBe("Success");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.method).toBe("node.update.pause");
    expect(sent[0]?.parameters.reason).toBe("release freeze");
    expect(typeof sent[0]?.parameters.commandId).toBe("string");
  });

  it("pauses with no reason field when the reason is blank", async () => {
    const { sent } = await sendOver(pauseUpdates("   "), (request) =>
      succeeded(request, {
        method: "node.update.pause",
        paused: true,
        receiptId: "receipt_one",
        replayed: false,
        revision: "2",
      }),
    );
    expect(sent[0]?.parameters).not.toHaveProperty("reason");
  });

  it("resumes", async () => {
    const { outcome, sent } = await sendOver(resumeUpdates(), (request) =>
      succeeded(request, {
        method: "node.update.resume",
        paused: false,
        receiptId: "receipt_two",
        replayed: false,
        revision: "3",
      }),
    );
    expect(outcome._tag).toBe("Success");
    expect(sent[0]?.method).toBe("node.update.resume");
  });

  it("asks the Node to preview the rollback of one Node", async () => {
    const { outcome, sent } = await sendOver(
      previewRollback("here"),
      (request) =>
        succeeded(request, {
          ...PREVIEW,
          commandId: requestOf(request).parameters.commandId,
        }),
    );
    expect(outcome).toMatchObject({ _tag: "Success" });
    expect(sent[0]?.method).toBe("node.update.rollback.preview");
    expect(sent[0]?.parameters.node).toBe("here");
  });

  it("confirms exactly what the preview bound, under the preview's command ID", async () => {
    const { sent } = await sendOver(confirmRollback(PREVIEW), (request) =>
      succeeded(request, {
        from: "0.4.0",
        method: "node.update.rollback.confirm",
        node: "here",
        receiptId: "receipt_three",
        replayed: false,
        revision: "3",
      }),
    );
    expect(sent[0]?.method).toBe("node.update.rollback.confirm");
    expect(sent[0]?.parameters).toStrictEqual({
      commandId: "command_preview",
      from: "0.4.0",
      inputDigest: PREVIEW.inputDigest,
      node: "here",
      proof: PREVIEW.proof,
      revision: "2",
      validUntil: PREVIEW.validUntil,
    });
  });

  it("fails with the Node's own words when it refuses a command", async () => {
    const { outcome } = await sendOver(resumeUpdates(), (request) =>
      failedWith(request, {
        code: "role_denied",
        message: "The reader role may not resume updates.",
      }),
    );
    expect(outcome).toMatchObject({
      _tag: "Failure",
      failure: { text: "The reader role may not resume updates." },
    });
  });
});

describe("a change of the update policy", () => {
  const CONFLICT =
    "The update policy changed after this revision was read; read it again.";

  it("sends the chosen policy under the revision read, then reads again", async () => {
    const reads = { count: 0 };
    const { outcome, sent } = await sendOver(
      changePolicy({ revision: "3", value: "manual" }, () => {
        reads.count += 1;
      }),
      (request) =>
        succeeded(request, {
          method: "node.update.policy.set",
          receiptId: "receipt_four",
          replayed: false,
          revision: "4",
          value: "manual",
        }),
    );
    expect(outcome).toMatchObject({
      _tag: "Success",
      success: { revision: "4", value: "manual" },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.method).toBe("node.update.policy.set");
    expect(sent[0]?.parameters).toMatchObject({
      revision: "3",
      value: "manual",
    });
    expect(typeof sent[0]?.parameters.commandId).toBe("string");
    expect(reads.count).toBe(1);
  });

  it("shows a stale revision in the Node's words, reads again, and never retries", async () => {
    const reads = { count: 0 };
    const { outcome, sent } = await sendOver(
      changePolicy({ revision: "3", value: "automatic" }, () => {
        reads.count += 1;
      }),
      (request) =>
        failedWith(request, { code: "storage_conflict", message: CONFLICT }),
    );
    expect(outcome).toMatchObject({
      _tag: "Failure",
      failure: { text: CONFLICT },
    });
    expect(sent).toHaveLength(1);
    expect(reads.count).toBe(1);
  });
});
