import { router, Stack } from "expo-router";

import { ApplicationShell } from "../ui/molecules/application-shell";
import { StatusPanel } from "../ui/molecules/status-panel";

export default function NotFoundRoute() {
  return (
    <ApplicationShell>
      <Stack.Screen options={{ title: "Page unavailable · Maia" }} />
      <StatusPanel
        actionLabel="Return to workspace"
        body="No client route matches this address. Nothing was sent to a Maia node or runtime."
        kind="empty"
        onAction={() => {
          router.replace("/");
        }}
        title="Page unavailable"
      />
    </ApplicationShell>
  );
}
