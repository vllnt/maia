"use client";

import { cn } from "@vllnt/ui";
import type { MouseEvent, Ref } from "react";

import { ExecutorIcon, executorNameOf } from "../../executor-icon";
import { SessionHoverCard } from "../../session-card";
import { SessionMarks } from "../../session-marks";
import { dotOf, ErrorPill, StatusDot } from "../../sessions-panel";

import type { HomeRow } from "./list";

const ROW =
  "group/row flex min-w-0 items-center rounded-[var(--radius-control)] hover:bg-[oklch(var(--shell-row-hover))]";
const LINK =
  "flex min-w-0 flex-1 items-center gap-x-2 px-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[oklch(var(--shell-text-primary))] max-md:flex-wrap max-md:gap-y-0.5 max-md:py-1.5 md:h-7";
const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";
const CHIP =
  "min-w-0 shrink-0 truncate rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] px-1 leading-4 max-md:order-3 max-md:ml-4 max-md:max-w-[45%] md:max-w-[9rem]";
const ACTION =
  "mr-1 h-6 shrink-0 rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] px-2 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-primary))] hover:bg-[oklch(var(--shell-row-hover))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]";

/** Whether a click opens the row in place: a plain primary click; others go to the browser (new tab). */
const isPlain = (event: MouseEvent) =>
  event.button === 0 &&
  !event.altKey &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.shiftKey;

export type HomeRowItemProps = {
  /** The keyboard's row: the one Tab reaches. */
  readonly active: boolean;
  readonly href: string;
  readonly linkRef?: Ref<HTMLAnchorElement>;
  readonly onFocus: () => void;
  readonly onOpen: () => void;
  /** Present on a failed row: opens the Session with a retry message ready. */
  readonly onRetry?: () => void;
  readonly row: HomeRow;
  readonly selected: boolean;
  /** The list holds more than one Project, so the row names its own. */
  readonly showChip: boolean;
};

/**
 * What a row's link shows: dot, title, age, Project chip, executor and the
 * last line. From 768 px they share one line with the age at the end; on a
 * phone the chip and the last line wrap under the title. A row leaves out
 * the chip when the list holds one Project, and the last line when the page
 * read none.
 */
const RowBody = ({
  row: { line, projectName, session },
  showChip,
}: {
  readonly row: HomeRow;
  readonly showChip: boolean;
}) => (
  <>
    <StatusDot dot={dotOf(session.status)} />
    <SessionMarks session={session} />
    <span
      className="min-w-0 flex-1 truncate text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))] md:max-w-[34%] md:flex-none"
      title={session.title}
    >
      {session.title}
    </span>
    <span
      className={cn(META, "shrink-0 tabular-nums max-md:order-2 md:order-last")}
    >
      {session.when}
    </span>
    {showChip || line !== "" || session.status === "failed" ? (
      <span
        aria-hidden="true"
        className="hidden h-0 basis-full max-md:order-2 max-md:block"
      />
    ) : null}
    {showChip ? (
      <span className={cn(META, CHIP)} title={projectName}>
        {projectName}
      </span>
    ) : null}
    <span
      className="flex shrink-0 max-md:hidden"
      title={executorNameOf(session.executorId ?? "")}
    >
      <ExecutorIcon
        className="size-3.5"
        executorId={session.executorId ?? ""}
        size={14}
      />
    </span>
    <span
      className={cn(
        "flex min-w-0 flex-1 items-center gap-x-1.5 max-md:order-4",
        // On a phone an empty cell would share the title's line and squeeze it.
        line === "" && session.status !== "failed" && "max-md:hidden",
      )}
    >
      {session.status === "failed" ? <ErrorPill /> : null}
      {line === "" ? null : (
        <span className={cn(META, "truncate")} title={line}>
          {line}
        </span>
      )}
    </span>
  </>
);

/**
 * One Session on one 28 px line: status dot, title, Project chip, executor,
 * the last line (question, error or latest answer) and the age. A failed
 * row adds Retry. The list (`WindowedList`) draws the list item around it.
 */
export const HomeRowItem = ({
  active,
  href,
  linkRef,
  onFocus,
  onOpen,
  onRetry,
  row,
  selected,
  showChip,
}: HomeRowItemProps) => (
  <SessionHoverCard session={row.session}>
    <div
      className={cn(
        ROW,
        selected &&
          "bg-[oklch(var(--shell-bubble-bg))] ring-1 ring-inset ring-[oklch(var(--shell-composer-border))]",
      )}
      data-home-row={row.session.id}
    >
      <a
        aria-current={selected ? "true" : undefined}
        className={LINK}
        href={href}
        onClick={(event) => {
          if (!isPlain(event)) return;
          event.preventDefault();
          onOpen();
        }}
        onFocus={onFocus}
        ref={linkRef}
        tabIndex={active ? 0 : -1}
      >
        <RowBody row={row} showChip={showChip} />
      </a>
      {onRetry === undefined ? null : (
        <button
          aria-label={`Retry “${row.session.title}”`}
          className={ACTION}
          onClick={onRetry}
          tabIndex={active ? 0 : -1}
          type="button"
        >
          Retry
        </button>
      )}
    </div>
  </SessionHoverCard>
);
