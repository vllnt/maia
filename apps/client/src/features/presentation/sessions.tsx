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
  makeSessionListView,
  type PresentationCatalogResult,
  type PresentationSessionListResult,
  presentationSessionListResultSchema,
  type SessionSelection,
  type SessionTarget,
  watchSessionList,
} from "@maiaos/client-core/presentation";
import { Text, View } from "@tamagui/core";

import { Badge } from "../../ui/atoms/badge";
import { Button } from "../../ui/atoms/button";

import { describeSessionRuntime } from "./session-runtime";
import { useCollection } from "./use-collection";

type Projection = {
  readonly fault: () => void;
  readonly page: PresentationSessionListResult;
  readonly select: (target: Omit<SessionSelection, "generation">) => void;
};
const ProjectionContext = createContext<Projection | undefined>(undefined);
class SessionBoundary extends Component<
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
      <Text role="status">Session list unavailable.</Text>
    ) : (
      this.props.children
    );
  }
}
function SessionFrame({ children }: { readonly children?: ReactNode }) {
  const projection = useContext(ProjectionContext);
  if (!projection) throw new Error("Session projection unavailable.");
  return (
    <View gap="$space2">
      <Text color="$foreground" fontSize="$bodySmall" fontWeight="600">
        {`Sessions · ${projection.page.target.projectId}`}
      </Text>
      {projection.page.resources.items.length === 0 ? (
        <Text>No accessible Sessions.</Text>
      ) : (
        children
      )}
    </View>
  );
}
/** Live runtime state from the Node projection, never from the spec. */
function SessionRuntimeSummary({ sessionId }: { readonly sessionId: string }) {
  const projection = useContext(ProjectionContext);
  const index =
    projection?.page.resources.items.findIndex(
      (item) => item.id === sessionId,
    ) ?? -1;
  const resource = projection?.page.resources.items[index];
  if (!projection || !resource) return null;
  const row = describeSessionRuntime(
    resource.state,
    projection.page.observations.items[index],
  );
  return (
    <View gap="$space1" paddingHorizontal="$space2">
      <View flexDirection="row" flexWrap="wrap" gap="$space1">
        <Badge tone={row.state.tone}>{row.state.label}</Badge>
        {row.runtime === undefined ? undefined : <Badge>{row.runtime}</Badge>}
        {row.health === undefined ? undefined : (
          <Badge tone={row.health.tone}>{row.health.label}</Badge>
        )}
      </View>
      <Text color="$mutedForeground" fontSize="$caption">
        {row.detail}
      </Text>
    </View>
  );
}
function SessionReference({
  element,
}: ComponentRenderProps<{ revision: string; sessionId: string }>) {
  const projection = useContext(ProjectionContext);
  const resource = projection?.page.resources.items.find(
    (item) =>
      item.id === element.props.sessionId &&
      item.revision === element.props.revision,
  );
  if (!projection || !resource)
    throw new Error("Session reference unavailable.");
  return (
    <View gap="$space1">
      <Button
        onPress={() => {
          projection.select({
            revision: resource.revision,
            sessionId: resource.id,
            target: { ...projection.page.target },
          });
        }}
        variant="ghost"
      >
        {resource.id}
      </Button>
      <SessionRuntimeSummary sessionId={resource.id} />
    </View>
  );
}
function SessionGuard({ children }: { readonly children: ReactNode }) {
  const projection = useContext(ProjectionContext);
  if (!projection) return <Text role="status">Session list unavailable.</Text>;
  return <SessionBoundary fault={projection.fault}>{children}</SessionBoundary>;
}
export const sessionRegistry = {
  SessionList: ({ children }: ComponentRenderProps) => (
    <SessionGuard>
      <SessionFrame>{children}</SessionFrame>
    </SessionGuard>
  ),
  SessionReference: (
    props: ComponentRenderProps<{ revision: string; sessionId: string }>,
  ) => (
    <SessionGuard>
      <SessionReference {...props} />
    </SessionGuard>
  ),
} satisfies Pick<
  ComponentRegistry,
  Extract<
    PresentationCatalogResult["components"][number],
    "SessionList" | "SessionReference"
  >
>;
function UnknownComponent() {
  const projection = useContext(ProjectionContext);
  useEffect(() => {
    projection?.fault();
  }, [projection]);
  return <Text role="status">Unsupported Session component.</Text>;
}
function SessionProjection({
  fault,
  input,
  select,
}: {
  readonly fault: () => void;
  readonly input: unknown;
  readonly select: Projection["select"];
}) {
  const page = useMemo(
    () => presentationSessionListResultSchema.parse(input),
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
              registry={sessionRegistry}
              spec={spec}
            />
          </ActionProvider>
        </VisibilityProvider>
      </StateProvider>
    </ProjectionContext.Provider>
  );
}
export function SessionList({
  onSelect,
  target,
}: {
  readonly onSelect: (target: SessionTarget) => void;
  readonly target: PortfolioProject;
}) {
  const make = useMemo(
    () => (emit: Parameters<typeof makeSessionListView>[1]) =>
      makeSessionListView(target, emit),
    [target],
  );
  const sessions = useCollection(make, watchSessionList);
  const state = sessions.state;
  const handleRecover = sessions.recover;
  if (
    state === undefined ||
    (state.status === "loading" && state.page === undefined)
  )
    return <Text role="status">Loading Sessions…</Text>;
  if (state.status === "error")
    return (
      <View gap="$space2">
        <Text role="status" userSelect="text">
          {state.reason === "scope_mismatch"
            ? "Project membership changed. Use Browse Workspaces to select the Project again. No execution focus changed."
            : `Session list ${state.reason ?? "unavailable"}. No execution focus changed.`}
        </Text>
        {state.reason === "scope_mismatch" ? undefined : (
          <Button onPress={handleRecover}>Retry Sessions</Button>
        )}
      </View>
    );
  if (!state.page) return null;
  const cursor = state.page.resources.nextCursor;
  return (
    <SessionBoundary fault={sessions.fault} key={sessions.epoch}>
      <SessionProjection
        fault={sessions.fault}
        input={state.page}
        select={(selection) => {
          sessions.select(
            { ...selection, generation: state.generation },
            onSelect,
          );
        }}
      />
      {cursor === undefined ? undefined : (
        <Button
          onPress={() => {
            sessions.load(cursor);
          }}
        >
          Next portfolio page
        </Button>
      )}
      <Button
        onPress={() => {
          sessions.load();
        }}
        variant="ghost"
      >
        Refresh portfolio
      </Button>
    </SessionBoundary>
  );
}
