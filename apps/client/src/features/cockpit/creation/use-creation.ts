import { useEffect, useMemo, useState } from "react";

import {
  type CockpitClient,
  type CockpitError,
  type CreationDraft,
  type CreationOutcome,
  type CreationPreview,
  type ExecutorConnection,
  type ExecutorKind,
  listExecutorConnections,
  makeSessionCreation,
} from "@maiaos/client-core/cockpit";
import { Effect, Result } from "effect";

import { launchEffect, runEffectSync } from "../../../platform/runtime";

import type { CreationPhase } from "./phase";

export type CreationChoices = {
  readonly connections?: readonly ExecutorConnection[];
};

export type CreationDraftInput = Omit<
  CreationDraft,
  "projectId" | "workspaceId"
> & { readonly projectId?: string };

/**
 * The accounts that can run the chosen executor. Each answer carries the
 * executor it belongs to, so a late answer never fills a newer choice.
 */
function useChoices(client: CockpitClient, executor: ExecutorKind) {
  const [read, setRead] = useState<{
    readonly connections: readonly ExecutorConnection[];
    readonly executor: ExecutorKind;
  }>();
  useEffect(
    () =>
      launchEffect(Effect.result(listExecutorConnections(client, executor)), {
        onExit: (exit) => {
          if (exit._tag === "Success" && Result.isSuccess(exit.value))
            setRead({ connections: exit.value.success, executor });
        },
      }),
    [client, executor],
  );
  return read?.executor === executor ? { connections: read.connections } : {};
}

type Reporter = (outcomes: readonly CreationOutcome[]) => Effect.Effect<void>;
type Run = (
  report: Reporter,
) => Effect.Effect<readonly CreationOutcome[], CockpitError>;

/** Starts a batch and mirrors every per-item report into the phase. */
const execute = (
  setPhase: (phase: CreationPhase) => void,
  preview: CreationPreview,
  run: Run,
) => {
  const report: Reporter = (outcomes) =>
    Effect.sync(() => {
      setPhase({ kind: "running", outcomes, preview });
    });
  launchEffect(Effect.result(run(report)), {
    onExit: (exit) => {
      if (exit._tag !== "Success") return;
      const result = exit.value;
      setPhase(
        Result.isSuccess(result)
          ? { kind: "done", outcomes: result.success, preview }
          : { kind: "failed", message: result.failure.message },
      );
    },
  });
};

type Creation = Effect.Success<ReturnType<typeof makeSessionCreation>>;

/** Asks for the preview of the exact batch; nothing reaches the Node but reads. */
const requestPreview = (
  creation: Creation,
  draft: CreationDraft,
  setPhase: (phase: CreationPhase) => void,
) => {
  setPhase({ kind: "previewing" });
  launchEffect(Effect.result(creation.preview(draft)), {
    onExit: (exit) => {
      if (exit._tag !== "Success") return;
      const result = exit.value;
      setPhase(
        Result.isSuccess(result)
          ? { kind: "preview", preview: result.success }
          : { kind: "failed", message: result.failure.message },
      );
    },
  });
};

const actions = (
  creation: Creation,
  setPhase: (phase: CreationPhase) => void,
  draft: CreationDraftInput,
) => ({
  confirm: (confirmed: CreationPreview) => {
    execute(setPhase, confirmed, (report) =>
      creation.confirm(confirmed, confirmed, report),
    );
  },
  preview: () => {
    const { projectId } = draft;
    if (projectId !== undefined)
      requestPreview(creation, { ...draft, projectId }, setPhase);
  },
  reset: () => {
    setPhase({ kind: "draft" });
  },
  retry: (previewed: CreationPreview, outcomes: readonly CreationOutcome[]) => {
    execute(setPhase, previewed, (report) =>
      creation.retry(previewed, outcomes, report),
    );
  },
});

/**
 * Drives preview, one confirmation and per-item outcomes for single and
 * bulk creation. A person confirms the preview and nothing else; its
 * command IDs make a retry repeat the batch, never duplicate it.
 */
export function useCreation(client: CockpitClient, draft: CreationDraftInput) {
  const creation = useMemo(
    () => runEffectSync(makeSessionCreation(client)),
    [client],
  );
  const choices = useChoices(client, draft.executor);
  const [phase, setPhase] = useState<CreationPhase>({ kind: "draft" });
  return { ...actions(creation, setPhase, draft), choices, phase };
}
