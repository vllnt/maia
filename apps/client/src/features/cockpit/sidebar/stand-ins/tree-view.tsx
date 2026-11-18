// stand-in for @vllnt/ui-native TreeView (D-226); replace, don't extend
import { type KeyboardEvent, useMemo } from "react";

import { getVariable, Text, useTheme, View } from "@tamagui/core";

import {
  Icon,
  InteractiveFrame,
  semanticLabelProps,
} from "../../../../ui/atoms";
import { icon, space } from "../../../../ui/theme";

import {
  keyAction,
  type TreeKeyAction,
  type TreeRowModel,
  type TreeViewNode,
  visibleRows,
} from "./tree-model";

export type TreeViewLabels = {
  readonly collapseNode: (label: string) => string;
  readonly expandNode: (label: string) => string;
  readonly region: string;
};

export type TreeViewProps = {
  readonly expandedIds: readonly string[];
  readonly labels: TreeViewLabels;
  readonly nodes: readonly TreeViewNode[];
  readonly onExpandedIdsChange: (ids: readonly string[]) => void;
  readonly onSelectedIdsChange: (ids: readonly string[]) => void;
  readonly selectedIds: readonly string[];
  readonly selectionMode?: "single";
};

type Handle = { readonly focus: () => void };

/**
 * The focus handle of each row's button. `register(id)` gives the same
 * callback every time, so a render never detaches and attaches a ref.
 */
const focusRegistry = () => {
  const handles = new Map<string, Handle>();
  const callbacks = new Map<string, (handle: Handle | null) => void>();
  return {
    focus: (id: string) => {
      handles.get(id)?.focus();
    },
    register: (id: string) => {
      const known = callbacks.get(id);
      if (known !== undefined) return known;
      const callback = (handle: Handle | null) => {
        if (handle === null) {
          handles.delete(id);
          callbacks.delete(id);
        } else handles.set(id, handle);
      };
      callbacks.set(id, callback);
      return callback;
    },
  };
};

const fill = { flex: 1, minWidth: 0 } as const;

const labelColor = (selected: boolean, disabled: boolean) => {
  if (selected) return "$accentForeground";
  return disabled ? "$mutedForeground" : "$foreground";
};

function Toggle({
  expanded,
  label,
  onToggle,
  selected,
}: {
  readonly expanded: boolean;
  readonly label: string;
  readonly onToggle: () => void;
  readonly selected: boolean;
}) {
  const theme = useTheme();
  return (
    <InteractiveFrame label={label} onPress={onToggle} role="button">
      {({ focused, hovered }) => (
        <View
          alignItems="center"
          backgroundColor={hovered ? "$hover" : "transparent"}
          borderColor={focused ? "$focusRing" : "transparent"}
          borderRadius="$control"
          borderWidth={2}
          height="$controlCompact"
          justifyContent="center"
          width="$controlCompact"
        >
          <Icon
            color={getVariable(
              selected ? theme.accentForeground : theme.mutedForeground,
            )}
            glyph={expanded ? "chevronDown" : "chevronRight"}
            size={icon.compact}
          />
        </View>
      )}
    </InteractiveFrame>
  );
}

function RowButton({
  node,
  onSelect,
  register,
  selected,
}: {
  readonly node: TreeViewNode;
  readonly onSelect: () => void;
  readonly register: (handle: Handle | null) => void;
  readonly selected: boolean;
}) {
  const disabled = node.disabled === true;
  return (
    <InteractiveFrame
      current={selected}
      disabled={disabled}
      focusRef={register}
      label={node.label}
      onPress={onSelect}
      role="button"
      style={fill}
    >
      {({ focused, hovered }) => (
        <View
          alignItems="flex-start"
          backgroundColor={hovered && !selected ? "$hover" : "transparent"}
          borderColor={focused ? "$focusRing" : "transparent"}
          borderRadius="$control"
          borderWidth={2}
          justifyContent="center"
          minHeight="$controlCompact"
          paddingHorizontal="$space2"
        >
          <Text
            color={labelColor(selected, disabled)}
            fontFamily="$body"
            fontSize="$control"
            fontWeight={selected ? "600" : "400"}
            numberOfLines={1}
            textAlign="left"
          >
            {node.label}
          </Text>
        </View>
      )}
    </InteractiveFrame>
  );
}

type TreeRowProps = {
  readonly expanded: boolean;
  readonly labels: TreeViewLabels;
  readonly onKeyDown: (event: KeyboardEvent) => void;
  readonly onSelect: () => void;
  readonly onToggle: () => void;
  readonly register: (handle: Handle | null) => void;
  readonly row: TreeRowModel;
  readonly selected: boolean;
};

function TreeRow({
  expanded,
  labels,
  onKeyDown,
  onSelect,
  onToggle,
  register,
  row: { level, node },
  selected,
}: TreeRowProps) {
  const expandable = (node.nodes?.length ?? 0) > 0;
  return (
    <View
      alignItems="center"
      aria-disabled={node.disabled === true}
      aria-expanded={expandable ? expanded : undefined}
      aria-level={level}
      aria-selected={selected}
      backgroundColor={selected ? "$accent" : "transparent"}
      borderRadius="$control"
      flexDirection="row"
      onKeyDown={onKeyDown}
      paddingLeft={(level - 1) * space.space4}
      role="treeitem"
    >
      {expandable ? (
        <Toggle
          expanded={expanded}
          label={
            expanded
              ? labels.collapseNode(node.label)
              : labels.expandNode(node.label)
          }
          onToggle={onToggle}
          selected={selected}
        />
      ) : (
        <View width="$controlCompact" />
      )}
      <RowButton
        node={node}
        onSelect={onSelect}
        register={register}
        selected={selected}
      />
      {node.icon === undefined ? undefined : (
        <View flexShrink={0} paddingRight="$space2">
          {node.icon}
        </View>
      )}
    </View>
  );
}

/**
 * A tree of expandable rows. The arrow keys move focus between the rows
 * that show, and Right and Left open and close a node.
 */
export function TreeView({
  expandedIds,
  labels,
  nodes,
  onExpandedIdsChange,
  onSelectedIdsChange,
  selectedIds,
}: TreeViewProps) {
  const registry = useMemo(() => focusRegistry(), []);
  const rows = visibleRows(nodes, expandedIds);
  const toggle = (id: string) => {
    onExpandedIdsChange(
      expandedIds.includes(id)
        ? expandedIds.filter((open) => open !== id)
        : [...expandedIds, id],
    );
  };
  const act = (action: TreeKeyAction) => {
    if (action.kind === "toggle") toggle(action.id);
    else registry.focus(action.id);
  };
  return (
    <View role="tree" {...semanticLabelProps(labels.region)}>
      {rows.map((row, position) => (
        <TreeRow
          expanded={expandedIds.includes(row.node.id)}
          key={row.node.id}
          labels={labels}
          onKeyDown={(event) => {
            const action = keyAction(
              { expandedIds, rows },
              position,
              event.key,
            );
            if (action === undefined) return;
            event.preventDefault();
            act(action);
          }}
          onSelect={() => {
            onSelectedIdsChange([row.node.id]);
          }}
          onToggle={() => {
            toggle(row.node.id);
          }}
          register={registry.register(row.node.id)}
          row={row}
          selected={selectedIds.includes(row.node.id)}
        />
      ))}
    </View>
  );
}
