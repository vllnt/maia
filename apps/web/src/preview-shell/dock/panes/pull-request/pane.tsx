"use client";

import { type KeyboardEvent, type ReactNode, useId, useRef } from "react";

import { TOUCH_TARGET } from "../../../../rows";
import type { PullRequestView } from "../..";
import { DIVIDER, FOCUS_RING, META_TEXT, PAD_X, PRIMARY } from "../styles";

import { MERGE, OpenOnGithubLink, PrHeader, SEC } from "./header";

import { mergeBlockerOf } from "..";

export const PR_TABS = [
  { id: "summary", label: "Summary" },
  { id: "timeline", label: "Timeline" },
  { id: "code", label: "Code" },
] as const;
export type PrTabId = (typeof PR_TABS)[number]["id"];

const IDS: readonly PrTabId[] = ["summary", "timeline", "code"];
export const nextPrTab = (
  current: PrTabId,
  key: string,
): PrTabId | undefined => {
  const index = IDS.indexOf(current);
  if (key === "Home") return IDS[0];
  if (key === "End") return IDS[2];
  if (key === "ArrowRight") return IDS[(index + 1) % 3];
  return key === "ArrowLeft" ? IDS[(index + 2) % 3] : undefined;
};

const C_TAB = `${FOCUS_RING} ${TOUCH_TARGET} inline-flex h-9 items-center justify-center border-b-2 px-2.5 text-[length:var(--shell-fs-row)]`;
const tabStyle = (on: boolean) =>
  on
    ? `${C_TAB} border-[oklch(var(--shell-text-primary))] font-[var(--shell-fw-semibold)] ${PRIMARY}`
    : `${C_TAB} border-transparent font-[var(--shell-fw-medium)] ${SEC} hover:text-[oklch(var(--shell-text-primary))]`;

export const PrTabs = ({
  active,
  children,
  onSelect,
}: {
  readonly active: PrTabId;
  readonly children: ReactNode;
  readonly onSelect: (tab: PrTabId) => void;
}) => {
  const baseId = useId();
  const buttons = useRef<Partial<Record<PrTabId, HTMLButtonElement | null>>>(
    {},
  );
  const panelId = `${baseId}-panel-${active}`;
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = nextPrTab(active, event.key);
    if (!next) return;
    event.preventDefault();
    onSelect(next);
    buttons.current[next]?.focus();
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        aria-label="Pull request sections"
        aria-orientation="horizontal"
        className={`${PAD_X} ${DIVIDER} flex shrink-0 items-center gap-x-1 border-b`}
        role="tablist"
      >
        {PR_TABS.map(({ id, label }) => (
          <button
            aria-controls={panelId}
            aria-selected={id === active}
            className={tabStyle(id === active)}
            id={`${baseId}-tab-${id}`}
            key={id}
            onClick={() => {
              onSelect(id);
            }}
            onKeyDown={handleKeyDown}
            ref={(node) => {
              buttons.current[id] = node;
            }}
            role="tab"
            tabIndex={id === active ? 0 : -1}
            type="button"
          >
            {label}
          </button>
        ))}
      </div>
      <div
        aria-labelledby={`${baseId}-tab-${active}`}
        className="min-h-0 flex-1"
        id={panelId}
        role="tabpanel"
      >
        {children}
      </div>
    </div>
  );
};

export const PullRequestPane = ({
  view,
}: {
  readonly view?: PullRequestView;
}) => {
  if (!view)
    return (
      <p className={`${META_TEXT} ${PAD_X} py-3`}>
        This Session has no linked pull request.
      </p>
    );
  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto">
      <PrHeader data={view} />
      <div className={`${PAD_X} space-y-2 py-3`}>
        <p className={`${META_TEXT} truncate font-mono`}>
          {view.base} ← {view.branch}
        </p>
        <p className={`${META_TEXT} ${MERGE[view.mergeable].tone}`}>
          {MERGE[view.mergeable].label}
        </p>
        <p className={META_TEXT}>{mergeBlockerOf(view)}</p>
        <OpenOnGithubLink url={view.url} />
      </div>
    </div>
  );
};
