import type { LocalNodeCallResult } from "@maiaos/sdk";

import {
  fields,
  type NodeResultPresenter,
} from "../../../command-line/emit/index.js";
import { LOCAL_NODE } from "../../../command-line/input/index.js";

export type Confirmed = LocalNodeCallResult<"session.spawn.confirm">;

export type Preview = LocalNodeCallResult<"session.spawn.preview">;

/**
 * What a spawn reports: the child, the Node that holds it and the parent it
 * answers to. `unreachable`: the parent's Node cannot read the child's Node,
 * so the parent takes no wakes from it.
 */
export type Spawned = {
  readonly delivery: Confirmed["delivery"];
  readonly executor?: string;
  readonly node: string;
  readonly parentNode?: string;
  readonly parentSessionId: string;
  readonly receiptId: string;
  readonly sessionId: string;
  readonly state: string;
  readonly unreachable?: true;
};

const grantText = ({
  hostAuthority,
  permission,
}: {
  readonly hostAuthority?: true;
  readonly permission?: string;
}): string =>
  hostAuthority === true
    ? `host authority${permission === undefined ? "" : `, ${permission}`}`
    : "sandbox";

/** What a person reads before confirming; the proof stays out of human text and in `--json`, for the confirmation. */
export const previewText = (preview: Preview, node: string): string =>
  fields([
    ["Parent", preview.parent.sessionId],
    ["Parent grant", grantText(preview.parent)],
    ["Harness", preview.executor],
    ["Connection", preview.connectionId],
    ["Node", node],
    ["Workspace", preview.workspaceId],
    ["Child grant", grantText(preview)],
    ["Command", preview.commandId],
    ["Valid until", preview.validUntil],
  ]);

/** The command that registers the child's Node on the parent's Node, so the parent's wakes can read it. */
const registerHint = ({ node, parentNode = LOCAL_NODE }: Spawned): string =>
  `maia ${parentNode === LOCAL_NODE ? "" : `--node ${parentNode} `}node register <host> --name ${node}`;

const spawnedText = (result: Spawned): string =>
  fields([
    ["Session", result.sessionId],
    ["Parent", result.parentSessionId],
    ["Harness", result.executor],
    ["Node", result.node],
    ["State", result.state],
    ["Receipt", result.receiptId],
    ["Delivery", result.delivery],
    [
      "Parent wake",
      result.unreachable === true
        ? `none, Node ${result.parentNode ?? LOCAL_NODE} cannot read Node ${result.node}; register it there: ${registerHint(result)}`
        : undefined,
    ],
  ]);

export const previewed = (
  node: string,
): NodeResultPresenter<
  Preview,
  { readonly command: "session.spawn.preview"; readonly result: Preview }
> => ({
  toResult: (value) => ({ command: "session.spawn.preview", result: value }),
  toText: ({ result }) => previewText(result, node),
});

export const confirmed: NodeResultPresenter<
  Spawned,
  { readonly command: "session.spawn.confirm"; readonly result: Spawned }
> = {
  toResult: (value) => ({ command: "session.spawn.confirm", result: value }),
  toText: ({ result }) => spawnedText(result),
};
