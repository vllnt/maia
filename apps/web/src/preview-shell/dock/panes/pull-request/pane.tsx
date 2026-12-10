"use client";

import {
  type KeyboardEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import { Effect, type Layer } from "effect";
import { Check, Copy, Ellipsis, ExternalLink } from "lucide-react";

import {
  browserClipboard,
  type Clipboard,
  copyText,
} from "../../../../clipboard";
import { TOUCH_TARGET } from "../../../../rows";
import type { PullRequestView } from "../..";
import {
  DIVIDER,
  FOCUS_RING,
  META_TEXT,
  MUTED,
  PAD_X,
  PRIMARY,
  STATUS_TONE,
} from "../styles";

import { mergeBlockerOf, webLinkOf } from "..";

const SEC = "text-[oklch(var(--shell-text-secondary))]";
export const STATE = {
  closed: { label: "Closed", tone: STATUS_TONE.failed },
  draft: { label: "Draft", tone: SEC },
  merged: { label: "Merged", tone: STATUS_TONE.running },
  open: { label: "Open", tone: STATUS_TONE.passed },
} as const;
export const MERGE = {
  conflicting: {
    label: "Conflicts with the base branch",
    tone: STATUS_TONE.failed,
  },
  mergeable: {
    label: "No conflicts with the base branch",
    tone: STATUS_TONE.passed,
  },
  unknown: { label: "Mergeability not known yet", tone: SEC },
} as const;
export const PR_TABS = [
  { id: "summary", label: "Summary" },
  { id: "timeline", label: "Timeline" },
  { id: "code", label: "Code" },
] as const;

export type PrDisplayState = keyof typeof STATE;
export type PrTabId = (typeof PR_TABS)[number]["id"];
export type PrMenuAction = {
  readonly disabled?: boolean;
  readonly label: string;
  readonly onSelect: () => void;
};
export type PrHeaderData = {
  readonly number: number;
  readonly repository: string;
  readonly state?: PrDisplayState;
  readonly title?: string;
  readonly updatedAt?: string;
  readonly updatedLabel?: string;
  readonly url: string;
};

export const checkoutCommandOf = (number: number) =>
  `gh pr checkout ${String(number)}`;
export const copyCommandEffect = (text: string, label: string) =>
  copyText(text).pipe(
    Effect.as(`Copied ${label}.`),
    Effect.catch(() => Effect.succeed(`Could not copy ${label}.`)),
  );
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

const C_MENU =
  "border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-canvas))] text-[oklch(var(--shell-text-primary))]";
const C_CHIP =
  "inline-flex items-center gap-x-1 rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] bg-[oklch(var(--shell-bubble-bg))] px-1.5 py-0.5 text-[11px] leading-4";
const C_COPY = `${C_CHIP} ${FOCUS_RING} ${TOUCH_TARGET} font-mono ${SEC} hover:bg-[oklch(var(--shell-row-hover))] hover:text-[oklch(var(--shell-text-primary))]`;
const C_ICON = `${FOCUS_RING} ${TOUCH_TARGET} inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-control)] ${SEC} hover:bg-[oklch(var(--shell-row-hover))]`;
const C_LINK = `${FOCUS_RING} ${TOUCH_TARGET} ${META_TEXT} inline-flex min-w-0 items-center gap-x-1 rounded-[var(--radius-control)] font-mono hover:text-[oklch(var(--shell-text-primary))] hover:underline`;
const C_BTN = `${FOCUS_RING} ${TOUCH_TARGET} inline-flex h-8 items-center gap-x-1.5 rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] px-2.5 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] ${PRIMARY} hover:bg-[oklch(var(--shell-row-hover))]`;
const C_TAB = `${FOCUS_RING} ${TOUCH_TARGET} inline-flex h-9 items-center justify-center border-b-2 px-2.5 text-[length:var(--shell-fs-row)]`;
const C_PILL = `${FOCUS_RING} ${TOUCH_TARGET} inline-flex h-6 items-center rounded-[var(--radius-control)] border px-1.5 font-mono text-[11px] tabular-nums`;
const C_TITLE = `${PRIMARY} mt-1.5 break-words text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] leading-[var(--shell-lh-body)]`;
const pillStyle = (on: boolean) =>
  on
    ? `${C_PILL} border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-rail-row-active))] font-[var(--shell-fw-semibold)] ${PRIMARY}`
    : `${C_PILL} border-[oklch(var(--shell-divider))] ${SEC} hover:bg-[oklch(var(--shell-row-hover))]`;
const tabStyle = (on: boolean) =>
  on
    ? `${C_TAB} border-[oklch(var(--shell-text-primary))] font-[var(--shell-fw-semibold)] ${PRIMARY}`
    : `${C_TAB} border-transparent font-[var(--shell-fw-medium)] ${SEC} hover:text-[oklch(var(--shell-text-primary))]`;

export const OpenOnGithubLink = ({
  label = "Open pull request",
  url,
}: {
  readonly label?: string;
  readonly url: string;
}) => {
  const href = webLinkOf(url);
  return href ? (
    <a className={C_BTN} href={href} rel="noreferrer" target="_blank">
      {label}
      <ExternalLink aria-hidden="true" className="h-3 w-3" />
    </a>
  ) : null;
};

const HeaderMenu = (props: {
  readonly actions: readonly PrMenuAction[];
  readonly checkout: string;
  readonly href: string;
  readonly onCopy: (text: string, label: string) => void;
}) => {
  const handleUrl = () => {
    props.onCopy(props.href, "PR URL");
  };
  const handleCheckout = () => {
    props.onCopy(props.checkout, props.checkout);
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          aria-label="Pull request actions"
          className={C_ICON}
          type="button"
        >
          <Ellipsis aria-hidden="true" className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className={C_MENU} material="solid">
        {props.href ? (
          <DropdownMenuItem className={TOUCH_TARGET} onSelect={handleUrl}>
            Copy PR URL
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem className={TOUCH_TARGET} onSelect={handleCheckout}>
          Copy {props.checkout}
        </DropdownMenuItem>
        {props.actions.length > 0 ? <DropdownMenuSeparator /> : null}
        {props.actions.map((item) => (
          <DropdownMenuItem
            className={TOUCH_TARGET}
            disabled={item.disabled}
            key={item.label}
            onSelect={() => {
              item.onSelect();
            }}
          >
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

const HeaderMeta = ({
  checkout,
  data,
  onCopy,
  status,
}: {
  readonly checkout: string;
  readonly data: PrHeaderData;
  readonly onCopy: () => void;
  readonly status: string;
}) => {
  const copied = status.startsWith("Copied");
  const Glyph = copied ? Check : Copy;
  return (
    <>
      <div
        className={`${META_TEXT} mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5`}
      >
        {data.updatedLabel ? (
          <time dateTime={data.updatedAt}>Updated {data.updatedLabel}</time>
        ) : null}
        <button
          aria-label={`Copy ${checkout}`}
          className={C_COPY}
          onClick={onCopy}
          type="button"
        >
          <Glyph
            aria-hidden="true"
            className={`h-3 w-3 shrink-0 ${copied ? STATUS_TONE.passed : ""}`}
          />
          <span>{checkout}</span>
        </button>
      </div>
      <p
        aria-live="polite"
        className={status ? `${META_TEXT} mt-1.5` : "sr-only"}
      >
        {status}
      </p>
    </>
  );
};

const RepoBadge = ({
  data,
  href,
}: {
  readonly data: PrHeaderData;
  readonly href: string;
}) => {
  const state = data.state ? STATE[data.state] : undefined;
  const repo = (
    <>
      <span className="truncate">{data.repository}</span>
      <span className={MUTED}>#{data.number}</span>
    </>
  );
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {href ? (
        <a className={C_LINK} href={href} rel="noreferrer" target="_blank">
          {repo}
          <ExternalLink aria-hidden="true" className="h-3 w-3 shrink-0" />
        </a>
      ) : (
        <span className={`${META_TEXT} truncate font-mono`}>{repo}</span>
      )}
      {state ? (
        <span
          className={`${C_CHIP} font-[var(--shell-fw-medium)] ${state.tone}`}
        >
          {state.label}
        </span>
      ) : null}
    </div>
  );
};

type HeaderProps = {
  readonly actions?: readonly PrMenuAction[];
  readonly activeLinkId?: string;
  readonly clipboard?: Layer.Layer<Clipboard>;
  readonly data: PrHeaderData;
  readonly links?: readonly { readonly id: string; readonly number: number }[];
  readonly onSelectLink?: (id: string) => void;
};

export const PrHeader = ({
  actions = [],
  activeLinkId = "",
  clipboard = browserClipboard,
  data,
  links = [],
  onSelectLink,
}: HeaderProps) => {
  const key = `${data.repository}#${String(data.number)}`;
  const [notice, setNotice] = useState<{ key: string; text: string }>();
  const href = webLinkOf(data.url) ?? "";
  const checkout = checkoutCommandOf(data.number);
  const status = notice?.key === key ? notice.text : "";
  const copy = (text: string, label: string) => {
    Effect.runFork(
      Effect.tap(
        copyCommandEffect(text, label).pipe(Effect.provide(clipboard)),
        (message) =>
          Effect.sync(() => {
            setNotice({ key, text: message });
          }),
      ),
    );
  };
  return (
    <header className={`${PAD_X} ${DIVIDER} border-b py-3`}>
      {links.length > 1 && onSelectLink ? (
        <div
          aria-label="Linked pull requests"
          className="mb-2 flex flex-wrap gap-1"
          role="group"
        >
          {links.map((item) => (
            <button
              aria-pressed={item.id === activeLinkId}
              className={pillStyle(item.id === activeLinkId)}
              key={item.id}
              onClick={() => {
                onSelectLink(item.id);
              }}
              type="button"
            >
              #{item.number}
            </button>
          ))}
        </div>
      ) : null}
      <div className="flex min-w-0 items-center justify-between gap-x-2">
        <RepoBadge data={data} href={href} />
        <HeaderMenu
          actions={actions}
          checkout={checkout}
          href={href}
          onCopy={copy}
        />
      </div>
      <h2 className={C_TITLE}>
        {data.title ?? `Pull request #${String(data.number)}`}
      </h2>
      <HeaderMeta
        checkout={checkout}
        data={data}
        onCopy={() => {
          copy(checkout, checkout);
        }}
        status={status}
      />
    </header>
  );
};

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
