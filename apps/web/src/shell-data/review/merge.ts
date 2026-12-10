"use client";

import {
  createContext,
  use,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";

import type { LocalNodeCallResult } from "@maiaos/sdk";
import { Clock, Effect } from "effect";

import { type WriteFailure, writeNode } from "../../connection";
import {
  flowControls,
  flowStep,
  hasExpired,
  makeConfirmLatch,
  useCommand,
} from "../../host";
import {
  type MergeFlow,
  type MergeRequest,
  type MergeTarget,
  mergeTargetId,
} from "../../preview-shell/review";
import { formatExactInstant } from "../../preview-shell/settings";
import type { Review } from "../../preview-shell/skills";

export type MergePreview = LocalNodeCallResult<"pr.merge.preview">;
export type MergeResult = LocalNodeCallResult<"pr.merge.confirm">;

export type PendingMergeStore = {
  readonly delete: (key: string) => void;
  readonly get: (key: string) => MergePreview | undefined;
  readonly set: (key: string, preview: MergePreview) => void;
  readonly snapshot: () => ReadonlySet<string>;
  readonly subscribe: (listener: () => void) => () => void;
};

export const createPendingMergeStore = (): PendingMergeStore => {
  const entries = new Map<string, MergePreview>();
  const listeners = new Set<() => void>();
  let keys: ReadonlySet<string> = new Set();
  const emit = () => {
    keys = new Set(entries.keys());
    listeners.forEach((listener) => {
      listener();
    });
  };
  return {
    delete: (key) => {
      if (entries.delete(key)) emit();
    },
    get: (key) => entries.get(key),
    set: (key, preview) => {
      entries.set(key, preview);
      emit();
    },
    snapshot: () => keys,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

export const PENDING_MERGE_CONTEXT = createContext<
  PendingMergeStore | undefined
>(undefined);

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
  description: `Merge “${preview.title}” (${preview.base} ← ${preview.head} at ${preview.headRevision.slice(0, 7)}) using ${preview.mergeMethod}. Merge state: ${preview.mergeState}. Offer expires ${formatExactInstant(preview.validUntil)}. Nothing changes until you confirm.`,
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

export const trackPendingMerge = <TServices>(
  effect: Effect.Effect<MergeResult, WriteFailure, TServices>,
  entry: {
    readonly key: string;
    readonly preview: MergePreview;
    readonly store: PendingMergeStore;
  },
) =>
  effect.pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        entry.store.delete(entry.key);
      }),
    ),
    Effect.tapError((failure) =>
      Effect.sync(() => {
        if (failure.unanswered === true)
          entry.store.set(entry.key, entry.preview);
        else entry.store.delete(entry.key);
      }),
    ),
  );

const ignoreDone = () => {
  // Refreshed by the pane when the flow reaches done.
};

const WORDS = { receipt: mergeReceipt, review: mergeReview };

const flowInputOf = (
  store: PendingMergeStore,
  request: MergeRequest | undefined,
) => ({
  ...WORDS,
  confirm: (preview: MergePreview) =>
    trackPendingMerge(confirmMergeIfFresh(preview), {
      key: mergeTargetId({
        number: preview.number,
        repository: preview.repository,
        ...(request?.sessionId ? { sessionId: request.sessionId } : {}),
      }),
      preview,
      store,
    }),
  onDone: ignoreDone,
  preview: () =>
    request
      ? previewPullRequestMerge(request)
      : Effect.fail({ text: "Choose a pull request to merge." }),
});

const runReconcile = (
  target: MergeTarget,
  parts: {
    readonly confirm: ReturnType<typeof useCommand<MergeResult>>;
    readonly preview: ReturnType<typeof useCommand<MergePreview>>;
    readonly store: PendingMergeStore;
  },
) => {
  const key = mergeTargetId(target);
  const saved = parts.store.get(key);
  if (!saved) return;
  parts.preview.reset();
  parts.confirm.run(
    trackPendingMerge(confirmPullRequestMerge(saved), {
      key,
      preview: saved,
      store: parts.store,
    }),
    ignoreDone,
  );
};

const usePendingMergeStore = () => {
  const shared = use(PENDING_MERGE_CONTEXT);
  const local = useMemo(() => createPendingMergeStore(), []);
  const store = shared ?? local;
  const pending = useSyncExternalStore(
    store.subscribe,
    store.snapshot,
    store.snapshot,
  );
  return { pending, store };
};

const useMergeCommands = () => ({
  confirm: useCommand<MergeResult>(),
  preview: useCommand<MergePreview>(),
});

const useMergeCore = (
  store: PendingMergeStore,
  reconcile: (target: MergeTarget) => void,
  commands: ReturnType<typeof useMergeCommands>,
) => {
  const request = useRef<MergeRequest | undefined>(undefined);
  const latch = useRef(makeConfirmLatch());
  const controls = () =>
    flowControls(
      { ...commands, latch: latch.current },
      flowInputOf(store, request.current),
    );
  return {
    ask: (next: MergeRequest) => {
      if (store.get(mergeTargetId(next))) reconcile(next);
      else {
        request.current = next;
        controls().onAsk();
      }
    },
    onAsk: () => {
      controls().onAsk();
    },
    onCancel: commands.preview.reset,
    onConfirm: () => {
      controls().onConfirm();
    },
    state: flowStep(commands.preview.state, commands.confirm.state, WORDS),
  };
};

export const useLivePullRequestMerge = (): MergeFlow => {
  const { pending, store } = usePendingMergeStore();
  const commands = useMergeCommands();
  const reconcile = (target: MergeTarget) => {
    runReconcile(target, { ...commands, store });
  };
  return {
    ...useMergeCore(store, reconcile, commands),
    hasPending: (target) => pending.has(mergeTargetId(target)),
    reconcile,
  };
};
