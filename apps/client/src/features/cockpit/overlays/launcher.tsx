import { useEffect, useMemo, useRef, useState } from "react";

import {
  type CockpitScope,
  type CommandAvailability,
  type LauncherResult,
  type PortfolioIndex,
  searchLauncher,
  type SessionRuntime,
} from "@maiaos/client-core/cockpit";
import { Text, View } from "@tamagui/core";

import type { InputFieldHandle } from "../../../ui/atoms";
import {
  InputField,
  InteractiveFrame,
  ScrollSurface,
  semanticLabelProps,
} from "../../../ui/atoms";

import { OverlayFrame } from "./overlay-frame";

const resultTitle = (result: LauncherResult): string =>
  result.kind === "command" && result.unavailable !== undefined
    ? `${result.title} (unavailable)`
    : result.title;

const resultKey = (result: LauncherResult): string => {
  if (result.kind === "command") return `command:${result.commandId}`;
  if (result.kind === "session") return `session:${result.sessionId}`;
  if (result.kind === "project") return `project:${result.projectId}`;
  return `workspace:${result.workspaceId}`;
};

function ResultRow({
  active,
  onChoose,
  result,
}: {
  readonly active: boolean;
  readonly onChoose: () => void;
  readonly result: LauncherResult;
}) {
  return (
    <InteractiveFrame
      label={`${resultTitle(result)}; ${result.detail}${active ? ", active" : ""}`}
      onPress={onChoose}
    >
      {() => (
        <View
          backgroundColor={active ? "$accent" : "transparent"}
          borderRadius="$control"
          justifyContent="center"
          minHeight="$row"
          paddingHorizontal="$space3"
          paddingVertical="$space1"
        >
          <Text
            color="$foreground"
            fontSize="$control"
            fontWeight="600"
            numberOfLines={1}
            textAlign="left"
          >
            {resultTitle(result)}
          </Text>
          <Text
            color="$mutedForeground"
            fontSize="$meta"
            numberOfLines={1}
            textAlign="left"
          >
            {result.detail}
          </Text>
        </View>
      )}
    </InteractiveFrame>
  );
}

function ResultCount({
  count,
  query,
}: {
  readonly count: number;
  readonly query: string;
}) {
  return (
    <Text
      aria-live="polite"
      color="$mutedForeground"
      fontSize="$meta"
      role="status"
    >
      {`${String(count)} ${count === 1 ? "result" : "results"}${query === "" ? "" : ` for “${query}”`}`}
    </Text>
  );
}

type KeyEvent = { readonly nativeEvent: { readonly key: string } };

/** One searchable launcher for scopes, Projects, Sessions and commands. */
export function Launcher({
  available,
  index,
  onChoose,
  onClose,
  runtimes,
  scope,
}: {
  readonly available: CommandAvailability;
  readonly index: PortfolioIndex;
  readonly onChoose: (result: LauncherResult) => void;
  readonly onClose: () => void;
  readonly runtimes: ReadonlyMap<string, SessionRuntime>;
  readonly scope: CockpitScope;
}) {
  const input = useRef<InputFieldHandle>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const results = useMemo(
    () => searchLauncher(index, scope, { available, input: query, runtimes }),
    [available, index, query, runtimes, scope],
  );
  useEffect(() => {
    input.current?.focus();
  }, []);
  const choose = (position: number) => {
    const result = results[position];
    if (result !== undefined) onChoose(result);
  };
  const handleKey = ({ nativeEvent: { key } }: KeyEvent) => {
    if (key === "ArrowDown")
      setActive((value) => Math.min(value + 1, results.length - 1));
    if (key === "ArrowUp") setActive((value) => Math.max(value - 1, 0));
    if (key === "Enter") choose(active);
  };
  return (
    <OverlayFrame label="Launcher" onClose={onClose}>
      <InputField
        {...semanticLabelProps(
          "Search Workspaces, Projects, Sessions and commands",
        )}
        inputRef={input}
        onChangeText={(text) => {
          setQuery(text);
          setActive(0);
        }}
        onKeyPress={handleKey}
        placeholder="Search, or > for commands"
        value={query}
      />
      <ResultCount count={results.length} query={query} />
      <ScrollSurface accessibilityLabel="Launcher results">
        {results.map((result, position) => (
          <ResultRow
            active={position === active}
            key={resultKey(result)}
            onChoose={() => {
              choose(position);
            }}
            result={result}
          />
        ))}
      </ScrollSurface>
    </OverlayFrame>
  );
}
