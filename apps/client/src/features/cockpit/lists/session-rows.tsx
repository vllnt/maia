import { useEffect, useRef } from "react";

import {
  type AttentionItem,
  attentionLabel,
  type PortfolioIndex,
  type PortfolioRow,
} from "@maiaos/client-core/cockpit";
import { Text, View } from "@tamagui/core";
import type { FlatList } from "react-native";

import { Badge, InteractiveFrame, VirtualList } from "../../../ui/atoms";

import {
  attentionTone,
  type BadgeTone,
  rowDetail,
  stateTone,
} from "./row-text";

export const ROW_HEIGHT = 64;

type RowProps = {
  readonly badge: { readonly label: string; readonly tone: BadgeTone };
  readonly detail: string;
  readonly focusRef: (handle: null | RowHandle) => void;
  readonly label: string;
  readonly onPress: () => void;
  readonly selected: boolean;
  readonly title: string;
};

function SessionRow({
  badge,
  detail,
  focusRef,
  label,
  onPress,
  selected,
  title,
}: RowProps) {
  return (
    <InteractiveFrame
      focusRef={focusRef}
      label={label}
      onPress={onPress}
      role="button"
    >
      {({ focused, pressed }) => (
        <View
          backgroundColor={selected || pressed ? "$accent" : "$background"}
          borderColor={
            focused ? "$focusRing" : selected ? "$foreground" : "$background"
          }
          borderLeftWidth={3}
          borderWidth={focused ? 2 : 0}
          gap="$space1"
          height={ROW_HEIGHT}
          justifyContent="center"
          paddingHorizontal="$space3"
        >
          <View
            alignItems="center"
            flexDirection="row"
            gap="$space2"
            minWidth={0}
          >
            <Badge tone={badge.tone}>{badge.label}</Badge>
            <Text
              color="$foreground"
              flex={1}
              fontSize="$bodySmall"
              fontWeight="600"
              numberOfLines={1}
            >
              {title}
            </Text>
          </View>
          <Text color="$mutedForeground" fontSize="$caption" numberOfLines={1}>
            {detail}
          </Text>
        </View>
      )}
    </InteractiveFrame>
  );
}

/** Keeps the selected row in view as the keyboard moves it. */
type RowHandle = { readonly focus: () => void };

/**
 * Keeps the selected row in view and, when `focusRequest` changes, moves
 * real keyboard focus to it (a roving focus), so a screen reader follows.
 */
const useSelectedRow = <TItem,>(
  items: readonly TItem[],
  selected: {
    readonly focusRequest: number;
    readonly id?: string;
    readonly index: number;
  },
) => {
  const list = useRef<FlatList<TItem>>(null);
  const rows = useRef(new Map<string, RowHandle>());
  const { focusRequest, id, index } = selected;
  useEffect(() => {
    if (index >= 0 && index < items.length)
      list.current?.scrollToIndex({
        animated: false,
        index,
        viewPosition: 0.5,
      });
  }, [items.length, index]);
  useEffect(() => {
    if (focusRequest > 0 && id !== undefined) rows.current.get(id)?.focus();
  }, [focusRequest, id]);
  const register = (rowId: string) => (handle: null | RowHandle) => {
    if (handle === null) rows.current.delete(rowId);
    else rows.current.set(rowId, handle);
  };
  return { list, register };
};

export function AttentionList({
  focusRequest,
  index,
  items,
  onOpen,
  selectedId,
}: {
  readonly focusRequest: number;
  readonly index: PortfolioIndex;
  readonly items: readonly AttentionItem[];
  readonly onOpen: (sessionId: string) => void;
  readonly selectedId?: string;
}) {
  const selectedIndex = items.findIndex(
    (item) => item.sessionId === selectedId,
  );
  const { list, register } = useSelectedRow(items, {
    focusRequest,
    index: selectedIndex,
    ...(selectedId === undefined ? {} : { id: selectedId }),
  });
  return (
    <VirtualList
      data={items}
      keyExtractor={(item) => item.sessionId}
      listRef={list}
      renderItem={({ item }) => {
        const project =
          index.projects.get(item.projectId)?.name ?? item.projectId;
        const reason = attentionLabel(item.reason);
        const selected = item.sessionId === selectedId;
        return (
          <SessionRow
            badge={{ label: reason, tone: attentionTone(item.reason) }}
            detail={`${item.sessionId} · updated ${item.updatedAt.slice(11, 19)}`}
            focusRef={register(item.sessionId)}
            label={`${reason}: ${project}, ${item.sessionId}${selected ? ", selected" : ""}`}
            onPress={() => {
              onOpen(item.sessionId);
            }}
            selected={selected}
            title={project}
          />
        );
      }}
      rowHeight={ROW_HEIGHT}
    />
  );
}

export function PortfolioList({
  focusRequest,
  onOpen,
  rows,
  selectedId,
}: {
  readonly focusRequest: number;
  readonly onOpen: (sessionId: string) => void;
  readonly rows: readonly PortfolioRow[];
  readonly selectedId?: string;
}) {
  const selectedIndex = rows.findIndex((row) => row.sessionId === selectedId);
  const { list, register } = useSelectedRow(rows, {
    focusRequest,
    index: selectedIndex,
    ...(selectedId === undefined ? {} : { id: selectedId }),
  });
  return (
    <VirtualList
      data={rows}
      keyExtractor={(row) => row.sessionId}
      listRef={list}
      renderItem={({ item }) => {
        const selected = item.sessionId === selectedId;
        const detail = rowDetail(item);
        return (
          <SessionRow
            badge={{ label: item.state, tone: stateTone(item.state) }}
            detail={detail}
            focusRef={register(item.sessionId)}
            label={`${item.state}: ${item.projectName}, ${item.sessionId}${selected ? ", selected" : ""}`}
            onPress={() => {
              onOpen(item.sessionId);
            }}
            selected={selected}
            title={item.projectName}
          />
        );
      }}
      rowHeight={ROW_HEIGHT}
    />
  );
}
