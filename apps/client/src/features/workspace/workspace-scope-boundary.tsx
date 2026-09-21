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

import { browserErrorClipboardLayer } from "../../platform/error-clipboard";
import { StatusPanel } from "../../ui/molecules/status-panel";
import { useSingleSessionClient } from "../voice/single-session-client-provider";
import { VoiceSessionCockpit } from "../voice/voice-session-cockpit";

import { CoordinatorShell } from "./coordinator-shell";
import {
  isCurrentWorkspaceScopeLoad,
  projectWorkspaceScopeFailure,
  type WorkspaceScopeBoundaryState,
  workspaceScopeErrorBody,
} from "./workspace-scope-boundary-model";

let commandSequence = 0;

const nextSelectionCommandId = (): string => {
  commandSequence = (commandSequence + 1) % 1_000_000_000;
  const random = globalThis.crypto?.randomUUID?.().replaceAll("-", "");
  return `workspace_select_${random ?? `${Date.now().toString(36)}_${String(commandSequence)}`}`;
};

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
  void Effect.runPromise(
    input.service.select({
      commandId: nextSelectionCommandId(),
      expectedActiveContextRevision: input.scope.context.contextRevision,
      expectedActiveWorkspaceId: input.scope.workspace.id,
      expectedContextRevision: input.scope.context.contextRevision,
      expectedWorkspaceRevision: input.scope.workspace.revision,
      projectId: input.projectId,
      repositoryId: input.repositoryId,
      workspaceId: input.scope.workspace.id,
    }),
  ).then(
    (scope) => {
      if (
        isCurrentWorkspaceScopeLoad(
          input.generation.current,
          expectedGeneration,
        )
      )
        input.setScope(scope);
    },
    () => {
      if (
        isCurrentWorkspaceScopeLoad(
          input.generation.current,
          expectedGeneration,
        )
      )
        input.reconcile();
    },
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
    void Effect.runPromise(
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
  if (state.kind === "loading")
    return (
      <StatusPanel
        body="Loading the server-authoritative Workspace context before voice starts."
        kind="loading"
        title="Loading Workspace context…"
      />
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
