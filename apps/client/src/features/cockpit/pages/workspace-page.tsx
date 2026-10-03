import { useCallback, useMemo } from "react";

import type { CockpitState } from "@maiaos/client-core/cockpit";
import type { AppRoute } from "@maiaos/client-core/navigation";
import { View } from "@tamagui/core";
import { useLocalSearchParams } from "expo-router";

import {
  CollectionPagination,
  InlineState,
  ListRow,
} from "../../../ui/molecules";
import { ListTemplate, StatGrid } from "../../shell";
import { CockpitPage } from "../frame";
import {
  gateFor,
  GROUP_TITLES,
  ListHeader,
  useFittedRows,
  useListQuery,
  usePaged,
  useRowFocus,
} from "../lists";
import { useCockpitContext, usePageKeys } from "../provider";

import {
  projectStatus,
  type ProjectSummary,
  summarizeProjects,
  workspaceTotals,
} from "./workspace-summary";

function ProjectRows({
  projects,
}: {
  readonly projects: readonly ProjectSummary[];
}) {
  const { navigation, ui } = useCockpitContext();
  const selected = ui.selection.selectedId;
  const register = useRowFocus({
    focusRequest: ui.focusRequest,
    ...(selected === undefined ? {} : { id: selected }),
  });
  return (
    <View gap="$space2" paddingVertical="$space1">
      {projects.map((project) => {
        const status = projectStatus(project);
        return (
          <ListRow
            focusRef={register(project.id)}
            key={project.id}
            label={`${project.name}, ${status.label}`}
            onPress={() => {
              navigation.go({ name: "project", projectId: project.id });
            }}
            selected={project.id === selected}
            status={status}
            title={project.name}
          />
        );
      })}
    </View>
  );
}

function WorkspaceBody({
  route,
  state,
  workspaceId,
}: {
  readonly route: AppRoute;
  readonly state: CockpitState;
  readonly workspaceId: string;
}) {
  const { navigation } = useCockpitContext();
  const query = useListQuery();
  const open = useCallback(
    (projectId: string) => {
      navigation.go({ name: "project", projectId });
    },
    [navigation],
  );
  const projects = useMemo(
    () => summarizeProjects(state, workspaceId),
    [state, workspaceId],
  );
  const fit = useFittedRows(1);
  const { nextPage, pageText, previousPage, rangeText, visible } = usePaged(
    projects,
    query,
    fit.rows,
  );
  const ids = useMemo(() => visible.map((project) => project.id), [visible]);
  usePageKeys({
    ids,
    ...(nextPage === undefined ? {} : { nextPage }),
    open,
    ...(previousPage === undefined ? {} : { previousPage }),
    route,
  });
  const totals = workspaceTotals(projects);
  return (
    <ListTemplate
      aside={
        <StatGrid
          items={[
            { label: "Sessions", primary: true, value: totals.sessions },
            {
              label: GROUP_TITLES.attention,
              primary: true,
              value: totals.attention,
            },
            { label: GROUP_TITLES.active, value: totals.running },
            { label: "Projects", value: projects.length },
          ]}
        />
      }
      balanced
    >
      <ListHeader count={projects.length} title="Projects" />
      <View flex={1} minHeight={0} onLayout={fit.handleLayout}>
        <ProjectRows projects={visible} />
        <CollectionPagination
          label="Projects pages"
          {...(nextPage === undefined ? {} : { onNext: nextPage })}
          {...(previousPage === undefined ? {} : { onPrevious: previousPage })}
          page={pageText}
          range={rangeText}
        />
      </View>
    </ListTemplate>
  );
}

/** `/w/[workspaceId]`: the Workspace's Projects with their Session counts. */
export function WorkspacePage() {
  const context = useCockpitContext();
  const { workspaceId: raw } = useLocalSearchParams<{ workspaceId: string }>();
  const workspaceId = typeof raw === "string" ? raw : "";
  const route = useMemo<AppRoute>(
    () => ({ name: "workspace", workspaceId }),
    [workspaceId],
  );
  const { state } = context;
  const workspace = state?.index.workspaces.get(workspaceId);
  const body =
    workspace === undefined ? (
      <InlineState text="This Workspace isn’t on this Node." />
    ) : state === undefined ? undefined : (
      <WorkspaceBody route={route} state={state} workspaceId={workspaceId} />
    );
  return (
    <CockpitPage
      route={route}
      scope={{ kind: "workspace", workspaceId }}
      showTitle={false}
      title={workspace?.name ?? "Workspace"}
    >
      {gateFor(context) ?? body}
    </CockpitPage>
  );
}
