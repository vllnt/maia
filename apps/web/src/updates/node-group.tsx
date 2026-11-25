import { Heading } from "@vllnt/ui";

import type { RecordedNode, ReleaseDisplay } from "../updater";

import { Actions } from "./actions";
import { Available } from "./available";
import { Policy } from "./policy";
import { State } from "./state";
import { Version } from "./version";

/**
 * One Node the updater maintains: its name, then Version, Available, Policy,
 * State and Actions, top to bottom. `release` is what the check and the
 * policy reads give the record.
 */
export const NodeGroup = ({
  node,
  onChanged,
  release,
}: {
  readonly node: RecordedNode;
  readonly onChanged: () => void;
  readonly release: ReleaseDisplay;
}) => (
  <article
    aria-label={`Updates for ${node.name}`}
    className="space-y-3"
    data-node={node.name}
  >
    <Heading className="font-mono" level={3}>
      {node.name}
    </Heading>
    <Version facts={release.version} node={node} />
    <Available display={release.available} />
    <Policy display={release.policy} onChanged={onChanged} />
    <State record={node} />
    <Actions node={node} onChanged={onChanged} />
  </article>
);
