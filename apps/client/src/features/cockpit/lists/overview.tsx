import type {
  CockpitOverview,
  OverviewGroupId,
} from "@maiaos/client-core/cockpit";
import { View } from "@tamagui/core";

import { ListRow, ListSection } from "../../../ui/molecules";

import { useRowFocus } from "./row-focus";
import { GROUP_TITLES, overviewLabel, overviewStatus } from "./row-text";
import { rowDetail, rowTitle } from "./row-title";

/**
 * The grouped overview: each group's first rows under a flat heading with
 * its total and an "All N" link to the whole group. Empty groups hide.
 */
export function OverviewSections({
  focusRequest,
  inProject,
  now,
  onOpen,
  onShowGroup,
  overview,
  selectedId,
}: {
  readonly focusRequest: number;
  /** Inside one Project, rows name their executor instead. */
  readonly inProject: boolean;
  /** The Node's last observation time, for each row's age. */
  readonly now?: string;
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
      {overview.groups
        .filter((group) => group.total > 0)
        .map((group) => (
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
                  detail={rowDetail(row, inProject, now)}
                  focusRef={register(row.sessionId)}
                  key={row.sessionId}
                  label={overviewLabel(row, selected)}
                  onPress={() => {
                    onOpen(row.sessionId);
                  }}
                  selected={selected}
                  status={overviewStatus(row)}
                  title={rowTitle(row, inProject)}
                />
              );
            })}
          </ListSection>
        ))}
    </View>
  );
}
