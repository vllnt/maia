import type { GoalColumn } from "./goal";

const DOT =
  "inline-block h-[var(--shell-thread-dot)] w-[var(--shell-thread-dot)] shrink-0 rounded-full";

/** The column as a shape: ring (backlog), half ring (in progress), dot (done), triangle (failed), dash (cancelled). */
export const GoalMark = ({ column }: { readonly column: GoalColumn }) => {
  switch (column) {
    case "backlog":
      return (
        <span
          aria-hidden="true"
          className={`${DOT} border-[1.5px] border-dashed border-[oklch(var(--status-ring))]`}
        />
      );
    case "in-progress":
      return (
        <span
          aria-hidden="true"
          className={`${DOT} border-[1.5px] border-[oklch(var(--status-ring))] bg-[linear-gradient(90deg,oklch(var(--status-ring))_50%,transparent_50%)]`}
        />
      );
    case "done":
      return (
        <span
          aria-hidden="true"
          className={`${DOT} bg-[oklch(var(--status-done))]`}
        />
      );
    case "failed":
      return (
        <svg
          aria-hidden="true"
          className="h-[var(--shell-thread-dot)] w-[var(--shell-thread-dot)] shrink-0 text-[oklch(var(--status-failed))]"
          fill="currentColor"
          viewBox="0 0 8 8"
        >
          <path d="M4 1.1 7 6.9H1z" />
        </svg>
      );
    case "cancelled":
      return (
        <span
          aria-hidden="true"
          className="inline-block h-[1.5px] w-[var(--shell-thread-dot)] shrink-0 bg-[oklch(var(--shell-text-muted))]"
        />
      );
  }
};
