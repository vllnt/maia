import { Tabs, TabsContent, TabsList, TabsTrigger } from "@vllnt/ui";

import { Block, ItemList, TAB } from "../..";

import { MemberRow } from "./row";
import { type MemberAction, type MemberTab, rowsOf, tabOf } from "./view";

import type { Member, Team } from "..";

const TITLES: Readonly<Record<MemberTab, string>> = {
  agents: "Agents",
  people: "People",
};

/** People and Agents as two tabs of one list; the page owns which is open. */
export const MemberTabs = ({
  at,
  members,
  now,
  onAct,
  onTab,
  tab,
  teams,
  viewerId,
}: {
  readonly at: string;
  readonly members: readonly Member[];
  readonly now: number;
  readonly onAct: (action: MemberAction) => void;
  readonly onTab: (tab: MemberTab) => void;
  readonly tab: MemberTab;
  readonly teams: readonly Team[];
  readonly viewerId: string;
}) => (
  <Tabs
    className="space-y-3"
    onValueChange={(value) => {
      onTab(tabOf(value));
    }}
    value={tab}
  >
    <TabsList className="h-auto bg-transparent p-0">
      {(["people", "agents"] as const).map((value) => (
        <TabsTrigger className={TAB} key={value} value={value}>
          {TITLES[value]}
        </TabsTrigger>
      ))}
    </TabsList>
    {(["people", "agents"] as const).map((value) => (
      <TabsContent key={value} value={value}>
        <Block count={rowsOf(members, value).length} title={TITLES[value]}>
          <ItemList>
            {rowsOf(members, value).map((member) => (
              <MemberRow
                at={at}
                key={member.principal.id}
                member={member}
                members={members}
                now={now}
                onAct={onAct}
                teams={teams}
                viewerId={viewerId}
              />
            ))}
          </ItemList>
        </Block>
      </TabsContent>
    ))}
  </Tabs>
);
