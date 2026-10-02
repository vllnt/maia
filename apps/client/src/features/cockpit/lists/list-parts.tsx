import { type ReactNode, type RefObject, useMemo } from "react";

import { type ListQuery, parseListQuery } from "@maiaos/client-core/navigation";
import { Text, View } from "@tamagui/core";
import { useLocalSearchParams } from "expo-router";

import { launchEffect } from "../../../platform/runtime";
import {
  Heading,
  IconButton,
  InputField,
  type InputFieldHandle,
  semanticLabelProps,
} from "../../../ui/atoms";
import { formatCount, InlineState } from "../../../ui/molecules";
import type { CockpitContextValue } from "../provider";

/** The list state in the URL, stable while its parameters stay the same. */
export const useListQuery = (): ListQuery => {
  const { page, q, state } = useLocalSearchParams<{
    page?: string;
    q?: string;
    state?: string;
  }>();
  return useMemo(
    () =>
      parseListQuery({
        ...(page === undefined ? {} : { page }),
        ...(q === undefined ? {} : { q }),
        ...(state === undefined ? {} : { state }),
      }),
    [page, q, state],
  );
};

/** A list's title row: its name, its count and the New Session action. */
export function ListHeader({
  count,
  onNew,
  title,
}: {
  readonly count: number;
  readonly onNew?: () => void;
  readonly title: string;
}) {
  return (
    <View alignItems="center" flexDirection="row" gap="$space3">
      <Heading
        color="$foreground"
        flexShrink={1}
        fontSize="$body"
        fontWeight="600"
        level={2}
        numberOfLines={1}
      >
        {title}
      </Heading>
      <Text color="$mutedForeground" flex={1} fontSize="$meta">
        {formatCount(count)}
      </Text>
      {onNew === undefined ? undefined : (
        <IconButton glyph="plus" label="New Session" onPress={onNew} />
      )}
    </View>
  );
}

/** The search field over a list; typing replaces the URL's `q` in place. */
export function SearchField({
  filterRef,
  onSearch,
  placeholder,
  value,
}: {
  readonly filterRef: RefObject<InputFieldHandle | null>;
  readonly onSearch: (text: string) => void;
  readonly placeholder: string;
  readonly value: string;
}) {
  return (
    <InputField
      {...semanticLabelProps(placeholder.replace("…", ""))}
      inputRef={filterRef}
      onChangeText={onSearch}
      placeholder={placeholder}
      value={value}
    />
  );
}

/** The one line an empty list shows: nothing yet, or nothing matches. */
export function ListMeta({
  empty = "Nothing here.",
  query,
}: {
  readonly empty?: string;
  readonly query: string;
}) {
  return (
    <Text color="$mutedForeground" fontSize="$meta" role="status">
      {query === "" ? empty : `No Sessions match “${query}”.`}
    </Text>
  );
}

/**
 * The page's state before the cockpit has data: loading, a failed first
 * read with one retry, or a client with no Node transport. Nothing once
 * the portfolio has loaded.
 */
export function gateFor({
  cockpit,
  platform,
  state,
}: Pick<CockpitContextValue, "cockpit" | "platform" | "state">):
  ReactNode | undefined {
  if (platform.availability === "unavailable")
    return (
      <InlineState text="Open Maia in the Desktop app to see your work." />
    );
  const empty =
    state === undefined ||
    (state.index.sessions.size === 0 && state.index.workspaces.size === 0);
  if (state === undefined || (state.status === "loading" && empty))
    return <InlineState busy text="Loading your work…" />;
  if (state.status === "error" && empty)
    return (
      <InlineState
        action={{
          label: "Try again",
          onPress: () => {
            if (cockpit !== undefined) launchEffect(cockpit.reload);
          },
        }}
        text="Couldn’t reach Maia."
      />
    );
  return undefined;
}
