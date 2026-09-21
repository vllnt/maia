import type { ErrorBoundaryProps, SuspenseFallbackProps } from "expo-router";
import { Stack } from "expo-router";

import { InteractionOwnerProvider } from "../features/interaction/interaction-owner";
import { WorkspaceScopeBoundary } from "../features/workspace/workspace-scope-boundary";
import { ApplicationShell } from "../ui/molecules/application-shell";
import { StatusPanel } from "../ui/molecules/status-panel";

export default function IndexRoute() {
  return (
    <ApplicationShell>
      <Stack.Screen options={{ title: "Maia voice session" }} />
      <InteractionOwnerProvider>
        <WorkspaceScopeBoundary />
      </InteractionOwnerProvider>
    </ApplicationShell>
  );
}

export function SuspenseFallback(_props: SuspenseFallbackProps) {
  return (
    <ApplicationShell>
      <StatusPanel
        body="Preparing the Maia client shell. Node and terminal readiness remain unchanged until their public SDK projections report otherwise."
        kind="loading"
        title="Preparing the workspace…"
      />
    </ApplicationShell>
  );
}

export function ErrorBoundary({ retry }: ErrorBoundaryProps) {
  return (
    <ApplicationShell>
      <StatusPanel
        actionLabel="Try again"
        body="The client shell could not render this route. No node or terminal operation is inferred to have failed or succeeded."
        kind="error"
        onAction={() => void retry()}
        title="Couldn’t display the workspace"
      />
    </ApplicationShell>
  );
}
