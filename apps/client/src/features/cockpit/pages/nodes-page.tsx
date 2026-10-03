import { useMemo } from "react";

import type { AppRoute } from "@maiaos/client-core/navigation";
import { View } from "@tamagui/core";

import { ListRow } from "../../../ui/molecules";
import { ListTemplate } from "../../shell";
import { CockpitPage } from "../frame";
import { useCockpitContext, usePageKeys } from "../provider";

import { nodeHealth } from "./node-health";

const NODES: AppRoute = { name: "nodes" };

/** `/nodes`: every Node this client can reach, with its health. */
export function NodesPage() {
  const { nodes } = useCockpitContext();
  const ids = useMemo(() => nodes.map((node) => node.nodeId), [nodes]);
  usePageKeys({ ids, route: NODES });
  return (
    <CockpitPage route={NODES} title="Nodes">
      <ListTemplate>
        <View gap="$space2" paddingHorizontal="$space3" role="list">
          {nodes.map((node) => {
            const health = nodeHealth(node.health);
            const detail =
              node.kind === "local" ? "" : (node.lastFailure ?? "");
            return (
              <ListRow
                detail={detail}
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
