import type {
  CockpitClient,
  CockpitState,
  PortfolioListPage,
} from "@maiaos/client-core/cockpit";
import { Text, View } from "@tamagui/core";
import type { RefObject } from "react";

import type { InputFieldHandle } from "../../ui/atoms";

import { keyboardSurface } from "./keyboard-port";
import { AttentionList, PortfolioControls, PortfolioList } from "./lists";
import { SessionDetail, type SessionDetailControls } from "./session";
import type { CockpitUiAction, CockpitUiState } from "./ui.model";

type Props = {
  readonly client: CockpitClient;
  readonly dispatch: (action: CockpitUiAction) => void;
  readonly filterRef: RefObject<InputFieldHandle | null>;
  readonly onControls: (controls?: SessionDetailControls) => void;
  readonly page?: PortfolioListPage;
  readonly state: CockpitState;
  readonly ui: CockpitUiState;
};

const scopeName = (state: CockpitState, ui: CockpitUiState) => {
  const { scope } = ui.list;
  if (scope.kind === "workspace")
    return state.index.workspaces.get(scope.workspaceId)?.name;
  if (scope.kind === "project")
    return state.index.projects.get(scope.projectId)?.name;
  return;
};

function Detail({
  client,
  dispatch,
  onControls,
  sessionId,
  state,
}: Omit<Props, "filterRef" | "ui"> & { readonly sessionId: string }) {
  const session = state.index.sessions.get(sessionId);
  const runtime = state.runtimes.get(sessionId);
  return (
    <SessionDetail
      client={client}
      composerSurface={keyboardSurface("composer")}
      key={sessionId}
      onBack={() => {
        dispatch({ type: "focus" });
      }}
      onControls={onControls}
      onStop={() => {
        dispatch({ overlay: { kind: "stop", sessionId }, type: "overlay" });
      }}
      projectName={
        state.index.projects.get(session?.projectId ?? "")?.name ?? "Session"
      }
      {...(runtime === undefined ? {} : { runtime })}
      sessionId={sessionId}
    />
  );
}

/** The focused Session, the attention list or the paged list of all Sessions. */
export function WorkBody(props: Props) {
  const { dispatch, filterRef, page, state, ui } = props;
  const open = (sessionId: string) => {
    dispatch({ sessionId, type: "focus" });
  };
  const selection =
    ui.selection.selectedId === undefined
      ? {}
      : { selectedId: ui.selection.selectedId };
  if (ui.focused !== undefined)
    return <Detail {...props} sessionId={ui.focused} />;
  if (ui.view === "attention")
    return state.attention.length === 0 ? (
      <Text color="$mutedForeground" padding="$space3" role="status">
        Nothing needs you right now. Failed, stalled, interrupted and
        approval-waiting Sessions appear here.
      </Text>
    ) : (
      <AttentionList
        focusRequest={ui.focusRequest}
        index={state.index}
        items={state.attention}
        onOpen={open}
        {...selection}
      />
    );
  const scope = scopeName(state, ui);
  return (
    <View flex={1} gap="$space2" minHeight={0}>
      {page === undefined ? undefined : (
        <PortfolioControls
          filterRef={filterRef}
          onClearScope={() => {
            dispatch({
              action: { scope: { kind: "all" }, type: "scope" },
              type: "list",
            });
          }}
          onFilter={(text) => {
            dispatch({ action: { text, type: "text" }, type: "list" });
          }}
          onPage={(target) => {
            dispatch({ action: { page: target, type: "page" }, type: "list" });
          }}
          page={page}
          text={ui.list.text}
          {...(scope === undefined ? {} : { scope })}
        />
      )}
      <PortfolioList
        focusRequest={ui.focusRequest}
        onOpen={open}
        rows={page?.rows ?? []}
        {...selection}
      />
    </View>
  );
}
