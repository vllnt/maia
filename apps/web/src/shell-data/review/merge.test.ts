import type {
  PrMergeConfirmResult,
  PrMergePreviewResult,
} from "@maiaos/protocol";
import { Cause, Effect, Exit, Layer } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../../connection";
import { fakePage, type Sent, succeeded } from "../../testing/fake-page";

import {
  confirmMergeIfFresh,
  confirmPullRequestMerge,
  createPendingMergeStore,
  mergeReceipt,
  mergeReview,
  previewPullRequestMerge,
  trackPendingMerge,
} from "./merge";

const PREVIEW: PrMergePreviewResult = {
  allowedMethods: ["squash", "merge", "rebase"],
  base: "main",
  commandId: "command_merge_sealed",
  head: "fix/panel",
  headRevision: "1234567890abcdef1234567890abcdef12345678",
  inputDigest: "d".repeat(64),
  mergeMethod: "squash",
  mergeState: "clean",
  method: "pr.merge.preview",
  number: 12,
  proof: "p".repeat(43),
  repository: "example/app",
  title: "Ship PR panel",
  url: "https://github.com/example/app/pull/12",
  validUntil: "2026-12-07T10:00:30.000Z",
};

const CONFIRMED: PrMergeConfirmResult = {
  commandId: "command_merge_sealed",
  delivery: "new",
  headRevision: PREVIEW.headRevision,
  mergeMethod: "squash",
  mergeRevision: "abcdef1234567890abcdef1234567890abcdef12",
  method: "pr.merge.confirm",
  number: 12,
  outcome: "merged",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "2",
    commandId: "command_merge_sealed",
    createdAt: "2026-12-07T10:00:05.000Z",
    eventCursor: "2",
    method: "pr.merge.confirm",
    receiptId: "receipt_merge_12",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: "example:app:12", type: "pull-request" },
    updatedAt: "2026-12-07T10:00:05.000Z",
  },
  repository: "example/app",
  url: "https://github.com/example/app/pull/12",
};

const payloadOf = (sent: Sent): Record<string, unknown> =>
  Reflect.get(JSON.parse(sent.body), "payload") as Record<string, unknown>;

describe("pull request merge flow", () => {
  it("formats preview details with target, branches, short head, method and expiry", () => {
    const review = mergeReview(PREVIEW);
    expect(review.title).toBe("Merge example/app#12?");
    expect(review.confirm).toBe("Merge (squash)");
    expect(review.description).toContain("Ship PR panel");
    expect(review.description).toContain("main ← fix/panel at 1234567");
    expect(review.description).toContain("Merge state: clean");
    expect(review.description).toContain(
      "Offer expires 7 Dec 2026, 10:00:30 UTC.",
    );
  });

  it("formats receipts for new, duplicate and externally observed merges", () => {
    expect(mergeReceipt(CONFIRMED)).toBe(
      "Merged: pull request #12 (squash, abcdef1). Receipt receipt_merge_12.",
    );
    expect(mergeReceipt({ ...CONFIRMED, delivery: "duplicate" })).toMatch(
      /^Already merged: /u,
    );
    expect(mergeReceipt({ ...CONFIRMED, outcome: "observed" })).toMatch(
      /^Already merged externally: /u,
    );
  });

  it("sends pr.merge.preview with expectedHeadRevision when observed", async () => {
    const page = fakePage((sent) =>
      succeeded(sent, {
        ...PREVIEW,
        commandId: Reflect.get(
          new Object(payloadOf(sent).parameters),
          "commandId",
        ),
      }),
    );
    await Effect.runPromise(
      previewPullRequestMerge({
        expectedHeadRevision: PREVIEW.headRevision,
        mergeMethod: "squash",
        number: 12,
        repository: "example/app",
      }).pipe(
        Effect.provide(
          Layer.succeed(Connection, makeConnection(page.platform)),
        ),
      ),
    );
    const [first] = page.sent;
    expect(first).toBeDefined();
    if (!first) return;
    const payload = payloadOf(first);
    expect(payload.method).toBe("pr.merge.preview");
    expect(payload.parameters).toMatchObject({
      expectedHeadRevision: PREVIEW.headRevision,
      mergeMethod: "squash",
      number: 12,
      repository: "example/app",
    });
  });

  it("blocks expired merge confirmations with TestClock without sending pr.merge.confirm", async () => {
    const page = fakePage((sent) => succeeded(sent, CONFIRMED));
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse(PREVIEW.validUntil) + 1000);
        return yield* confirmMergeIfFresh(PREVIEW);
      }).pipe(
        Effect.provide(
          Layer.merge(
            TestClock.layer(),
            Layer.succeed(Connection, makeConnection(page.platform)),
          ),
        ),
      ),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit))
      expect(Cause.squash(exit.cause)).toMatchObject({
        code: "confirmation_expired",
      });
    expect(page.sent).toHaveLength(0);
  });

  it("retains pending merge on lost confirm reply and reconciles reusing exact commandId", async () => {
    const store = createPendingMergeStore();
    const key = "session_1:example/app#12";
    const notifications: number[] = [];
    const unsubscribe = store.subscribe(() => {
      notifications.push(store.snapshot().size);
    });
    const lost = await Effect.runPromiseExit(
      trackPendingMerge(
        Effect.fail({
          text: "The Node did not answer.",
          unanswered: true,
        }),
        { key, preview: PREVIEW, store },
      ),
    );
    expect(Exit.isFailure(lost)).toBe(true);
    expect(store.snapshot().has(key)).toBe(true);
    const saved = store.get(key);
    expect(saved?.commandId).toBe(PREVIEW.commandId);

    const page = fakePage((sent) =>
      succeeded(sent, { ...CONFIRMED, delivery: "duplicate" }),
    );
    const layer = Layer.succeed(Connection, makeConnection(page.platform));
    const reconciled = await Effect.runPromise(
      trackPendingMerge(confirmPullRequestMerge(saved ?? PREVIEW), {
        key,
        preview: saved ?? PREVIEW,
        store,
      }).pipe(Effect.provide(layer)),
    );
    unsubscribe();
    expect(mergeReceipt(reconciled)).toMatch(
      /^Already merged: pull request #12/u,
    );
    expect(store.snapshot().has(key)).toBe(false);
    expect(notifications).toEqual([1, 0]);
    expect(page.sent).toHaveLength(1);
    const [sent] = page.sent;
    expect(sent && payloadOf(sent)).toEqual(
      expect.objectContaining({
        method: "pr.merge.confirm",
        parameters: expect.objectContaining({
          commandId: PREVIEW.commandId,
          headRevision: PREVIEW.headRevision,
          inputDigest: PREVIEW.inputDigest,
          proof: PREVIEW.proof,
          validUntil: PREVIEW.validUntil,
        }),
      }),
    );

    // An answered refusal clears any pending entry instead of trapping recovery.
    store.set(key, PREVIEW);
    await Effect.runPromiseExit(
      trackPendingMerge(
        Effect.fail({ code: "storage_conflict", text: "Head moved." }),
        { key, preview: PREVIEW, store },
      ),
    );
    expect(store.snapshot().has(key)).toBe(false);
  });
});
