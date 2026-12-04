"use client";

import { cn } from "@vllnt/ui";

import { EmptyState } from "../states";

import { hostText, passkeyHost, passkeyRow } from "./passkey-view";

import { StatusChip } from "..";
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
  type WithParts,
} from "..";
/** The CLI line that signs a browser in while passkeys cannot. */
export const SIGN_IN_LINE = "maia panel open";

/**
 * The person's passkeys on this Node, to read. The Node offers no way to add
 * or revoke one from a browser (SP-R26), and neither does the CLI, so the
 * block names the CLI line that signs a browser in instead.
 */
export const PasskeysBlock = ({
  data: { browserNodes, now, panelPasskeys },
}: {
  readonly data: WithParts<"browserNodes" | "panelPasskeys">;
}) => {
  const host = passkeyHost(browserNodes);
  return (
    <Block count={panelPasskeys.length} title="Passkeys">
      {panelPasskeys.length === 0 ? (
        <EmptyState title="No passkeys yet">{hostText(host)}.</EmptyState>
      ) : (
        <ItemList>
          {panelPasskeys.map((passkey) => {
            const row = passkeyRow(passkey, now);
            return (
              <Item
                className="flex flex-wrap items-center gap-x-3 gap-y-2"
                key={row.passkeyId}
              >
                <div className="min-w-[12rem] flex-1">
                  <p className={cn("truncate", ROW_TEXT, MEDIUM, PRIMARY)}>
                    {row.name}
                  </p>
                  <p className={cn(META_TEXT, SECONDARY)}>{row.detail}</p>
                </div>
                {row.thisDevice ? (
                  <StatusChip tone="off">This device</StatusChip>
                ) : null}
              </Item>
            );
          })}
        </ItemList>
      )}
      <p
        className={cn(
          "border-t border-[oklch(var(--shell-divider))] px-4 py-2.5 [overflow-wrap:anywhere]",
          META_TEXT,
          MUTED,
        )}
      >
        This Node cannot add or revoke a passkey from a browser yet, so a
        browser signs in with a sign-in link. Use the CLI:{" "}
        <code className="code-pill">{SIGN_IN_LINE}</code>
      </p>
    </Block>
  );
};
