import { useMemo } from "react";

import type { AppRoute } from "@maiaos/client-core/navigation";
import type { NodeView } from "@maiaos/client-core/node-registry";
import { View } from "@tamagui/core";

import type { BadgeTone } from "../../../ui/atoms";
import { ListRow } from "../../../ui/molecules";
import { nodeStatusIndicatorModel, useNodeStatus } from "../../node-status";
import { ListTemplate } from "../../shell";
import { CockpitPage } from "../frame";
import { ListHeader } from "../lists";
import { useCockpitContext, usePageKeys } from "../provider";

const NODES: AppRoute = { name: "nodes" };

const HEALTH: Readonly<
  Record<
    NodeView["health"],
    { readonly label: string; readonly tone: BadgeTone }
  >
> = {
  offline: { label: "Offline", tone: "danger" },
  ready: { label: "Connected", tone: "positive" },
  stale: { label: "Not seen lately", tone: "warning" },
  unknown: { label: "Checking…", tone: "neutral" },
};

/** `/nodes`: every Node this client can reach, with its health. */
export function NodesPage() {
  const { nodes } = useCockpitContext();
  const local = nodeStatusIndicatorModel(useNodeStatus());
  const ids = useMemo(() => nodes.map((node) => node.nodeId), [nodes]);
  usePageKeys({ ids, route: NODES });
  return (
    <CockpitPage route={NODES} scope={{ kind: "all" }} title="Nodes">
      <ListTemplate>
        <ListHeader count={nodes.length} title="Nodes" />
        <View gap="$space2" padding="$space1" role="list">
          {nodes.map((node) => {
            const health = HEALTH[node.health];
            const detail =
              node.kind === "local" ? local.detail : (node.lastFailure ?? "");
            return (
              <ListRow
                detail={detail}
                glyph="server"
                key={node.nodeId}
                label={`${node.hostLabel}, ${health.label}`}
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
