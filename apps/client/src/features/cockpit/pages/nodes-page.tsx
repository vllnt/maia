import { useCallback, useMemo } from "react";

import { ALL_NODES } from "@maiaos/client-core/cockpit";
import type { AppRoute } from "@maiaos/client-core/navigation";
import type { NodeView } from "@maiaos/client-core/node-registry";
import { View } from "@tamagui/core";

import { Button } from "../../../ui/atoms";
import { ListRow } from "../../../ui/molecules";
import { ListTemplate } from "../../shell";
import { CockpitPage } from "../frame";
import { nodeHealth } from "../onboarding";
import { useCockpitContext, usePageKeys } from "../provider";

const NODES: AppRoute = { name: "nodes" };

/** Desktop never adds a Node itself; the CLI does (`maia node install`). */
export const ADD_NODE_HINT =
  "Add a Node from a terminal: maia node install <user@host> --release <maia-node.release.json> --node-runtime <node> --name <name>. It appears here within a minute.";

/** Why a Node is unreachable, in ssh's or the Node's words. */
const reasonOf = (node: NodeView): string =>
  node.health === "unreachable"
    ? `${node.address === undefined ? "" : `${node.address} · `}${node.lastFailure ?? "No reason given."}`
    : "";

function AddNode() {
  const { dispatch } = useCockpitContext();
  return (
    <Button
      onPress={() => {
        dispatch({ notice: ADD_NODE_HINT, type: "notice" });
      }}
      size="compact"
      variant="ghost"
    >
      Add a Node
    </Button>
  );
}

/**
 * `/nodes`: every Node this client knows, with its health and why one is
 * unreachable. With more than one Node, choosing one narrows every page to
 * its Sessions; All Nodes shows them side by side.
 */
export function NodesPage() {
  const { nodeFilter, nodes } = useCockpitContext();
  const { filter, onFilter, selectable } = nodeFilter;
  const choosable = nodes.length > 1;
  const ids = useMemo(
    () => [
      ...(choosable ? [ALL_NODES] : []),
      ...nodes.map((node) => node.nodeId),
    ],
    [choosable, nodes],
  );
  const open = useCallback(
    (id: string) => {
      if (id === ALL_NODES || (choosable && selectable.has(id))) onFilter(id);
    },
    [choosable, onFilter, selectable],
  );
  usePageKeys({ ids, open, route: NODES });
  return (
    <CockpitPage actions={<AddNode />} route={NODES} title="Nodes">
      <ListTemplate>
        <View gap="$space2" paddingHorizontal="$space3" role="list">
          {choosable ? (
            <ListRow
              glyph="layers"
              label={`All Nodes${filter === ALL_NODES ? ", shown" : ""}`}
              onPress={() => {
                onFilter(ALL_NODES);
              }}
              selected={filter === ALL_NODES}
              title="All Nodes"
            />
          ) : undefined}
          {nodes.map((node) => {
            const health = nodeHealth(node.health);
            const shown = filter === node.nodeId;
            const press =
              choosable && selectable.has(node.nodeId)
                ? {
                    onPress: () => {
                      onFilter(node.nodeId);
                    },
                  }
                : {};
            return (
              <ListRow
                detail={reasonOf(node)}
                key={node.nodeId}
                label={`${node.hostLabel}, ${health.label}${shown ? ", shown" : ""}`}
                {...press}
                selected={shown}
                status={health}
                title={node.hostLabel}
              />
            );
          })}
        </View>
      </ListTemplate>
    </CockpitPage>
  );
}
