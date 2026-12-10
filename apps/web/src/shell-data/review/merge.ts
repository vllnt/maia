"use client";

import { useRef } from "react";

import type { LocalNodeCallResult } from "@maiaos/sdk";
import { Clock, Effect } from "effect";

import {
  type Connection,
  type WriteFailure,
  writeNode,
} from "../../connection";
import { hasExpired, useCommand, useFlow } from "../../host";
import type { ChangeFlow } from "../../preview-shell/node-flow";
import type { MergeRequest } from "../../preview-shell/review";
import { formatInstant } from "../../preview-shell/settings";
import type { FlowState, Review } from "../../preview-shell/skills";

export type MergePreview = LocalNodeCallResult<"pr.merge.preview">;
export type MergeResult = LocalNodeCallResult<"pr.merge.confirm">;

const targetId = (target: Pick<MergeRequest, "number" | "repository">) =>
  `${target.repository}#${String(target.number)}`;

export const previewPullRequestMerge = (request: MergeRequest) =>
  writeNode((client, { commandId, options }) =>
    client.call(
      "pr.merge.preview",
      {
        commandId,
        ...(request.expectedHeadRevision
          ? { expectedHeadRevision: request.expectedHeadRevision }
          : {}),
        ...(request.mergeMethod ? { mergeMethod: request.mergeMethod } : {}),
        number: request.number,
        repository: request.repository,
      },
      options,
    ),
  );

export const confirmPullRequestMerge = (preview: MergePreview) =>
  writeNode(
    (client, { commandId, options }) =>
      client.call(
        "pr.merge.confirm",
        {
          commandId,
          headRevision: preview.headRevision,
          inputDigest: preview.inputDigest,
          mergeMethod: preview.mergeMethod,
          number: preview.number,
          proof: preview.proof,
          repository: preview.repository,
          validUntil: preview.validUntil,
        },
        options,
      ),
    preview.commandId,
  );

export const confirmMergeIfFresh = (preview: MergePreview) =>
  Effect.gen(function* () {
    if (hasExpired(preview, yield* Clock.currentTimeMillis))
      return yield* Effect.fail<WriteFailure>({
        code: "confirmation_expired",
        text: "That merge preview expired. Preview the merge again before confirming.",
      });
    return yield* confirmPullRequestMerge(preview);
  });

export const mergeReview = (preview: MergePreview): Review => ({
  confirm: `Merge (${preview.mergeMethod})`,
  description: `Merge “${preview.title}” (${preview.base} ← ${preview.head} at ${preview.headRevision.slice(0, 7)}) using ${preview.mergeMethod}. Merge state: ${preview.mergeState}. Offer expires ${formatInstant(preview.validUntil)}. Nothing changes until you confirm.`,
  title: `Merge ${preview.repository}#${String(preview.number)}?`,
});

export const mergeReceipt = (
  result: Pick<
    MergeResult,
    "delivery" | "mergeMethod" | "mergeRevision" | "number" | "outcome"
  > & { readonly receipt: Pick<MergeResult["receipt"], "receiptId"> },
): string => {
  let lead = "Merged";
  if (result.delivery === "duplicate") lead = "Already merged";
  else if (result.outcome === "observed") lead = "Already merged externally";
  return `${lead}: pull request #${String(result.number)} (${result.mergeMethod}, ${result.mergeRevision.slice(0, 7)}). Receipt ${result.receipt.receiptId}.`;
};

const stepOf = (
  state: ReturnType<typeof useCommand<MergeResult>>["state"],
): FlowState | undefined => {
  if (state.status === "running") return { step: "confirming" };
  if (state.status === "done")
    return { step: "done", text: mergeReceipt(state.value) };
  if (state.status === "failed")
    return {
      ...(state.detail ? { detail: state.detail } : {}),
      step: "failed",
      text: state.text,
    };
  return undefined;
};

const trackPending = (
  effect: Effect.Effect<MergeResult, WriteFailure, Connection>,
  preview: MergePreview,
  pending: Map<string, MergePreview>,
) =>
  effect.pipe(
    Effect.tap(() => Effect.sync(() => pending.delete(targetId(preview)))),
    Effect.tapError((failure) =>
      Effect.sync(() => {
        if (failure.unanswered === true)
          pending.set(targetId(preview), preview);
        else pending.delete(targetId(preview));
      }),
    ),
  );

type AskState = {
  readonly onAsk: () => void;
  readonly pending: { readonly current: Map<string, MergePreview> };
  readonly reconcile: ReturnType<typeof useCommand<MergeResult>>;
  readonly request: { current?: MergeRequest };
};

const askMerge = (next: MergeRequest, state: AskState) => {
  state.request.current = next;
  const saved = state.pending.current.get(targetId(next));
  if (saved) {
    state.reconcile.run(
      trackPending(
        confirmPullRequestMerge(saved),
        saved,
        state.pending.current,
      ),
    );
    return;
  }
  state.reconcile.reset();
  state.onAsk();
};

const ignoreDone = () => {
  // Refreshed by the pane when the flow reaches done.
};

const previewFor = (request: { current?: MergeRequest }) =>
  request.current
    ? previewPullRequestMerge(request.current)
    : Effect.fail({ text: "Choose a pull request to merge." });

export const useLivePullRequestMerge = (): ChangeFlow<MergeRequest> => {
  const request = useRef<MergeRequest | undefined>(undefined);
  const pending = useRef(new Map<string, MergePreview>());
  const reconcile = useCommand<MergeResult>();
  const flow = useFlow({
    confirm: (preview) =>
      trackPending(confirmMergeIfFresh(preview), preview, pending.current),
    onDone: ignoreDone,
    preview: () => previewFor(request),
    receipt: mergeReceipt,
    review: mergeReview,
  });
  const state = { onAsk: flow.onAsk, pending, reconcile, request };
  return {
    ...flow,
    ask: (next) => {
      askMerge(next, state);
    },
    onCancel: () => {
      reconcile.reset();
      flow.onCancel();
    },
    state: stepOf(reconcile.state) ?? flow.state,
  };
};
