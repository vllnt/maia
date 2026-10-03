import { useEffect, useMemo, useState } from "react";

import {
  type CockpitClient,
  type CockpitError,
  type CreationDraft,
  type CreationOutcome,
  type CreationPreview,
  detectExecutors,
  type ExecutorConnection,
  type ExecutorDetection,
  listCreationConnections,
  makeSessionCreation,
} from "@maiaos/client-core/cockpit";
import { Effect, Option, Result } from "effect";

import { launchEffect, runEffectSync } from "../../../platform/runtime";

import type { CreationPhase } from "./phase";

/** Every account and gateway on the Node, and its detected CLIs, once it answers. */
export type CreationChoices = {
  readonly connections?: readonly ExecutorConnection[];
  readonly detected?: readonly ExecutorDetection[];
};

export type CreationDraftInput = Omit<
  CreationDraft,
  "projectId" | "workspaceId"
> & { readonly projectId?: string };

/** Readiness and accounts belong to the same Node. Failed detection is unknown. */
const readChoices = (client: CockpitClient) =>
  Effect.all(
    {
      connections: listCreationConnections(client),
      detected: detectExecutors(client).pipe(
        Effect.option,
        Effect.map(Option.getOrElse(() => [])),
      ),
    },
    { concurrency: 2 },
  );

/** The cache belongs to the client whose choices it contains. */
function useChoices(client: CockpitClient): CreationChoices {
  const [read, setRead] = useState<{
    readonly choices: CreationChoices;
    readonly client: CockpitClient;
  }>();
  useEffect(
    () =>
      launchEffect(Effect.result(readChoices(client)), {
        onExit: (exit) => {
          if (exit._tag === "Success" && Result.isSuccess(exit.value))
            setRead({ choices: exit.value.success, client });
        },
      }),
    [client],
  );
  return read?.client === client ? read.choices : {};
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
  const choices = useChoices(client);
  const [phase, setPhase] = useState<CreationPhase>({ kind: "draft" });
  return { ...actions(creation, setPhase, draft), choices, phase };
}
