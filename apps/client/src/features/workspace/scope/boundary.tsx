import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import type {
  WorkspaceScope,
  WorkspaceScopeService,
} from "@maiaos/client-core/workspace-scope";
import { Effect } from "effect";

import { browserErrorClipboardLayer } from "../../../platform/error-clipboard";
import { launchEffect, nextCompactId } from "../../../platform/runtime";
import { StatusPanel } from "../../../ui/molecules";
import { useSingleSessionClient, VoiceSessionCockpit } from "../../voice";
import { CoordinatorShell } from "../coordinator";

import {
  isCurrentWorkspaceScopeLoad,
  projectWorkspaceScopeFailure,
  type WorkspaceScopeBoundaryState,
  workspaceScopeErrorBody,
} from "./boundary-model";

type PendingSelection = {
  readonly projectId: string;
  readonly repositoryId: string;
  readonly scope: WorkspaceScope;
};

type SelectFocusInput = PendingSelection & {
  readonly generation: RefObject<number>;
  readonly reconcile: () => void;
  readonly service: WorkspaceScopeService;
  readonly setScope: (scope: WorkspaceScope) => void;
};

const selectWorkspaceFocus = (input: SelectFocusInput): void => {
  const expectedGeneration = input.generation.current + 1;
  input.generation.current = expectedGeneration;
  const current = () =>
    isCurrentWorkspaceScopeLoad(input.generation.current, expectedGeneration);
  launchEffect(
    nextCompactId("workspace_select").pipe(
      Effect.flatMap((commandId) =>
        input.service.select({
          commandId,
          expectedActiveContextRevision: input.scope.context.contextRevision,
          expectedActiveWorkspaceId: input.scope.workspace.id,
          expectedContextRevision: input.scope.context.contextRevision,
          expectedWorkspaceRevision: input.scope.workspace.revision,
          projectId: input.projectId,
          repositoryId: input.repositoryId,
          workspaceId: input.scope.workspace.id,
        }),
      ),
      Effect.matchCause({
        onFailure: () => {
          if (current()) input.reconcile();
        },
        onSuccess: (scope) => {
          if (current()) input.setScope(scope);
        },
      }),
    ),
  );
};

const useWorkspaceScopeBoundary = () => {
  const service = useSingleSessionClient().workspaceContext;
  const generation = useRef(0);
  const selectionInFlight = useRef(false);
  const [pendingSelection, setPendingSelection] = useState<PendingSelection>();
  const [state, setState] = useState<WorkspaceScopeBoundaryState>({
    kind: "loading",
  });
  const hydrate = useCallback(() => {
    const expectedGeneration = generation.current + 1;
    generation.current = expectedGeneration;
    selectionInFlight.current = false;
    setPendingSelection(undefined);
    setState({ kind: "loading" });
    launchEffect(
      service.refresh().pipe(
        Effect.match({
          onFailure: projectWorkspaceScopeFailure,
          onSuccess: (scope): WorkspaceScopeBoundaryState => ({
            kind: "ready",
            scope,
          }),
        }),
        Effect.tap((next) =>
          Effect.sync(() => {
            if (generation.current === expectedGeneration) setState(next);
          }),
        ),
      ),
    );
  }, [service]);

  useEffect(() => {
    const effectGeneration = generation.current + 1;
    generation.current = effectGeneration;
    void Promise.resolve().then(() => {
      if (isCurrentWorkspaceScopeLoad(generation.current, effectGeneration))
        hydrate();
    });
    return () => {
      generation.current += 1;
    };
  }, [hydrate]);

  useEffect(() => {
    if (pendingSelection === undefined) return;
    selectWorkspaceFocus({
      ...pendingSelection,
      generation,
      reconcile: hydrate,
      service,
      setScope: (scope) => {
        selectionInFlight.current = false;
        setPendingSelection(undefined);
        setState({ kind: "ready", scope });
      },
    });
  }, [hydrate, pendingSelection, service]);

  const select = useCallback(
    (projectId: string, repositoryId: string) => {
      if (state.kind !== "ready" || selectionInFlight.current) return;
      selectionInFlight.current = true;
      setPendingSelection({ projectId, repositoryId, scope: state.scope });
      setState({ kind: "loading" });
    },
    [state],
  );

  return { hydrate, select, state };
};

export function WorkspaceScopeBoundary() {
  const { hydrate, select, state } = useWorkspaceScopeBoundary();
  // The cockpit renders at once; the voice panel waits for the scope.
  if (state.kind === "loading")
    return (
      <CoordinatorShell>
        <StatusPanel
          body="Loading the server-authoritative Workspace context before voice starts."
          kind="loading"
          title="Loading Workspace context…"
        />
      </CoordinatorShell>
    );
  if (state.kind === "error")
    return (
      <CoordinatorShell>
        <StatusPanel
          actionLabel="Try again"
          body={[state.detail, workspaceScopeErrorBody]
            .filter(Boolean)
            .join("\n\n")}
          copyError={browserErrorClipboardLayer}
          kind="error"
          onAction={hydrate}
          title="Couldn’t load Workspace context"
        />
      </CoordinatorShell>
    );
  if (state.kind === "empty")
    return (
      <CoordinatorShell>
        <StatusPanel
          actionLabel="Check again"
          body="This Node has no active Workspace context yet. Open Get started in the Work panel to check its accounts, bring existing Claude Code and Codex sessions, register a Project and create your first Session. Voice stays off until a Workspace context exists."
          kind="empty"
          onAction={hydrate}
          title="Get started"
        />
      </CoordinatorShell>
    );
  if (state.kind === "unavailable")
    return (
      <CoordinatorShell>
        <VoiceSessionCockpit key="workspace-context-unavailable" />
      </CoordinatorShell>
    );
  return (
    <CoordinatorShell onSelectFocus={select} scope={state.scope}>
      <VoiceSessionCockpit
        key={state.scope.key}
        onSelectFocus={select}
        scope={state.scope}
      />
    </CoordinatorShell>
  );
}
