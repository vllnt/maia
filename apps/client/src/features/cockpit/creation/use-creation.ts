import { useEffect, useMemo, useState } from "react";

import {
  type CockpitClient,
  type CockpitError,
  type CreationDraft,
  type CreationOutcome,
  type CreationPreview,
  type ExecutionWorkspace,
  type ExecutorConnection,
  type ExecutorKind,
  listExecutionWorkspaces,
  listExecutorConnections,
  makeSessionCreation,
} from "@maiaos/client-core/cockpit";
import { Effect, Result } from "effect";

import { launchEffect, runEffectSync } from "../../../platform/runtime";

import type { CreationPhase } from "./phase";

export type CreationChoices = {
  readonly connections?: readonly ExecutorConnection[];
  readonly workspaces?: readonly ExecutionWorkspace[];
};

export type CreationDraftInput = Omit<
  CreationDraft,
  "projectId" | "workspaceId"
> & { readonly projectId?: string };

/** Reads what a Project and executor offer; a newer selection wins. */
function useChoices(
  client: CockpitClient,
  executor: ExecutorKind,
  projectId?: string,
) {
  const [choices, setChoices] = useState<CreationChoices>({});
  useEffect(() => {
    if (projectId === undefined) return;
    const read = Effect.result(
      Effect.all({
        connections: listExecutorConnections(client, executor),
        workspaces: listExecutionWorkspaces(client, projectId),
      }),
    );
    return launchEffect(read, {
      onExit: (exit) => {
        if (exit._tag === "Success")
          setChoices(Result.isSuccess(exit.value) ? exit.value.success : {});
      },
    });
  }, [client, executor, projectId]);
  return choices;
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
  target: { readonly draft: CreationDraftInput; readonly workspaceId?: string },
) => ({
  confirm: (confirmed: CreationPreview) => {
    execute(setPhase, confirmed, (report) =>
      creation.confirm(confirmed, confirmed, report),
    );
  },
  preview: () => {
    const { draft, workspaceId } = target;
    const { projectId } = draft;
    if (workspaceId !== undefined && projectId !== undefined)
      requestPreview(creation, { ...draft, projectId, workspaceId }, setPhase);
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
  const choices = useChoices(client, draft.executor, draft.projectId);
  const [phase, setPhase] = useState<CreationPhase>({ kind: "draft" });
  const workspaceId = choices.workspaces?.[0]?.id;
  const target = workspaceId === undefined ? { draft } : { draft, workspaceId };
  return {
    ...actions(creation, setPhase, target),
    choices,
    phase,
    workspaceId,
  };
}
