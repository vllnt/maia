import {
  Component,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
} from "react";

import {
  ActionProvider,
  type ComponentRegistry,
  type ComponentRenderProps,
  Renderer,
  StateProvider,
  VisibilityProvider,
} from "@json-render/react-native";
import type { PortfolioProject } from "@maiaos/client-core/portfolio";
import {
  makeProjectListView,
  type PresentationCatalogResult,
  type PresentationProjectListResult,
  presentationProjectListResultSchema,
} from "@maiaos/client-core/presentation";
import { Text, View } from "@tamagui/core";

import { Button } from "../../ui/atoms/button";

import { useCollection } from "./use-collection";

type Projection = {
  readonly fault: () => void;
  readonly page: PresentationProjectListResult;
  readonly select: (target: PortfolioProject) => void;
};
const ProjectionContext = createContext<Projection | undefined>(undefined);
class ProjectBoundary extends Component<
  { readonly children: ReactNode; readonly fault: () => void },
  { readonly failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    this.props.fault();
  }
  override render() {
    return this.state.failed ? (
      <Text role="status">Project list unavailable.</Text>
    ) : (
      this.props.children
    );
  }
}
function ProjectFrame({ children }: { readonly children?: ReactNode }) {
  const projection = useContext(ProjectionContext);
  if (!projection) throw new Error("Project projection unavailable.");
  const container = projection.page.resources.container;
  return (
    <View gap="$space2">
      <Text color="$foreground" fontSize="$bodySmall" fontWeight="600">
        {`${container.name} · ${container.id}`}
      </Text>
      {projection.page.resources.projects.length === 0 ? (
        <Text>No accessible Projects.</Text>
      ) : (
        children
      )}
    </View>
  );
}
function ProjectReference({
  element,
}: ComponentRenderProps<{ projectId: string; revision: string }>) {
  const projection = useContext(ProjectionContext);
  const resource = projection?.page.resources.projects.find(
    (item) =>
      item.id === element.props.projectId &&
      item.revision === element.props.revision,
  );
  if (!projection || !resource)
    throw new Error("Project reference unavailable.");
  const { container } = projection.page.resources;
  return (
    <Button
      onPress={() => {
        projection.select({
          containerId: container.id,
          containerRevision: container.revision,
          projectId: resource.id,
          projectRevision: resource.revision,
          ...(projection.page.membershipCursor === undefined
            ? {}
            : { membershipCursor: projection.page.membershipCursor }),
        });
      }}
      variant="ghost"
    >
      {`${resource.name} · ${resource.id}`}
    </Button>
  );
}
function ProjectGuard({ children }: { readonly children: ReactNode }) {
  const projection = useContext(ProjectionContext);
  if (!projection) return <Text role="status">Project list unavailable.</Text>;
  return <ProjectBoundary fault={projection.fault}>{children}</ProjectBoundary>;
}
export const projectRegistry = {
  ProjectList: ({ children }: ComponentRenderProps) => (
    <ProjectGuard>
      <ProjectFrame>{children}</ProjectFrame>
    </ProjectGuard>
  ),
  ProjectReference: (
    props: ComponentRenderProps<{ projectId: string; revision: string }>,
  ) => (
    <ProjectGuard>
      <ProjectReference {...props} />
    </ProjectGuard>
  ),
} satisfies Pick<
  ComponentRegistry,
  Extract<
    PresentationCatalogResult["components"][number],
    "ProjectList" | "ProjectReference"
  >
>;
function UnknownComponent() {
  const projection = useContext(ProjectionContext);
  useEffect(() => {
    projection?.fault();
  }, [projection]);
  return <Text role="status">Unsupported Project component.</Text>;
}
function ProjectProjection({
  fault,
  input,
  select,
}: {
  readonly fault: () => void;
  readonly input: unknown;
  readonly select: Projection["select"];
}) {
  const page = useMemo(
    () => presentationProjectListResultSchema.parse(input),
    [input],
  );
  const spec = useMemo(
    () => ({
      elements: Object.fromEntries(
        Object.entries(page.spec.elements).map(([key, element]) => [
          key,
          {
            children: [...element.children],
            props: { ...element.props },
            type: element.type,
          },
        ]),
      ),
      root: page.spec.root,
    }),
    [page],
  );
  const projection = useMemo(
    () => ({ fault, page, select }),
    [fault, page, select],
  );
  return (
    <ProjectionContext.Provider value={projection}>
      <StateProvider>
        <VisibilityProvider>
          <ActionProvider handlers={{}}>
            <Renderer
              fallback={UnknownComponent}
              includeStandard={false}
              registry={projectRegistry}
              spec={spec}
            />
          </ActionProvider>
        </VisibilityProvider>
      </StateProvider>
    </ProjectionContext.Provider>
  );
}
export function ProjectList({
  containerId,
  onSelect,
}: {
  readonly containerId: string;
  readonly onSelect: (target: PortfolioProject) => void;
}) {
  const make = useMemo(
    () => (emit: Parameters<typeof makeProjectListView>[1]) =>
      makeProjectListView(containerId, emit),
    [containerId],
  );
  const projects = useCollection(make);
  const state = projects.state;
  const handleRecover = projects.recover;
  if (state === undefined || state.status === "loading")
    return <Text role="status">Loading Projects…</Text>;
  if (state.status === "error")
    return (
      <View gap="$space2">
        <Text role="status" userSelect="text">
          Project list {state.reason ?? "unavailable"}. No execution focus
          changed.
        </Text>
        <Button onPress={handleRecover}>Retry Projects</Button>
      </View>
    );
  if (!state.page) return null;
  const cursor = state.page.resources.nextCursor;
  return (
    <ProjectBoundary fault={projects.fault} key={projects.epoch}>
      <ProjectProjection
        fault={projects.fault}
        input={state.page}
        select={(target) => {
          projects.select(
            { ...target, generation: state.generation },
            onSelect,
          );
        }}
      />
      {cursor === undefined ? undefined : (
        <Button
          onPress={() => {
            projects.load(cursor);
          }}
        >
          Next portfolio page
        </Button>
      )}
      <Button
        onPress={() => {
          projects.load();
        }}
        variant="ghost"
      >
        Refresh portfolio
      </Button>
    </ProjectBoundary>
  );
}
