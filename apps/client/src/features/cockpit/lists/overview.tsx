import type {
  CockpitOverview,
  OverviewGroupId,
} from "@maiaos/client-core/cockpit";
import { Text, View } from "@tamagui/core";

import { ListRow, ListSection } from "../../../ui/molecules";

import {
  GROUP_TITLES,
  overviewLabel,
  overviewStatus,
  stateGlyph,
} from "./row-text";
import { useRowFocus } from "./session-rows";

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
          {group.total === 0 ? (
            <Text color="$mutedForeground" fontSize="$meta">
              None
            </Text>
          ) : undefined}
          {group.rows.map((row) => {
            const selected = row.sessionId === selectedId;
            return (
              <ListRow
                detail={
                  row.node === undefined
                    ? row.sessionId
                    : `${row.node} · ${row.sessionId}`
                }
                focusRef={register(row.sessionId)}
                glyph={
                  row.reason === undefined
                    ? stateGlyph(row.state)
                    : "circleAlert"
                }
                key={row.sessionId}
                label={overviewLabel(row, selected)}
                onPress={() => {
                  onOpen(row.sessionId);
                }}
                selected={selected}
                status={overviewStatus(row)}
                title={row.projectName}
              />
            );
          })}
        </ListSection>
      ))}
    </View>
  );
}
