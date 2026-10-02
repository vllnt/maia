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
import type {
  PresentationCatalogResult,
  PresentationDirectoryResult,
} from "@maiaos/client-core/presentation";
import { Text, View } from "@tamagui/core";

import { Button } from "../../ui/atoms";

import { admitDirectory } from "./spec";
import { useDirectory } from "./use-directory";

type Projection = {
  readonly fault: () => void;
  readonly page: PresentationDirectoryResult;
  readonly select: (id: string, revision: string) => void;
};
const ProjectionContext = createContext<Projection | undefined>(undefined);
class ComponentBoundary extends Component<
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
      <Text role="status">Workspace directory unavailable.</Text>
    ) : (
      this.props.children
    );
  }
}
function DirectoryFrame({ children }: { readonly children?: ReactNode }) {
  const projection = useContext(ProjectionContext);
  if (!projection) throw new Error("Directory projection unavailable.");
  return (
    <View gap="$space2">
      <Text color="$foreground" fontSize="$bodySmall" fontWeight="600">
        Workspaces
      </Text>
      {projection.page.resources.items.length === 0 ? (
        <Text color="$mutedForeground" fontSize="$caption">
          No Workspaces yet. Open Get started in the Work panel to register or
          import Projects.
        </Text>
      ) : (
        children
      )}
    </View>
  );
}
function Reference({
  element,
}: ComponentRenderProps<{ containerId: string; revision: string }>) {
  const projection = useContext(ProjectionContext);
  const resource = projection?.page.resources.items.find(
    (item) =>
      item.id === element.props.containerId &&
      item.revision === element.props.revision,
  );
  if (!projection || !resource)
    throw new Error("Directory reference unavailable.");
  return (
    <Button
      onPress={() => {
        projection.select(resource.id, resource.revision);
      }}
      variant="ghost"
    >
      {`${resource.name} · ${resource.id}`}
    </Button>
  );
}
function Guard({ children }: { readonly children: ReactNode }) {
  const projection = useContext(ProjectionContext);
  if (!projection)
    return <Text role="status">Workspace directory unavailable.</Text>;
  return (
    <ComponentBoundary fault={projection.fault}>{children}</ComponentBoundary>
  );
}
const directoryRegistry = {
  WorkspaceDirectory: ({ children }: ComponentRenderProps) => (
    <Guard>
      <DirectoryFrame>{children}</DirectoryFrame>
    </Guard>
  ),
  WorkspaceReference: (
    props: ComponentRenderProps<{ containerId: string; revision: string }>,
  ) => (
    <Guard>
      <Reference {...props} />
    </Guard>
  ),
} satisfies Pick<
  ComponentRegistry,
  Extract<
    PresentationCatalogResult["components"][number],
    "WorkspaceDirectory" | "WorkspaceReference"
  >
>;
function UnknownComponent() {
  const projection = useContext(ProjectionContext);
  useEffect(() => {
    projection?.fault();
  }, [projection]);
  return <Text role="status">Unsupported directory component.</Text>;
}
function DirectoryProjection({
  fault,
  input,
  select,
}: {
  readonly fault: () => void;
  readonly input: unknown;
  readonly select: Projection["select"];
}) {
  const { page, spec } = useMemo(() => admitDirectory(input), [input]);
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
              registry={directoryRegistry}
              spec={spec}
            />
          </ActionProvider>
        </VisibilityProvider>
      </StateProvider>
    </ProjectionContext.Provider>
  );
}
type DirectoryController = ReturnType<typeof useDirectory>;
function DirectoryPaging({
  directory,
}: {
  readonly directory: DirectoryController;
}) {
  const cursor = directory.state?.page?.resources.nextCursor;
  return (
    <>
      {cursor === undefined ? undefined : (
        <Button
          onPress={() => {
            directory.load(cursor);
          }}
        >
          Next portfolio page
        </Button>
      )}
      <Button
        onPress={() => {
          directory.load();
        }}
        variant="ghost"
      >
        Refresh portfolio
      </Button>
    </>
  );
}
function ReadyDirectory({
  directory,
  onSelect,
}: {
  readonly directory: DirectoryController;
  readonly onSelect: (id: string) => void;
}) {
  const state = directory.state;
  if (state?.status !== "ready" || !state.page) return null;
  return (
    <ComponentBoundary fault={directory.fault} key={directory.epoch}>
      <DirectoryProjection
        fault={directory.fault}
        input={state.page}
        select={(id, revision) => {
          directory.select(
            { containerId: id, generation: state.generation, revision },
            onSelect,
          );
        }}
      />
      <DirectoryPaging directory={directory} />
    </ComponentBoundary>
  );
}
export function WorkspaceDirectory({
  onSelect,
}: {
  readonly onSelect: (id: string) => void;
}) {
  const directory = useDirectory();
  const state = directory.state;
  const handleRecover = directory.recover;
  if (state === undefined || state.status === "loading")
    return <Text role="status">Loading Workspaces…</Text>;
  if (state.status === "error")
    return (
      <View gap="$space2">
        <Text role="status" userSelect="text">
          Workspace directory {state.reason ?? "unavailable"}. No execution
          focus changed.
        </Text>
        <Button onPress={handleRecover}>Retry directory</Button>
      </View>
    );
  return <ReadyDirectory directory={directory} onSelect={onSelect} />;
}
