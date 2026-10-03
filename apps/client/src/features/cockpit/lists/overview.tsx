import type {
  CockpitOverview,
  OverviewGroupId,
} from "@maiaos/client-core/cockpit";
import { View } from "@tamagui/core";

import { ListRow, ListSection } from "../../../ui/molecules";

import { useRowFocus } from "./row-focus";
import {
  GROUP_TITLES,
  overviewLabel,
  overviewStatus,
  rowGlyph,
} from "./row-text";
import { useRowText } from "./row-text-hook";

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
  const text = useRowText(
    overview.groups.flatMap((group) => group.rows),
    inProject,
    now,
  );
  return (
    <View gap="$space3" paddingBottom="$space4" paddingHorizontal="$space3">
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
                  detail={text.detail(row)}
                  focusRef={register(row.sessionId)}
                  glyph={rowGlyph(row)}
                  key={row.sessionId}
                  label={overviewLabel(row, selected)}
                  onPress={() => {
                    onOpen(row.sessionId);
                  }}
                  selected={selected}
                  status={overviewStatus(row)}
                  title={text.title(row)}
                />
              );
            })}
          </ListSection>
        ))}
    </View>
  );
}
