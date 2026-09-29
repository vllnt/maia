import { useEffect, useMemo, useState } from "react";

import { Text, View } from "@tamagui/core";
import { Effect, Fiber } from "effect";

import { createPlatformPortfolioService } from "../../platform/platform-portfolio";
import { Button } from "../../ui/atoms/button";
import { InteractiveFrame } from "../../ui/atoms/interactive-frame";
import { useOwnedInteractions } from "../interaction/interaction-owner";
import { InteractionPanel } from "../interaction/interaction-panel";
import { ProjectList, SessionList, WorkspaceDirectory } from "../presentation";

import {
  loadPortfolioPage,
  type PortfolioPage,
  type PortfolioSelection,
} from "./portfolio-page";

const usePortfolio = (selection: PortfolioSelection) => {
  const service = useMemo(() => createPlatformPortfolioService(), []);
  const [state, setState] = useState<{
    readonly error?: string;
    readonly owner: PortfolioSelection;
    readonly page?: PortfolioPage;
  }>();
  useEffect(() => {
    if (selection.kind !== "session") return;
    let current = true;
    const fiber = Effect.runFork(
      loadPortfolioPage(service, selection).pipe(
        Effect.match({
          onFailure: (error) => {
            if (current) setState({ error: error.message, owner: selection });
          },
          onSuccess: (page) => {
            if (current) setState({ owner: selection, page });
          },
        }),
      ),
    );
    return () => {
      current = false;
      Effect.runFork(Fiber.interrupt(fiber));
    };
  }, [service, selection]);
  return state?.owner === selection ? state : undefined;
};
function PageRows({
  onSelect,
  page,
}: {
  readonly onSelect: (selection: PortfolioSelection) => void;
  readonly page: PortfolioPage;
}) {
  return (
    <View gap="$space2">
      <Text
        color="$foreground"
        fontSize="$bodySmall"
        fontWeight="600"
        userSelect="text"
      >
        {page.title}
      </Text>
      {page.rows.length === 0 && page.details === undefined ? (
        <Text>No accessible items on this page.</Text>
      ) : undefined}
      {page.rows.map((row) => (
        <InteractiveFrame
          key={row.id}
          label={row.label}
          onPress={() => {
            onSelect(row.selection);
          }}
        >
          {({ focused, pressed }) => (
            <View
              backgroundColor={pressed ? "$accent" : "$controlQuiet"}
              borderColor={focused ? "$focusRing" : "$controlQuiet"}
              borderRadius="$md"
              borderWidth={1}
              justifyContent="center"
              minHeight="$controlDefault"
              minWidth={0}
              padding="$space2"
            >
              <Text color="$foreground" fontSize="$bodySmall">
                {row.label}
              </Text>
            </View>
          )}
        </InteractiveFrame>
      ))}
      {page.details?.map((detail) => (
        <Text
          color="$mutedForeground"
          fontSize="$caption"
          key={detail}
          userSelect="text"
        >
          {detail}
        </Text>
      ))}
      {page.next === undefined ? undefined : (
        <Button
          onPress={() => {
            if (page.next !== undefined) onSelect(page.next);
          }}
        >
          Next portfolio page
        </Button>
      )}
    </View>
  );
}
function AuthoredPage({
  onSelect,
  selection,
}: {
  readonly onSelect: (selection: PortfolioSelection) => void;
  readonly selection: Exclude<PortfolioSelection, { kind: "session" }>;
}) {
  if (selection.kind === "containers")
    return (
      <WorkspaceDirectory
        onSelect={(containerId) => {
          onSelect({ containerId, kind: "projects" });
        }}
      />
    );
  if (selection.kind === "projects")
    return (
      <ProjectList
        containerId={selection.containerId}
        onSelect={(target) => {
          onSelect({ kind: "sessions", target });
        }}
      />
    );
  return (
    <SessionList
      onSelect={(target) => {
        onSelect({ kind: "session", ...target });
      }}
      target={selection.target}
    />
  );
}
/** Local browsing is independent of the conversation owner. */
export function PortfolioBrowser() {
  const interactionOwner = useOwnedInteractions();
  const [directoryKey, setDirectoryKey] = useState(0);
  const [selection, setSelection] = useState<PortfolioSelection>({
    kind: "containers",
  });
  const visible = usePortfolio(selection);
  return (
    <>
      <View gap="$space2" padding="$space2">
        <Text color="$mutedForeground" fontSize="$caption">
          Read-only portfolio. Browsing leaves conversation, voice and execution
          focus unchanged. Coordinator conversations are not available here.
        </Text>
        <Button
          onPress={() => {
            setDirectoryKey((value) => value + 1);
            setSelection({ kind: "containers" });
          }}
          variant="ghost"
        >
          Browse Workspaces
        </Button>
        {selection.kind === "session" ? (
          visible === undefined ? (
            <Text role="status">Loading portfolio…</Text>
          ) : undefined
        ) : (
          <AuthoredPage
            key={directoryKey}
            onSelect={setSelection}
            selection={selection}
          />
        )}
        {visible?.error === undefined ? undefined : (
          <Text role="status" userSelect="text">
            {visible.error}
          </Text>
        )}
        {visible?.page === undefined ? undefined : (
          <PageRows onSelect={setSelection} page={visible.page} />
        )}
        {selection.kind === "session" ? (
          <Button
            onPress={() => {
              setSelection({ ...selection });
            }}
            variant="ghost"
          >
            Refresh portfolio
          </Button>
        ) : undefined}
      </View>
      {visible?.page?.interactionTarget === undefined ? undefined : (
        <InteractionPanel
          key={JSON.stringify(visible.page.interactionTarget)}
          owner={interactionOwner}
          target={visible.page.interactionTarget}
        />
      )}
    </>
  );
}
