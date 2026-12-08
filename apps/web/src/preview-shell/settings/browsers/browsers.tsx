"use client";

import { cn } from "@vllnt/ui";

import { type BrowserRow, browserRow } from "./browser-view";

import { StatusChip } from "..";
import {
  ActionButton,
  Block,
  Item,
  ItemList,
  MEDIUM,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
  type WithParts,
} from "..";
const BrowserItem = ({
  onSignOut,
  row,
}: {
  /** This browser's own row signs out; the Node offers no way to end another's session. */
  readonly onSignOut?: () => void;
  readonly row: BrowserRow;
}) => (
  <Item className="flex flex-wrap items-center gap-x-3 gap-y-2">
    <div className="min-w-[12rem] flex-1">
      <p className={cn("truncate", ROW_TEXT, MEDIUM, PRIMARY)}>{row.name}</p>
      <p className={cn(META_TEXT, SECONDARY)}>{row.active}</p>
    </div>
    {row.current ? <StatusChip tone="off">This browser</StatusChip> : null}
    {onSignOut === undefined ? null : (
      <ActionButton label={`Sign out ${row.name}`} onClick={onSignOut}>
        Sign out
      </ActionButton>
    )}
  </Item>
);

/**
 * The browsers signed in to this Node, to read. This browser's row signs out
 * through the page's own confirmation, which ends the session at the Node.
 * The Node offers no way to end another browser's session (SP-R26), and
 * neither does the CLI, so the block says so.
 */
export const BrowsersBlock = ({
  data: { now, panelSessions },
  onSignOutThis,
}: {
  readonly data: WithParts<"panelSessions">;
  /** The row of this browser signs out through the page's own confirmation. */
  readonly onSignOutThis: () => void;
}) => (
  <Block count={panelSessions.length} title="Signed-in browsers">
    <ItemList>
      {panelSessions.map((session) => {
        const row = browserRow(session, now);
        return (
          <BrowserItem
            key={row.sessionId}
            {...(row.current ? { onSignOut: onSignOutThis } : {})}
            row={row}
          />
        );
      })}
    </ItemList>
    <p
      className={cn(
        "border-t border-[oklch(var(--shell-divider))] px-4 py-2.5",
        ROW_TEXT,
        MUTED,
      )}
    >
      To end another browser&apos;s session, sign out in that browser: this Node
      cannot end it from here yet.
    </p>
  </Block>
);
