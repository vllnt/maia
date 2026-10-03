import {
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  type ListQuery,
  MAX_QUERY_TEXT,
  parseListQuery,
} from "@maiaos/client-core/navigation";
import { Text, View } from "@tamagui/core";
import { Effect } from "effect";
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

/** "1 Session", "18 Sessions". */
const sessionCount = (count: number): string =>
  `${formatCount(count)} ${count === 1 ? "Session" : "Sessions"}`;

/** A list's title row: its name, its count and the New Session action. */
export function ListHeader({
  count,
  onNew,
  title,
}: {
  /** Absent where the page's statistics already give the total. */
  readonly count?: number;
  readonly onNew?: () => void;
  /** Absent where it would repeat the page title; the count then leads. */
  readonly title?: string;
}) {
  return (
    <View alignItems="center" flexDirection="row" gap="$space3">
      {title === undefined ? (
        <Text color="$mutedForeground" flex={1} fontSize="$meta">
          {count === undefined ? "" : sessionCount(count)}
        </Text>
      ) : (
        <Heading
          color="$foreground"
          flex={1}
          fontSize="$body"
          fontWeight="600"
          level={2}
          numberOfLines={1}
        >
          {title}
        </Heading>
      )}
      {count === undefined || title === undefined ? undefined : (
        <Text color="$mutedForeground" fontSize="$meta">
          {formatCount(count)}
        </Text>
      )}
      {onNew === undefined ? undefined : (
        <IconButton glyph="plus" label="New Session" onPress={onNew} />
      )}
    </View>
  );
}

/** The pause after the last key before the URL takes the search text. */
const SEARCH_SETTLE = "150 millis";

/**
 * The field owns the text while a person types; the URL takes it once
 * typing pauses, so a late URL echo never overwrites newer keys. A search
 * the URL changes by itself (back, forward) replaces the text.
 */
const useSearchText = (value: string, onSearch: (text: string) => void) => {
  const [text, setText] = useState(value);
  const [written, setWritten] = useState(value);
  if (value !== written && value !== text) {
    setWritten(value);
    setText(value);
  }
  const latest = useRef(onSearch);
  useEffect(() => {
    latest.current = onSearch;
  }, [onSearch]);
  useEffect(() => {
    if (text === written) return;
    return launchEffect(
      Effect.sleep(SEARCH_SETTLE).pipe(
        Effect.andThen(
          Effect.sync(() => {
            setWritten(text);
            latest.current(text);
          }),
        ),
      ),
    );
  }, [text, written]);
  return [text, setText] as const;
};

/** The search field over a list; typing replaces the URL's `q` in place. */
export function SearchField({
  filterRef,
  onSearch,
  value,
}: {
  readonly filterRef: RefObject<InputFieldHandle | null>;
  readonly onSearch: (text: string) => void;
  readonly value: string;
}) {
  const [text, setText] = useSearchText(value, onSearch);
  return (
    <InputField
      {...semanticLabelProps("Search Sessions")}
      inputRef={filterRef}
      maxLength={MAX_QUERY_TEXT}
      onChangeText={setText}
      placeholder="Search Sessions…"
      value={text}
    />
  );
}

/**
 * The one line under a list's search: the count of rows that match, or
 * that an unsearched list is empty. Nothing for a full, unsearched list.
 */
export function ListMeta({
  count,
  empty = "Nothing here.",
  query,
}: {
  readonly count: number;
  readonly empty?: string;
  readonly query: string;
}) {
  if (query === "" && count > 0) return null;
  let text = empty;
  if (query !== "")
    text =
      count === 0
        ? `No Sessions match “${query}”.`
        : `${formatCount(count)} match “${query}”`;
  return (
    <Text
      aria-live="polite"
      color="$mutedForeground"
      fontSize="$meta"
      id="list-search-status"
      role="status"
    >
      {text}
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
