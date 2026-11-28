import { cn } from "@vllnt/ui";

import {
  Block,
  Item,
  ItemList,
  MEDIUM,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
} from "../..";

import { holdersLines } from "./grants";

import { type Member, ROLE_LABEL, ROLE_SENTENCE, ROLES } from "..";

/** The roles of the Workspace: what each one means, and who holds it now. */
export const RoleList = ({
  members,
}: {
  readonly members: readonly Member[];
}) => (
  <Block count={ROLES.length} title="Roles">
    <ItemList>
      {ROLES.map((role) => (
        <Item key={role}>
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
            <p className={cn(ROW_TEXT, MEDIUM, PRIMARY)}>{ROLE_LABEL[role]}</p>
            <p className={cn(META_TEXT, MUTED)}>
              {holdersLines(role, members).join(", ")}
            </p>
          </div>
          <p className={cn(META_TEXT, SECONDARY)}>{ROLE_SENTENCE[role]}</p>
        </Item>
      ))}
    </ItemList>
  </Block>
);
