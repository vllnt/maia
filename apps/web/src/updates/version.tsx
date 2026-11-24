import {
  DataList,
  DataListItem,
  DataListLabel,
  DataListValue,
} from "@vllnt/ui";

import { formatInstant, type RecordedNode } from "../updater";

import { Section } from "./section";

/**
 * The Node's version and when the updater reached it, as the updater recorded
 * them. The record carries no channel, so the page names none; the page
 * leaves out a field the Node did not give and never fills it in.
 */
export const Version = ({ node }: { readonly node: RecordedNode }) => (
  <Section title="Version">
    <DataList density="compact">
      <DataListItem>
        <DataListLabel>Version</DataListLabel>
        <DataListValue data-testid="version">
          {node.version ?? "Not recorded"}
        </DataListValue>
      </DataListItem>
      {node.reachedAt === undefined ? null : (
        <DataListItem>
          <DataListLabel>Reached</DataListLabel>
          <DataListValue>
            <time dateTime={node.reachedAt}>
              {formatInstant(node.reachedAt)}
            </time>
          </DataListValue>
        </DataListItem>
      )}
    </DataList>
  </Section>
);
