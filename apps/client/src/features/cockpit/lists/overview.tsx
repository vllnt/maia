import type {
  CockpitOverview,
  OverviewGroupId,
  OverviewRow,
} from "@maiaos/client-core/cockpit";
import { attentionLabel } from "@maiaos/client-core/cockpit";
import { View } from "@tamagui/core";

import { ListRow, ListSection } from "../../../ui/molecules";

import {
  attentionTone,
  GROUP_TITLES,
  stateGlyph,
  stateLabel,
  stateTone,
} from "./row-text";
import { useRowFocus } from "./session-rows";

/** The row's state word and tone: the attention reason, else its state. */
const rowStatus = (row: OverviewRow) =>
  row.reason === undefined
    ? { label: stateLabel(row.state), tone: stateTone(row.state) }
    : { label: attentionLabel(row.reason), tone: attentionTone(row.reason) };

/** The accessible name; attention rows keep the triage list's wording. */
const rowLabel = (row: OverviewRow, selected: boolean) =>
  `${row.reason === undefined ? row.state : attentionLabel(row.reason)}: ${row.projectName}, ${row.sessionId}${selected ? ", selected" : ""}`;

/**
 * The grouped overview: each group's first rows under a flat heading with
 * its total and an "All N" link to the whole group. Bounded, so unvirtualized.
 */
export function OverviewSections({
  focusRequest,
  onOpen,
  onShowGroup,
  overview,
  selectedId,
}: {
  readonly focusRequest: number;
  readonly onOpen: (sessionId: string) => void;
  readonly onShowGroup: (group: OverviewGroupId) => void;
  readonly overview: CockpitOverview;
  readonly selectedId?: string;
}) {
  const register = useRowFocus({
    focusRequest,
    ...(selectedId === undefined ? {} : { id: selectedId }),
  });
  return (
    <View gap="$space3">
      {overview.groups.map((group) => (
        <ListSection
          key={group.id}
          {...(group.total > group.rows.length
            ? {
                onShowAll: () => {
                  onShowGroup(group.id);
                },
              }
            : {})}
          title={GROUP_TITLES[group.id]}
          total={group.total}
        >
          {group.rows.map((row) => {
            const selected = row.sessionId === selectedId;
            return (
              <ListRow
                detail={row.sessionId}
                focusRef={register(row.sessionId)}
                glyph={
                  row.reason === undefined
                    ? stateGlyph(row.state)
                    : "circleAlert"
                }
                key={row.sessionId}
                label={rowLabel(row, selected)}
                onPress={() => {
                  onOpen(row.sessionId);
                }}
                selected={selected}
                status={rowStatus(row)}
                title={row.projectName}
              />
            );
          })}
        </ListSection>
      ))}
    </View>
  );
}
