import {
  DataList,
  DataListItem,
  DataListLabel,
  DataListValue,
} from "@vllnt/ui";

import { type Fact, formatInstant, type RecordedNode } from "../../updater";

import { FactItems, Section } from "./section";

/**
 * The Node's version and when the updater reached it, as the updater recorded
 * them, then what `node.update.check` adds: the channel, and the version the
 * connected Node runs. The page leaves out a field the Node did not give and
 * never fills it in. With no record, the check's lines stand alone.
 */
export const Version = ({
  facts,
  node,
}: {
  readonly facts: readonly Fact[];
  readonly node?: RecordedNode;
}) => (
  <Section title="Version">
    <DataList density="compact">
      {node === undefined ? null : (
        <DataListItem>
          <DataListLabel>Version</DataListLabel>
          <DataListValue data-testid="version">
            {node.version ?? "Not recorded"}
          </DataListValue>
        </DataListItem>
      )}
      {node?.reachedAt === undefined ? null : (
        <DataListItem>
          <DataListLabel>Reached</DataListLabel>
          <DataListValue>
            <time dateTime={node.reachedAt}>
              {formatInstant(node.reachedAt)}
            </time>
          </DataListValue>
        </DataListItem>
      )}
      <FactItems facts={facts} />
    </DataList>
  </Section>
);
