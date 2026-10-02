import type {
  CockpitClient,
  CockpitOverview,
  CockpitState,
  PortfolioListPage,
} from "@maiaos/client-core/cockpit";
import { Text, View } from "@tamagui/core";
import type { RefObject } from "react";

import type { InputFieldHandle } from "../../ui/atoms";

import { keyboardSurface } from "./keyboard-port";
import {
  AttentionList,
  GroupList,
  OverviewBody,
  PortfolioControls,
  PortfolioList,
  TaskDock,
} from "./lists";
import { type OnboardingControls, OnboardingPanel } from "./onboarding";
import { SessionDetail, type SessionDetailControls } from "./session";
import type { CockpitUiAction, CockpitUiState } from "./ui.model";
import type { NodeCockpit } from "./use-cockpit";
import { type NodeChoice, WorkHeader } from "./work-header";

type Props = {
  readonly attachFor: (sessionId: string) => NodeCockpit["attach"];
  /** The client of the Node that holds a Session. */
  readonly clientFor: (sessionId: string) => CockpitClient;
  /** Narrow panels condense the header. */
  readonly compact: boolean;
  readonly dispatch: (action: CockpitUiAction) => void;
  readonly filterRef: RefObject<InputFieldHandle | null>;
  readonly nodes: NodeChoice;
  readonly onboarding: OnboardingControls;
  readonly onControls: (controls?: SessionDetailControls) => void;
  readonly overview?: CockpitOverview;
  readonly page?: PortfolioListPage;
  readonly scopeName?: string;
  readonly state: CockpitState;
  readonly ui: CockpitUiState;
  readonly wide: boolean;
};

/** A polite live region for short command feedback. */
function Notice({ text }: { readonly text: string }) {
  return text === "" ? null : (
    <Text
      aria-live="polite"
      color="$mutedForeground"
      fontSize="$caption"
      role="status"
    >
      {text}
    </Text>
  );
}

function Detail({
  attachFor,
  clientFor,
  dispatch,
  onControls,
  sessionId,
  state,
  wide,
}: Pick<
  Props,
  "attachFor" | "clientFor" | "dispatch" | "onControls" | "state" | "wide"
> & {
  readonly sessionId: string;
}) {
  const session = state.index.sessions.get(sessionId);
  const attach = attachFor(sessionId);
  return (
    <SessionDetail
      {...(attach === undefined ? {} : { attach })}
      client={clientFor(sessionId)}
      composerSurface={keyboardSurface("composer")}
      key={sessionId}
      onBack={() => {
        dispatch({ type: "focus" });
      }}
      onControls={onControls}
      onLifecycle={(action) => {
        dispatch({
          overlay: { action, kind: "lifecycle", sessionId },
          type: "overlay",
        });
      }}
      projectName={
        state.index.projects.get(session?.projectId ?? "")?.name ?? "Session"
      }
      {...(session === undefined ? {} : { revision: session.revision })}
      sessionId={sessionId}
      wide={wide}
    />
  );
}

function AttentionView({ dispatch, state, ui }: Props) {
  if (state.attention.length === 0)
    return (
      <Text color="$mutedForeground" padding="$space3" role="status">
        Nothing needs you right now. Failed, stalled, interrupted and
        approval-waiting Sessions appear here.
      </Text>
    );
  return (
    <AttentionList
      focusRequest={ui.focusRequest}
      index={state.index}
      items={state.attention}
      onOpen={(sessionId) => {
        dispatch({ sessionId, type: "focus" });
      }}
      {...(ui.selection.selectedId === undefined
        ? {}
        : { selectedId: ui.selection.selectedId })}
    />
  );
}

function PortfolioView({ dispatch, filterRef, page, scopeName, ui }: Props) {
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
          {...(scopeName === undefined ? {} : { scope: scopeName })}
        />
      )}
      <PortfolioList
        focusRequest={ui.focusRequest}
        onOpen={(sessionId) => {
          dispatch({ sessionId, type: "focus" });
        }}
        rows={page?.rows ?? []}
        {...(ui.selection.selectedId === undefined
          ? {}
          : { selectedId: ui.selection.selectedId })}
      />
    </View>
  );
}

function GroupView({ dispatch, overview, ui }: Props) {
  const rows =
    overview?.groups.find((group) => group.id === ui.group)?.rows ?? [];
  return (
    <GroupList
      focusRequest={ui.focusRequest}
      onOpen={(sessionId) => {
        dispatch({ sessionId, type: "focus" });
      }}
      rows={rows}
      {...(ui.selection.selectedId === undefined
        ? {}
        : { selectedId: ui.selection.selectedId })}
    />
  );
}

/** First-run setup is for this computer's own Node. */
function OnboardingView({ dispatch, nodes, onboarding, state }: Props) {
  const node = nodes.views.find((view) => view.kind === "local");
  return (
    <OnboardingPanel
      cockpit={state}
      controls={onboarding}
      {...(node === undefined ? {} : { node })}
      onNewSession={() => {
        dispatch({ overlay: { kind: "new" }, type: "overlay" });
      }}
    />
  );
}

function ListViews(props: Props) {
  const { dispatch, filterRef, overview, scopeName, ui, wide } = props;
  if (ui.view === "onboarding") return <OnboardingView {...props} />;
  if (ui.view === "attention") return <AttentionView {...props} />;
  if (ui.view === "portfolio") return <PortfolioView {...props} />;
  if (ui.view === "group") return <GroupView {...props} />;
  if (overview === undefined) return null;
  return (
    <OverviewBody
      filterRef={filterRef}
      focusRequest={ui.focusRequest}
      onCommand={(command) => {
        dispatch({ command, ids: [], type: "command" });
      }}
      onFilter={(text) => {
        dispatch({ action: { text, type: "text" }, type: "list" });
      }}
      onOpen={(sessionId) => {
        dispatch({ sessionId, type: "focus" });
      }}
      onShowGroup={(group) => {
        dispatch({ group, type: "show-group" });
      }}
      overview={overview}
      {...(scopeName === undefined ? {} : { scopeName })}
      {...(ui.selection.selectedId === undefined
        ? {}
        : { selectedId: ui.selection.selectedId })}
      text={ui.list.text}
      wide={wide}
    />
  );
}

/**
 * The focused Session, or the header and one of the three list views above
 * the command dock that starts a New Session from a typed task.
 */
export function WorkBody(props: Props) {
  const { compact, dispatch, nodes, scopeName, state, ui } = props;
  if (ui.focused !== undefined)
    return (
      <View flex={1} gap="$space2" minHeight={0}>
        <Notice text={ui.notice ?? ""} />
        <Detail {...props} sessionId={ui.focused} />
      </View>
    );
  return (
    <View flex={1} gap="$space4" minHeight={0}>
      <WorkHeader
        compact={compact}
        dispatch={dispatch}
        nodes={nodes}
        state={state}
        view={ui.view}
        {...(ui.group === undefined ? {} : { group: ui.group })}
        {...(scopeName === undefined ? {} : { scopeName })}
      />
      <Notice text={ui.notice ?? ""} />
      <View flex={1} minHeight={0}>
        <ListViews {...props} />
      </View>
      <TaskDock
        onNewSession={(text) => {
          dispatch({
            overlay: { kind: "new", ...(text === "" ? {} : { text }) },
            type: "overlay",
          });
        }}
      />
    </View>
  );
}
