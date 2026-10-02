import { type ReactNode, useEffect, useRef } from "react";

import {
  type AttentionItem,
  attentionLabel,
  type OverviewRow,
  type PortfolioIndex,
  type PortfolioRow,
} from "@maiaos/client-core/cockpit";
import { View } from "@tamagui/core";
import type { FlatList } from "react-native";

import { VirtualList } from "../../../ui/atoms";
import { LIST_ROW_PITCH, ListRow } from "../../../ui/molecules";
import { space } from "../../../ui/theme";

import {
  attentionTone,
  onNode,
  overviewLabel,
  overviewStatus,
  rowDetail,
  stateGlyph,
  stateLabel,
  stateTone,
} from "./row-text";

/** A row's focus handle, so the keyboard can move real focus to it. */
export type RowHandle = { readonly focus: () => void };

/**
 * Keeps the selected row in view and, when `focusRequest` changes, moves
 * real keyboard focus to it (a roving focus), so a screen reader follows.
 */
export const useRowFocus = (selected: {
  readonly focusRequest: number;
  readonly id?: string;
}) => {
  const rows = useRef(new Map<string, RowHandle>());
  const { focusRequest, id } = selected;
  useEffect(() => {
    if (focusRequest > 0 && id !== undefined) rows.current.get(id)?.focus();
  }, [focusRequest, id]);
  const register = (rowId: string) => (handle: null | RowHandle) => {
    if (handle === null) rows.current.delete(rowId);
    else rows.current.set(rowId, handle);
  };
  return register;
};

const useSelectedRow = <TItem,>(
  items: readonly TItem[],
  selected: {
    readonly focusRequest: number;
    readonly id?: string;
    readonly index: number;
  },
) => {
  const list = useRef<FlatList<TItem>>(null);
  const { focusRequest, id, index } = selected;
  useEffect(() => {
    if (index >= 0 && index < items.length)
      list.current?.scrollToIndex({
        animated: false,
        index,
        viewPosition: 0.5,
      });
  }, [items.length, index]);
  const register = useRowFocus({
    focusRequest,
    ...(id === undefined ? {} : { id }),
  });
  return { list, register };
};

/** One fixed-pitch slot: the 48 px row and the 8 px gap below it. */
function Slot({ children }: { readonly children: ReactNode }) {
  return (
    <View height={LIST_ROW_PITCH} paddingBottom="$space2">
      {children}
    </View>
  );
}

/** Room for the rows' shadow and focus ring inside the scroll clip. */
const listPadding = {
  paddingBottom: space.space4,
  paddingHorizontal: space.space1,
  paddingTop: space.space1,
} as const;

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
      contentContainerStyle={listPadding}
      data={items}
      keyExtractor={(item) => item.sessionId}
      listRef={list}
      renderItem={({ item }) => {
        const project =
          index.projects.get(item.projectId)?.name ?? item.projectId;
        const reason = attentionLabel(item.reason);
        const selected = item.sessionId === selectedId;
        const node = index.sessionNodes?.get(item.sessionId)?.hostLabel;
        return (
          <Slot>
            <ListRow
              detail={`${node === undefined ? "" : `${node} · `}${item.sessionId} · updated ${item.updatedAt.slice(11, 19)}`}
              focusRef={register(item.sessionId)}
              glyph="circleAlert"
              label={`${reason}: ${project}, ${item.sessionId}${onNode(node)}${selected ? ", selected" : ""}`}
              onPress={() => {
                onOpen(item.sessionId);
              }}
              selected={selected}
              status={{ label: reason, tone: attentionTone(item.reason) }}
              title={project}
            />
          </Slot>
        );
      }}
      rowHeight={LIST_ROW_PITCH}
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
      contentContainerStyle={listPadding}
      data={rows}
      keyExtractor={(row) => row.sessionId}
      listRef={list}
      renderItem={({ item }) => {
        const selected = item.sessionId === selectedId;
        return (
          <Slot>
            <ListRow
              detail={rowDetail(item)}
              focusRef={register(item.sessionId)}
              glyph={stateGlyph(item.state)}
              label={`${item.state}: ${item.projectName}, ${item.sessionId}${onNode(item.node)}${selected ? ", selected" : ""}`}
              onPress={() => {
                onOpen(item.sessionId);
              }}
              selected={selected}
              status={{
                label: stateLabel(item.state),
                tone: stateTone(item.state),
              }}
              title={item.projectName}
            />
          </Slot>
        );
      }}
      rowHeight={LIST_ROW_PITCH}
    />
  );
}

/** One overview group listed whole, in the overview's order and wording. */
export function GroupList({
  focusRequest,
  onOpen,
  rows,
  selectedId,
}: {
  readonly focusRequest: number;
  readonly onOpen: (sessionId: string) => void;
  readonly rows: readonly OverviewRow[];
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
      contentContainerStyle={listPadding}
      data={rows}
      keyExtractor={(row) => row.sessionId}
      listRef={list}
      renderItem={({ item }) => {
        const selected = item.sessionId === selectedId;
        return (
          <Slot>
            <ListRow
              detail={rowDetail(item)}
              focusRef={register(item.sessionId)}
              glyph={
                item.reason === undefined
                  ? stateGlyph(item.state)
                  : "circleAlert"
              }
              label={overviewLabel(item, selected)}
              onPress={() => {
                onOpen(item.sessionId);
              }}
              selected={selected}
              status={overviewStatus(item)}
              title={item.projectName}
            />
          </Slot>
        );
      }}
      rowHeight={LIST_ROW_PITCH}
    />
  );
}
