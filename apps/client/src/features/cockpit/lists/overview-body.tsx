import type {
  CockpitOverview,
  OverviewGroupId,
} from "@maiaos/client-core/cockpit";
import { Text, View } from "@tamagui/core";
import type { RefObject } from "react";

import {
  Heading,
  IconButton,
  InputField,
  type InputFieldHandle,
  ScrollSurface,
  semanticLabelProps,
} from "../../../ui/atoms";
import { formatCount, StatCard } from "../../../ui/molecules";

import { OverviewSections } from "./overview";
import { GROUP_TITLES } from "./row-text";

type Props = {
  readonly filterRef: RefObject<InputFieldHandle | null>;
  readonly focusRequest: number;
  readonly onCommand: (command: "session.bulkCreate" | "session.new") => void;
  readonly onFilter: (text: string) => void;
  readonly onOpen: (sessionId: string) => void;
  readonly onShowGroup: (group: OverviewGroupId) => void;
  readonly overview: CockpitOverview;
  readonly scopeName?: string;
  readonly selectedId?: string;
  readonly text: string;
  /** Wide panels place the statistics beside the list. */
  readonly wide: boolean;
};

const totalOf = (overview: CockpitOverview, id: OverviewGroupId) =>
  overview.groups.find((group) => group.id === id)?.total ?? 0;

function Statistics({
  overview,
  wide,
}: {
  readonly overview: CockpitOverview;
  readonly wide: boolean;
}) {
  const attention = (
    <StatCard
      label={GROUP_TITLES.attention}
      size={wide ? "default" : "compact"}
      value={totalOf(overview, "attention")}
    />
  );
  const active = (
    <StatCard
      label={GROUP_TITLES.active}
      size={wide ? "default" : "compact"}
      value={totalOf(overview, "active")}
    />
  );
  if (!wide)
    return (
      <View flexDirection="row" gap="$space4">
        {active}
        {attention}
      </View>
    );
  return (
    <View gap="$space6" maxWidth={584} width="40%">
      <View flexDirection="row" gap="$space6">
        <StatCard label="Sessions" value={overview.total} />
        <StatCard
          label={GROUP_TITLES.settled}
          value={totalOf(overview, "settled")}
        />
      </View>
      <View flexDirection="row" gap="$space6">
        {active}
        {attention}
      </View>
    </View>
  );
}

function Toolbar({
  onCommand,
  overview,
}: Pick<Props, "onCommand" | "overview">) {
  return (
    <View alignItems="center" flexDirection="row" gap="$space2">
      <Heading
        color="$foreground"
        flex={1}
        fontSize="$body"
        fontWeight="600"
        level={3}
      >
        Sessions
      </Heading>
      <Text color="$mutedForeground" fontSize="$meta">
        {formatCount(overview.total)}
      </Text>
      <IconButton
        glyph="plus"
        label="New Session"
        onPress={() => {
          onCommand("session.new");
        }}
      />
      <IconButton
        glyph="listPlus"
        label="Create many"
        onPress={() => {
          onCommand("session.bulkCreate");
        }}
      />
    </View>
  );
}

const shownCount = (overview: CockpitOverview) =>
  overview.groups.reduce((sum, group) => sum + group.rows.length, 0);

/**
 * The cockpit's first view: the search field, the grouped Sessions and, on
 * wide panels, the group statistics beside them.
 */
export function OverviewBody(props: Props) {
  const {
    filterRef,
    focusRequest,
    onCommand,
    onFilter,
    onOpen,
    onShowGroup,
    overview,
    scopeName,
    selectedId,
    text,
    wide,
  } = props;
  const list = (
    <View flex={1} gap="$space3" maxWidth={944} minWidth={0}>
      <Toolbar onCommand={onCommand} overview={overview} />
      <View gap="$space2">
        <InputField
          {...semanticLabelProps("Filter Sessions")}
          inputRef={filterRef}
          onChangeText={onFilter}
          placeholder="Search Sessions… ( / )"
          value={text}
        />
        <Text color="$mutedForeground" fontSize="$meta" role="status">
          {`${scopeName ?? "All Workspaces"} · ${formatCount(shownCount(overview))} of ${formatCount(overview.total)} shown`}
        </Text>
      </View>
      <OverviewSections
        focusRequest={focusRequest}
        onOpen={onOpen}
        onShowGroup={onShowGroup}
        overview={overview}
        {...(selectedId === undefined ? {} : { selectedId })}
      />
    </View>
  );
  return (
    <ScrollSurface
      accessibilityLabel="Sessions overview"
      contentContainerStyle={{ flexGrow: 1 }}
      flex={1}
    >
      {wide ? (
        <View flexDirection="row" gap="$space6" padding="$space1">
          {list}
          <Statistics overview={overview} wide />
        </View>
      ) : (
        <View gap="$space4" padding="$space1">
          <Statistics overview={overview} wide={false} />
          {list}
        </View>
      )}
    </ScrollSurface>
  );
}
