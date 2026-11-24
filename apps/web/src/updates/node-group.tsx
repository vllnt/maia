import { Heading } from "@vllnt/ui";

import type { RecordedNode } from "../updater";

import { Actions } from "./actions";
import { Available } from "./available";
import { Policy } from "./policy";
import { State } from "./state";
import { Version } from "./version";

/**
 * One Node the updater maintains: its name, then Version, Available, Policy,
 * State and Actions, top to bottom. Available and Policy hold their place
 * for operations the Node does not have yet and show no value.
 */
export const NodeGroup = ({
  node,
  onChanged,
}: {
  readonly node: RecordedNode;
  readonly onChanged: () => void;
}) => (
  <article
    aria-label={`Updates for ${node.name}`}
    className="space-y-3"
    data-node={node.name}
  >
    <Heading className="font-mono" level={3}>
      {node.name}
    </Heading>
    <Version node={node} />
    <Available />
    <Policy />
    <State record={node} />
    <Actions node={node} onChanged={onChanged} />
  </article>
);
