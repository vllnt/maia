import { cn } from "@vllnt/ui";

import { STATE_WORDS } from "../../words";

import { type ProjectMark, railMarkOf } from "./state";

import type { AgentState, AvatarTone, SessionRow } from "..";

const DOT =
  "h-[var(--shell-rail-mark-dot)] w-[var(--shell-rail-mark-dot)] shrink-0 rounded-full";

/**
 * A square initial avatar for Projects and Agents (18 px): the initial on a
 * neutral fill behind a hairline, the same for every row. The shell is black
 * and white; colour marks status alone, so `tone` draws nothing.
 */
export const InitialAvatar = ({
  initial,
}: {
  readonly initial: string;
  readonly tone?: AvatarTone;
}) => (
  <span
    aria-hidden="true"
    className="inline-flex h-[var(--shell-rail-project-icon)] w-[var(--shell-rail-project-icon)] shrink-0 items-center justify-center rounded-[var(--shell-rail-project-icon-radius)] border border-[oklch(var(--shell-divider))] bg-[oklch(var(--shell-bubble-bg))] text-[length:var(--shell-fs-caps-rail)] font-[var(--shell-fw-semibold)] leading-none text-[oklch(var(--shell-text-primary))]"
  >
    {initial}
  </span>
);

/**
 * A Workspace's tile: its initials on the primary colour (Maia's neutral
 * black on light, white on dark), 24 px in the switcher and 20 px in its menu.
 */
export const WorkspaceTile = ({
  initials,
  size,
}: {
  readonly initials: string;
  readonly size: "menu" | "rail";
}) => (
  <span
    aria-hidden="true"
    className={cn(
      "inline-flex shrink-0 items-center justify-center bg-[oklch(var(--shell-text-primary))] font-[var(--shell-fw-semibold)] leading-none text-[oklch(var(--shell-canvas))]",
      size === "rail"
        ? "h-6 w-6 rounded-[var(--radius-control)] text-[length:var(--shell-fs-caps-rail)]"
        : "h-5 w-5 rounded-[var(--shell-rail-project-icon-radius)] text-[0.625rem]",
    )}
  >
    {initials}
  </span>
);

/** The right end of a Project row: the count badge, the unread dot or nothing. */
export const ProjectMarkView = ({ mark }: { readonly mark: ProjectMark }) => {
  switch (mark.kind) {
    case "badge":
      return (
        <span
          aria-label={`${mark.count} need you`}
          className="inline-flex h-[var(--shell-rail-mark-badge)] min-w-[var(--shell-rail-mark-badge)] shrink-0 items-center justify-center rounded-full bg-warning px-1 text-[length:var(--shell-fs-caps-rail)] font-[var(--shell-fw-semibold)] leading-none tabular-nums text-warning-foreground"
          data-count="needs-you"
          role="img"
        >
          {mark.count}
        </span>
      );

    case "unread":
      return (
        <span
          aria-label="Unread"
          className={cn(DOT, "bg-[oklch(var(--status-unread))]")}
          role="img"
        />
      );

    case "none":
      return null;
  }
};

/** A Session's attention mark takes priority over its unread dot. */
export const SessionMark = ({ session }: { readonly session: SessionRow }) => {
  const mark = railMarkOf(session.status);
  if (mark === "question" || mark === "alert") {
    const failed = mark === "alert";
    return (
      <span
        aria-label={failed ? "Failed" : "Needs you"}
        className={cn(
          "shrink-0 font-[var(--shell-fw-semibold)]",
          failed
            ? "text-[oklch(var(--status-failed))]"
            : "text-[oklch(var(--status-needs-you))]",
        )}
        role="img"
      >
        {failed ? "!" : "?"}
      </span>
    );
  }
  return mark === "unread" || session.unread === true ? (
    <ProjectMarkView mark={{ kind: "unread" }} />
  ) : null;
};

const AGENT_STATE_LABEL: Readonly<Record<AgentState, string>> = {
  idle: STATE_WORDS.ready,
  "needs-you": STATE_WORDS.needsYou,
  working: STATE_WORDS.working,
};

/**
 * An Agent's live state, read like a person's presence: an orange dot when it
 * needs you, a ring with an open arc while it works, a quiet ring when idle.
 */
export const AgentStateDot = ({ state }: { readonly state: AgentState }) => {
  const label = AGENT_STATE_LABEL[state];
  if (state === "needs-you")
    return (
      <span
        aria-label={label}
        className={cn(DOT, "bg-[oklch(var(--status-needs-you))]")}
        role="img"
        title={label}
      />
    );
  return (
    <svg
      aria-label={label}
      className={cn(
        DOT,
        state === "working"
          ? "text-[oklch(var(--status-ring))]"
          : "text-[oklch(var(--shell-rail-text-dim))]",
      )}
      fill="none"
      role="img"
      viewBox="0 0 8 8"
    >
      <title>{label}</title>
      {state === "working" ? (
        <path
          d="M4 0.75A3.25 3.25 0 1 1 0.75 4"
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth="1.5"
        />
      ) : (
        <circle
          cx="4"
          cy="4"
          r="3.25"
          stroke="currentColor"
          strokeWidth="1.5"
        />
      )}
    </svg>
  );
};
